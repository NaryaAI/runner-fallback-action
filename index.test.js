const { checkRunner, parsePrimariesRequired } = require('./index');
const mockGetJson = jest.fn();

jest.mock('@actions/http-client', () => {
  return {
    HttpClient: jest.fn().mockImplementation(() => {
      return {
        getJson: mockGetJson,
      };
    }),
    BearerCredentialHandler: jest.fn(),
  };
});

describe('checkRunner', () => {
  beforeEach(() => {
    mockGetJson.mockClear();
  });

  it('should use the primary runner if it is online', async () => {
    mockGetJson.mockResolvedValue({
      statusCode: 200,
      result: {
        runners: [
          {
            status: 'online',
            busy: true,
            labels: [
              { name: 'self-hosted' },
              { name: 'linux' },
            ],
          },
          {
            status: 'online',
            busy: false,
            labels: [
              { name: 'self-hosted' },
              { name: 'linux' },
            ],
          },
        ],
      },
    });

    const result = await checkRunner({
      token: 'fake-token',
      apiPath: 'repos/fake-owner/fake-repo/actions/runners',
      primaryRunnerLabels: ['self-hosted', 'linux'],
      fallbackRunner: 'ubuntu-latest',
      primariesRequired: 1,
    });

    expect(result).toEqual({
      useRunner: '["self-hosted","linux"]',
      primaryIsOnline: true,
      sufficientPrimaries: true,
    });
  });

  it('should use the fallback runner if primaries are online but busy', async () => {
    mockGetJson.mockResolvedValue({
      statusCode: 200,
      result: {
        runners: [
          {
            status: 'online',
            busy: true,
            labels: [
              { name: 'self-hosted' },
              { name: 'linux' },
            ],
          },
          {
            status: 'online',
            busy: true,
            labels: [
              { name: 'self-hosted' },
              { name: 'linux' },
            ],
          },
          {
            status: 'online',
            busy: false,
            labels: [
              { name: 'self-hosted' },
              { name: 'linux' },
            ],
          },
        ],
      },
    });

    const result = await checkRunner({
      token: 'fake-token',
      apiPath: 'repos/fake-owner/fake-repo/actions/runners',
      primaryRunnerLabels: ['self-hosted', 'linux'],
      fallbackRunner: 'ubuntu-latest',
      primariesRequired: 3,
    });

    expect(result).toEqual({
      useRunner: '["ubuntu-latest"]',
      primaryIsOnline: true,
      sufficientPrimaries: false,
    });
  });

  it('should use the fallback runner if the primary is not online', async () => {
    mockGetJson.mockResolvedValue({
      statusCode: 200,
      result: {
        runners: [
          {
            status: 'offline',
            labels: [
              { name: 'self-hosted' },
              { name: 'linux' },
            ],
          },
        ],
      },
    });

    const result = await checkRunner({
      token: 'fake-token',
      apiPath: 'repos/fake-owner/fake-repo/actions/runners',
      primaryRunnerLabels: ['self-hosted', 'linux'],
      fallbackRunner: 'ubuntu-latest',
    });

    expect(result).toEqual({
      useRunner: '["ubuntu-latest"]',
      primaryIsOnline: false,
      sufficientPrimaries: false,
    });
  });

  describe('alternative api handling', () => {
    it('should query organization runners if organization is provided', async () => {
      mockGetJson.mockResolvedValue({
        statusCode: 200,
        result: {
          runners: [],
        },
      });

      await checkRunner({
        token: "fake-token",
        apiPath: 'orgs/call-me-ishmael/actions/runners',
        primaryRunnerLabels: ["self-hosted", "linux"],
        fallbackRunner: "ubuntu-latest",
      });

      expect(mockGetJson).toHaveBeenCalledWith(
        "https://api.github.com/orgs/call-me-ishmael/actions/runners?per_page=100&page=1",
        expect.anything()
      );
    });
    it('should query enterprise runners if enterprise is provided', async () => {
      mockGetJson.mockResolvedValue({
        statusCode: 200,
        result: {
          runners: [],
        },
      });

      await checkRunner({
        token: 'fake-token',
        apiPath: 'enterprises/i-am-the-enterprise-now/actions/runners',
        primaryRunnerLabels: ['self-hosted', 'linux'],
        fallbackRunner: 'ubuntu-latest',
      });

      expect(mockGetJson).toHaveBeenCalledWith(
        "https://api.github.com/enterprises/i-am-the-enterprise-now/actions/runners?per_page=100&page=1",
        expect.anything()
      );
    });
  });
});

describe('checkRunner with primaryRunnerNamePrefix (Actions Runner Controller)', () => {
  const arcRunner = (name, busy, status = 'online') => ({ name, busy, status, labels: [] });
  const base = {
    token: 'fake-token',
    apiPath: 'orgs/fake-org/actions/runners',
    primaryRunnerLabels: ['my-scale-set'],
    primaryRunnerNamePrefix: 'my-scale-set-runner-',
    fallbackRunner: 'ubuntu-latest',
  };

  beforeEach(() => {
    mockGetJson.mockReset();
  });

  it('uses the scale set when one of its unlabeled runners is idle', async () => {
    mockGetJson.mockResolvedValue({
      statusCode: 200,
      result: { total_count: 3, runners: [
        { name: 'other', status: 'online', busy: false, labels: [{ name: 'self-hosted' }] },
        arcRunner('my-scale-set-runner-abcde', true),
        arcRunner('my-scale-set-runner-fghij', false),
      ] },
    });

    const result = await checkRunner({ ...base, primariesRequired: 1 });

    expect(result).toEqual({
      useRunner: '["my-scale-set"]',
      primaryIsOnline: true,
      sufficientPrimaries: true,
    });
  });

  it('falls back when every scale set runner is busy and an idle one is required', async () => {
    mockGetJson.mockResolvedValue({
      statusCode: 200,
      result: { total_count: 2, runners: [
        arcRunner('my-scale-set-runner-abcde', true),
        arcRunner('my-scale-set-runner-fghij', true),
      ] },
    });

    const result = await checkRunner({ ...base, primariesRequired: 1 });

    expect(result).toEqual({
      useRunner: '["ubuntu-latest"]',
      primaryIsOnline: true,
      sufficientPrimaries: false,
    });
  });

  it('queues on the scale set when busy runners are acceptable', async () => {
    mockGetJson.mockResolvedValue({
      statusCode: 200,
      result: { total_count: 1, runners: [arcRunner('my-scale-set-runner-abcde', true)] },
    });

    const result = await checkRunner({ ...base, primariesRequired: undefined });

    expect(result.useRunner).toBe('["my-scale-set"]');
  });

  it('falls back when the scale set has no online runner', async () => {
    mockGetJson.mockResolvedValue({
      statusCode: 200,
      result: { total_count: 2, runners: [
        arcRunner('my-scale-set-runner-abcde', false, 'offline'),
        arcRunner('another-set-runner-fghij', false),
      ] },
    });

    const result = await checkRunner({ ...base, primariesRequired: undefined });

    expect(result).toEqual({
      useRunner: '["ubuntu-latest"]',
      primaryIsOnline: false,
      sufficientPrimaries: false,
    });
  });

  it('reads every page of runners', async () => {
    const firstPage = Array.from({ length: 100 }, (_, i) => arcRunner(`other-${i}`, false));
    mockGetJson
      .mockResolvedValueOnce({ statusCode: 200, result: { total_count: 101, runners: firstPage } })
      .mockResolvedValueOnce({ statusCode: 200, result: { total_count: 101, runners: [arcRunner('my-scale-set-runner-abcde', false)] } });

    const result = await checkRunner({ ...base, primariesRequired: undefined });

    expect(mockGetJson).toHaveBeenCalledTimes(2);
    expect(mockGetJson.mock.calls[1][0]).toBe('https://api.github.com/orgs/fake-org/actions/runners?per_page=100&page=2');
    expect(result.useRunner).toBe('["my-scale-set"]');
  });
});

describe('parsePrimariesRequired', () => {
  it('treats an empty input as not set', () => {
    expect(parsePrimariesRequired('')).toBeUndefined();
    expect(parsePrimariesRequired(undefined)).toBeUndefined();
  });

  it('parses a positive integer', () => {
    expect(parsePrimariesRequired('2')).toBe(2);
  });

  it('rejects anything else', () => {
    expect(() => parsePrimariesRequired('0')).toThrow();
    expect(() => parsePrimariesRequired('two')).toThrow();
  });
});
