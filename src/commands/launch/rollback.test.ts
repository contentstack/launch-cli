import chalk from 'chalk';

import { launchCommand as cliUtilitiesJestMock } from '../../test/mocks/cli-utilities';
import Rollback from './rollback';
import { Logger } from '../../util';
import { cliux } from '@contentstack/cli-utilities';

jest.mock('../../util', () => {
  const actual = jest.requireActual('../../util');
  return {
    ...actual,
    Logger: jest.fn(),
    selectOrg: jest.fn(),
    selectProject: jest.fn(),
  };
});

jest.mock('@contentstack/cli-utilities', () => cliUtilitiesJestMock);

const targetDeployment = {
  uid: 'target-uid',
  status: 'ARCHIVED',
  gitBranch: 'main',
  commitHash: 'abcdef1',
  createdAt: '2026-04-29T00:00:00Z',
  commitMessage: 'previous good build',
  deploymentUrl: 'https://example.com',
  deploymentNumber: 2,
  isRollbackEligible: true,
};

const liveDeployment = {
  ...targetDeployment,
  uid: 'live-uid',
  status: 'LIVE',
  deploymentNumber: 3,
};

const environmentsResponse = {
  data: {
    Environments: {
      edges: [
        {
          node: {
            uid: 'env-uid',
            name: 'Default',
            deployments: {
              edges: [
                { node: liveDeployment },
                { node: targetDeployment },
              ],
            },
          },
        },
      ],
    },
  },
};

const buildCommand = (flags: Record<string, any> = {}, queryImpl?: jest.Mock, mutateImpl?: jest.Mock) => {
  const cmd = new Rollback([], {} as any);
  (cmd as any).flags = flags;
  (cmd as any).log = jest.fn();
  (cmd as any).logger = { log: jest.fn() };
  (cmd as any).sharedConfig = { currentConfig: { uid: 'project-uid' } };
  (cmd as any).apolloClient = {
    query: queryImpl || jest.fn(),
    mutate: mutateImpl || jest.fn(),
  };
  return cmd;
};

describe('Rollback Command', () => {
  let exitMock: jest.SpyInstance;

  beforeEach(() => {
    (Logger as jest.Mock).mockImplementation(() => ({ log: jest.fn() }));
    exitMock = jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${code}`);
    }) as any);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const noEligibleResponse = {
    data: {
      Environments: {
        edges: [
          {
            node: {
              uid: 'env-uid',
              name: 'Default',
              deployments: { edges: [{ node: liveDeployment }] },
            },
          },
        ],
      },
    },
  };

  it('exits when no rollback-eligible deployments are available', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce(noEligibleResponse)
      .mockResolvedValueOnce({
        data: { RollbackSettings: { isEnabled: true, retentionCount: 3 } },
      });
    const mutate = jest.fn();
    const cmd = buildCommand({ environment: 'Default' }, query, mutate);
    jest
      .spyOn(cmd as any, 'fetchCurrentLiveDeployment')
      .mockResolvedValueOnce(liveDeployment);

    await expect((cmd as any).rollbackDeployment()).rejects.toThrow('process.exit:1');

    expect(mutate).not.toHaveBeenCalled();
    expect(exitMock).toHaveBeenCalledWith(1);
    expect((cmd as any).log).toHaveBeenCalledWith(
      'No rollback-eligible deployments are available for this environment.',
      'error',
    );
  });

  it('shows a plan-not-available message when instant rollback is not entitled', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce(noEligibleResponse)
      .mockResolvedValueOnce({
        data: { RollbackSettings: { isEnabled: false, retentionCount: 0 } },
      });
    const mutate = jest.fn();
    const cmd = buildCommand({ environment: 'Default' }, query, mutate);
    jest
      .spyOn(cmd as any, 'fetchCurrentLiveDeployment')
      .mockResolvedValueOnce(liveDeployment);

    await expect((cmd as any).rollbackDeployment()).rejects.toThrow('process.exit:1');

    expect(mutate).not.toHaveBeenCalled();
    expect(exitMock).toHaveBeenCalledWith(1);
    expect((cmd as any).log).toHaveBeenCalledWith(
      'Instant rollback isn\'t available on your organization\'s plan.',
      'error',
    );
  });

  it('falls back to the generic message when the settings fetch fails', async () => {
    const query = jest
      .fn()
      .mockResolvedValueOnce(noEligibleResponse)
      .mockRejectedValueOnce(new Error('network error'));
    const mutate = jest.fn();
    const cmd = buildCommand({ environment: 'Default' }, query, mutate);
    jest
      .spyOn(cmd as any, 'fetchCurrentLiveDeployment')
      .mockResolvedValueOnce(liveDeployment);

    await expect((cmd as any).rollbackDeployment()).rejects.toThrow('process.exit:1');

    expect(mutate).not.toHaveBeenCalled();
    expect(exitMock).toHaveBeenCalledWith(1);
    expect((cmd as any).log).toHaveBeenCalledWith(
      'No rollback-eligible deployments are available for this environment.',
      'error',
    );
  });

  it('exits when --deployment flag does not match an eligible deployment', async () => {
    const query = jest.fn().mockResolvedValueOnce(environmentsResponse);
    const mutate = jest.fn();
    const cmd = buildCommand(
      { environment: 'Default', deployment: 'unknown-uid' },
      query,
      mutate,
    );
    jest
      .spyOn(cmd as any, 'fetchCurrentLiveDeployment')
      .mockResolvedValueOnce(liveDeployment);

    await expect((cmd as any).rollbackDeployment()).rejects.toThrow('process.exit:1');

    expect(mutate).not.toHaveBeenCalled();
    expect(exitMock).toHaveBeenCalledWith(1);
    expect((cmd as any).log).toHaveBeenCalledWith(
      'Provided deployment UID is not rollback-eligible or does not exist.',
      'error',
    );
  });

  it('skips the mutation when the user does not confirm', async () => {
    const query = jest.fn().mockResolvedValueOnce(environmentsResponse);
    const mutate = jest.fn();
    const cmd = buildCommand(
      { environment: 'Default', deployment: 'target-uid', reason: 'audit' },
      query,
      mutate,
    );
    jest
      .spyOn(cmd as any, 'fetchCurrentLiveDeployment')
      .mockResolvedValueOnce(liveDeployment);
    (cliux.inquire as jest.Mock).mockResolvedValueOnce(false); // confirm prompt

    await (cmd as any).rollbackDeployment();

    expect(mutate).not.toHaveBeenCalled();
  });

  it('fires the rollback mutation and prints the success message', async () => {
    const query = jest.fn().mockResolvedValueOnce(environmentsResponse);
    const mutate = jest.fn().mockResolvedValueOnce({
      data: {
        rollbackDeployment: { status: 'PENDING', environmentUid: 'env-uid' },
      },
    });
    const cmd = buildCommand(
      { environment: 'Default', deployment: 'target-uid', reason: 'restoring' },
      query,
      mutate,
    );
    jest
      .spyOn(cmd as any, 'fetchCurrentLiveDeployment')
      .mockResolvedValueOnce(liveDeployment);
    (cliux.inquire as jest.Mock).mockResolvedValueOnce(true);

    await (cmd as any).rollbackDeployment();

    expect(mutate).toHaveBeenCalledTimes(1);
    const variables = mutate.mock.calls[0][0].variables;
    expect(variables).toEqual({
      input: {
        deployment: 'target-uid',
        environment: 'env-uid',
        reason: 'restoring',
      },
    });
    expect(exitMock).not.toHaveBeenCalled();
  });

  it('logs an error and exits when the rollback mutation fails', async () => {
    const query = jest.fn().mockResolvedValueOnce(environmentsResponse);
    const error = Object.assign(new Error('boom'), {
      graphQLErrors: [{ extensions: { exception: { name: 'DeploymentRollbackFailed' } } }],
    });
    const mutate = jest.fn().mockRejectedValueOnce(error);
    const cmd = buildCommand(
      { environment: 'Default', deployment: 'target-uid' },
      query,
      mutate,
    );
    jest
      .spyOn(cmd as any, 'fetchCurrentLiveDeployment')
      .mockResolvedValueOnce(liveDeployment);
    (cliux.inquire as jest.Mock)
      .mockResolvedValueOnce('') // reason
      .mockResolvedValueOnce(true); // confirm

    await expect((cmd as any).rollbackDeployment()).rejects.toThrow('process.exit:1');

    expect(mutate).toHaveBeenCalledTimes(1);
    expect(exitMock).toHaveBeenCalledWith(1);
    expect((cmd as any).log).toHaveBeenCalledWith(
      'Rollback failed. Please try again. (DeploymentRollbackFailed)',
      'error',
    );
  });

  describe('terminal control characters in server-supplied text', () => {
    const hostileTarget = {
      ...targetDeployment,
      gitBranch: 'main\u001b[2K\u0007',
      commitHash: '\u001b[1Aabcdef1234',
      createdAt: '2026-04-29T00:00:00Z\u009b2K',
      commitMessage:
        'fix page\u001b[1A\u001b[2K \u001b]8;;https://evil.example\u0007click\u001b]8;;\u0007\u0008done\nbody',
    };
    const hostileLive = { ...hostileTarget, uid: 'live-uid', status: 'LIVE', deploymentNumber: 3 };
    const hostileEnvironmentsResponse = {
      data: {
        Environments: {
          edges: [
            {
              node: {
                uid: 'env-uid',
                name: 'Default\u001b[2K\u0007',
                deployments: { edges: [{ node: hostileLive }, { node: hostileTarget }] },
              },
            },
          ],
        },
      },
    };

    it('should offer deployments to restore without terminal control characters', async () => {
      const query = jest.fn().mockResolvedValueOnce(hostileEnvironmentsResponse);
      const cmd = buildCommand({ environment: 'env-uid', reason: 'audit' }, query);
      jest.spyOn(cmd as any, 'fetchCurrentLiveDeployment').mockResolvedValueOnce(hostileLive);
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('target-uid').mockResolvedValueOnce(false);

      await (cmd as any).rollbackDeployment();

      const { choices } = (cliux.inquire as jest.Mock).mock.calls[0][0];
      expect(choices).toEqual([
        expect.objectContaining({
          name: '#2 | main  - abcdef1 | fix page click done | 2026-04-29T00:00:00Z',
          value: 'target-uid',
        }),
      ]);
    });

    it('should print the rollback steps without terminal control characters', async () => {
      const target = { ...hostileTarget, uid: 'target\u001b[2K-uid\u0007' };
      const live = { ...hostileLive, uid: 'live\u001b[1A-uid', deploymentNumber: undefined };
      const query = jest.fn().mockResolvedValueOnce({
        data: {
          Environments: {
            edges: [
              {
                node: {
                  uid: 'env-uid',
                  name: 'Default\u001b[2K\u0007',
                  deployments: { edges: [{ node: live }, { node: target }] },
                },
              },
            ],
          },
        },
      });
      const mutate = jest.fn().mockResolvedValueOnce({ data: {} });
      const cmd = buildCommand({ environment: 'env-uid', reason: 'audit' }, query, mutate);
      jest.spyOn(cmd as any, 'fetchCurrentLiveDeployment').mockResolvedValueOnce(live);
      (cliux.inquire as jest.Mock).mockResolvedValueOnce(target.uid).mockResolvedValueOnce(true);

      await (cmd as any).rollbackDeployment();

      // eslint-disable-next-line no-control-regex
      const withoutColour = (line: string) => line.replace(/\u001b\[[0-9;]*m/g, '');
      const lines = (cliux.print as jest.Mock).mock.calls.map(([line]) => withoutColour(line));
      expect(mutate).toHaveBeenCalledTimes(1);
      // eslint-disable-next-line no-control-regex
      expect(lines.filter((line) => /[\u0000-\u001f\u007f-\u009f]/.test(line))).toEqual([]);
      expect(lines).toContain('Environment: Default ');
      expect(lines).toContain('  live-uid  main  - abcdef1         fix page click done  2026-04-29T00:00:00Z');
      expect(lines).toContain('  Deployment #2 (target-uid ) is now LIVE.');
    });

    it('should print the skipped deployments without terminal control characters', () => {
      const skipped = { ...hostileTarget, uid: 'skipped-uid', deploymentNumber: '4\u001b[2K' };
      const target = { ...hostileTarget, deploymentNumber: '2\u001b[1A\u0007' };
      const cmd = buildCommand();

      (cmd as any).printReviewStep(hostileLive, target, [skipped, target]);

      const lines = (cliux.print as jest.Mock).mock.calls.map(([line]) => line);
      expect(lines).toContain(`${chalk.blue('\u24d8')} Selecting #2  skips 1 good deployment \u2014 #4`);
    });

    it('should list environments without terminal control characters when asking to choose one', async () => {
      const query = jest.fn().mockResolvedValueOnce(hostileEnvironmentsResponse);
      const cmd = buildCommand({}, query);
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default ');

      const environment = await (cmd as any).resolveEnvironment();

      const { choices } = (cliux.inquire as jest.Mock).mock.calls[0][0];
      expect(choices).toEqual([expect.objectContaining({ name: 'Default ', value: 'Default ' })]);
      expect(environment.uid).toBe('env-uid');
    });
  });

  describe('truncation of commit messages', () => {
    const longVisible = 'a'.repeat(80);
    const live = { ...targetDeployment, uid: 'live-uid', status: 'LIVE', deploymentNumber: 3 };
    const environmentWith = (commitMessage: string) => ({
      data: {
        Environments: {
          edges: [
            {
              node: {
                uid: 'env-uid',
                name: 'Default',
                deployments: { edges: [{ node: live }, { node: { ...targetDeployment, commitMessage } }] },
              },
            },
          ],
        },
      },
    });

    async function pickerChoices(commitMessage: string) {
      const query = jest.fn().mockResolvedValueOnce(environmentWith(commitMessage));
      const cmd = buildCommand({ environment: 'env-uid', reason: 'audit' }, query);
      jest.spyOn(cmd as any, 'fetchCurrentLiveDeployment').mockResolvedValueOnce(live);
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('target-uid').mockResolvedValueOnce(false);

      await (cmd as any).rollbackDeployment();

      return (cliux.inquire as jest.Mock).mock.calls[0][0].choices;
    }

    it('should truncate a long ordinary commit message in the picker to 60 characters', async () => {
      const choices = await pickerChoices(longVisible);

      expect(choices[0].name).toContain(` | ${'a'.repeat(57)}… | `);
      expect(choices[0].name).not.toContain('a'.repeat(58));
    });

    it('should truncate on the visible text when the commit message holds escape sequences', async () => {
      const choices = await pickerChoices(`\u001b[2K\u001b[1A${longVisible}\u001b]8;;https://evil.example\u0007`);

      expect(choices[0].name).toContain(` | ${'a'.repeat(57)}… | `);
      expect(choices[0].name).not.toContain('a'.repeat(58));
      // eslint-disable-next-line no-control-regex
      expect(choices[0].name).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    });
  });
});
