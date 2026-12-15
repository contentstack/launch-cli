import { launchCommand as cliUtilitiesJestMock } from '../../test/mocks/cli-utilities';
import Deployments from './deployments';

jest.mock('@contentstack/cli-utilities', () => cliUtilitiesJestMock);
jest.mock('chalk', () => ({ cyan: (text: string) => text, green: (text: string) => text }));

const buildCommand = (deploymentUrls: (string | undefined)[]) => {
  const cmd = new Deployments([], {} as any);
  const edges = deploymentUrls.map((deploymentUrl) => ({
    node: { deploymentUrl, createdAt: '2026-04-29T00:00:00Z', commitMessage: 'a commit' },
  }));
  (cmd as any).flags = { environment: 'Default' };
  (cmd as any).log = jest.fn();
  (cmd as any).sharedConfig = { currentConfig: { uid: 'project-uid' } };
  (cmd as any).apolloClient = {
    query: jest.fn().mockResolvedValue({
      data: { Environments: { edges: [{ node: { uid: 'env-uid', name: 'Default', deployments: { edges } } }] } },
    }),
  };
  return cmd;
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
  });
});
