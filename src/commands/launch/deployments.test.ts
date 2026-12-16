import { launchCommand as cliUtilitiesJestMock } from '../../test/mocks/cli-utilities';
import Deployments from './deployments';
import { cliux } from '@contentstack/cli-utilities';

jest.mock('@contentstack/cli-utilities', () => cliUtilitiesJestMock);
jest.mock('chalk', () => ({ cyan: (text: string) => text, green: (text: string) => text }));

const buildCommandFor = (environment: Record<string, any>, flags: Record<string, any>) => {
  const cmd = new Deployments([], {} as any);
  (cmd as any).flags = flags;
  (cmd as any).log = jest.fn();
  (cmd as any).sharedConfig = { currentConfig: { uid: 'project-uid' } };
  (cmd as any).apolloClient = {
    query: jest.fn().mockResolvedValue({ data: { Environments: { edges: [{ node: environment }] } } }),
  };
  return cmd;
};

const buildCommand = (deploymentUrls: (string | undefined)[]) => {
  const edges = deploymentUrls.map((deploymentUrl) => ({
    node: { deploymentUrl, createdAt: '2026-04-29T00:00:00Z', commitMessage: 'a commit' },
  }));
  return buildCommandFor({ uid: 'env-uid', name: 'Default', deployments: { edges } }, { environment: 'Default' });
};

const environmentWithControlCharacters = {
  uid: 'env-uid',
  name: 'Default\u001b[2K\u0007',
  deployments: {
    edges: [
      {
        node: {
          uid: 'deployment-uid',
          deploymentUrl: 'example.com\u0007',
          createdAt: '2026-04-29T00:00:00Z\u001b[1A',
          commitMessage:
            'fix page\u001b[1A\u001b[2K\u009b2K \u001b]8;;https://evil.example\u0007click\u001b]8;;\u0007\u0008\rdone',
        },
      },
    ],
  },
};

describe('Deployments Command', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('getEnvironments', () => {
    it('should list the https URL of each deployment', async () => {
      const cmd = buildCommand(['my-site.contentstackapps.com', 'https://other-site.contentstackapps.com']);

      const rows = await cmd.getEnvironments();

      expect(rows.map((row: Record<string, string>) => row.deploymentUrl)).toEqual([
        'https://my-site.contentstackapps.com',
        'https://other-site.contentstackapps.com',
      ]);
    });

    it('should leave the URL cell empty when the deployment URL is not a web address', async () => {
      const cmd = buildCommand(['https-handler://my-site.contentstackapps.com', undefined]);

      const rows = await cmd.getEnvironments();

      expect(rows.map((row: Record<string, string>) => row.deploymentUrl)).toEqual(['', '']);
    });

    it('should remove terminal control characters from the deployment rows', async () => {
      const cmd = buildCommandFor(environmentWithControlCharacters, { environment: 'env-uid' });

      const [row] = await cmd.getEnvironments();

      expect(row).toEqual({
        deploymentUrl: 'https://example.com ',
        createdAt: '2026-04-29T00:00:00Z',
        commitMessage: 'fix page click done',
        environment: 'Default ',
      });
    });

    it('should list environments without terminal control characters when asking to choose one', async () => {
      const cmd = buildCommandFor(environmentWithControlCharacters, {});
      (cliux.inquire as jest.Mock).mockResolvedValueOnce('Default ');

      const rows = await cmd.getEnvironments();

      const { choices } = (cliux.inquire as jest.Mock).mock.calls[0][0];
      expect(choices).toEqual([expect.objectContaining({ name: 'Default ', value: 'Default ' })]);
      expect(rows).toHaveLength(1);
    });
  });
});
