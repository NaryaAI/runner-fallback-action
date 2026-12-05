const core = require('@actions/core');
const httpClient = require('@actions/http-client');

// Reads every page of the runners list; the API returns at most 100 per page.
async function listRunners(http, headers, apiPath) {
  const runners = [];
  for (let page = 1; ; page++) {
    const response = await http.getJson(
      `https://api.github.com/${apiPath}?per_page=100&page=${page}`,
      headers
    );
    if (response.statusCode !== 200) {
      return { error: `Failed to get runners. Status code: ${response.statusCode}` };
    }
    const batch = (response.result && response.result.runners) || [];
    runners.push(...batch);
    const total = response.result && response.result.total_count;
    if (batch.length < 100 || (total !== undefined && runners.length >= total)) {
      return { runners };
    }
  }
}

async function checkRunner({
  token,
  primaryRunnerLabels,
  primaryRunnerNamePrefix,
  fallbackRunner,
  primariesRequired,
  apiPath,
}) {
  const http = new httpClient.HttpClient("http-client");
  const headers = {
    Authorization: `Bearer ${token}`,
  };

  const { runners, error } = await listRunners(http, headers, apiPath);
  if (error) {
    return { error };
  }

  // Runners created by an Actions Runner Controller scale set carry no labels
  // in the REST API (labels belong to the scale set), so they can only be
  // recognized by name, e.g. "<scale set>-runner-xxxxx".
  const isPrimary = (runner) => {
    if (primaryRunnerNamePrefix) {
      return typeof runner.name === "string" && runner.name.startsWith(primaryRunnerNamePrefix);
    }
    const runnerLabels = (runner.labels || []).map((label) => label.name);
    return primaryRunnerLabels.every((label) => runnerLabels.includes(label));
  };

  let useRunner = fallbackRunner;
  let primaryIsOnline = false;
  let sufficientPrimaries = false;
  let primariesAvailableCount = 0;

  for (const runner of runners) {
    if (runner.status === "online" && isPrimary(runner)) {
      primaryIsOnline = true;

      // Is the number of primaries important? If so, keep track of them
      if (primariesRequired !== undefined) {
        // if we need more primaries and this one is busy, keep looking
        if (runner.busy === true) {
          continue;
        }

        // if we still do not have enough primaries, keep looking
        primariesAvailableCount++;
        if (primariesAvailableCount < primariesRequired) {
          continue;
        }
      }

      sufficientPrimaries = true;
      useRunner = primaryRunnerLabels.join(",");
      break;
    }
  }

  // return a JSON string so that it can be parsed using `fromJson`, e.g. fromJson('["self-hosted", "linux"]')
  return { useRunner: JSON.stringify(useRunner.split(",")), primaryIsOnline, sufficientPrimaries };
}

// core.getInput returns "" for an input that was not given.
function parsePrimariesRequired(value) {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1) {
    throw new Error(`primaries-required must be a positive integer, got "${value}"`);
  }
  return count;
}

async function main() {
  const githubRepository = process.env.GITHUB_REPOSITORY;
  const organization = core.getInput('organization', { required: false });
  const enterprise = core.getInput('enterprise', { required: false });
  const [owner, repo] = githubRepository.split("/");
  if (organization && enterprise) {
    throw new Error('You cannot specify both organization and enterprise inputs. Please choose one.');
  }
  let apiPath = `repos/${owner}/${repo}/actions/runners`;
  if (organization) {
    apiPath = `orgs/${organization}/actions/runners`;
  } else if (enterprise) {
    apiPath = `enterprises/${enterprise}/actions/runners`;
  }

  const fallbackOnError = core.getBooleanInput('fallback-on-error', { required: false });
  let fallbackRunner;

  try {
    fallbackRunner = core.getInput('fallback-runner', { required: true });

    const inputs = {
      apiPath,
      token: core.getInput('github-token', { required: true }),
      primaryRunnerLabels: core.getInput('primary-runner', { required: true }).split(','),
      fallbackRunner,
      primaryRunnerNamePrefix: core.getInput('primary-runner-name-prefix', { required: false }),
      primariesRequired: parsePrimariesRequired(core.getInput('primaries-required', { required: false })),
    };

    const { useRunner, primaryIsOnline, sufficientPrimaries, error } = await checkRunner(inputs);

    if (error) {
      if (fallbackOnError !== true) {
        core.setFailed(error);
        return;
      } else {
        core.warning('Checking for available runners failed, but fallback-on-error is true');
        core.warning(`Original error: ${error}`);
        core.warning(`using runner: ${fallbackRunner}`);
        core.summary.addRaw(`Selected runner ${fallbackRunner}. Check log for details.`);
        core.summary.write();
        core.setOutput('use-runner', [fallbackRunner] );
        return;
      }
    }

    core.info(`Primary runner is online: ${primaryIsOnline}`);
    core.info(`Sufficient primary runners available: ${sufficientPrimaries}`);
    core.info(`Using runner: ${useRunner}`);
    core.summary.addRaw(`Selected runner ${useRunner}. Check log for details.`);
    core.summary.write();
    core.setOutput('use-runner', useRunner);
  } catch (error) {
    if (fallbackRunner === undefined || fallbackOnError !== true) {
      core.setFailed(error);
    } else {
      core.warning('Checking for available runners failed, but fallback-on-error is true');
      core.warning(`Original error: ${error}`);
      core.warning(`using runner: ${fallbackRunner}`);
      core.summary.addRaw(`Selected runner ${fallbackRunner}. Check log for details.`);
      core.summary.write();
      core.setOutput('use-runner', [fallbackRunner]);
    }
  }
}

module.exports = { checkRunner, parsePrimariesRequired };

if (require.main === module) {
  main();
}
