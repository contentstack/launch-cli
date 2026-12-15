import { launchCommand as cliUtilitiesJestMock } from '../../test/mocks/cli-utilities';
import Open from './open';
import { openUrl } from '../../util/open-url';
import { cliux } from '@contentstack/cli-utilities';

jest.mock('@contentstack/cli-utilities', () => cliUtilitiesJestMock);
jest.mock('../../util/open-url', () => ({ openUrl: jest.fn(async () => undefined) }));

const buildCommand = (deployments: Record<string, any>[]) => {
  const cmd = new Open([], {} as any);
  (cmd as any).log = jest.fn();
  (cmd as any).exit = jest.fn();
  (cmd as any).sharedConfig = { currentConfig: { uid: 'project-uid', deployments } };
  return cmd;
};

const printedOutput = () => (cliux.print as jest.Mock).mock.calls.map(([message]) => message).join('\n');

describe('Open Command', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('openWebsite', () => {
    it('should open the https URL of a deployment recorded as a bare host', async () => {
      const cmd = buildCommand([{ deploymentUrl: 'my-site.contentstackapps.com' }]);

      await cmd.openWebsite();

      expect(openUrl).toHaveBeenCalledWith('https://my-site.contentstackapps.com');
      expect(printedOutput()).toContain('https://my-site.contentstackapps.com');
      expect((cmd as any).exit).not.toHaveBeenCalled();
    });

    it.each([
      ['https-handler://my-site.contentstackapps.com'],
      ['httpsx:my-site'],
      ['file:///etc/hosts'],
      [undefined],
    ])('should refuse a deployment URL that is not a web address without printing or opening it: %p', async (url) => {
      const cmd = buildCommand([{ uid: 'deployment-uid', deploymentUrl: url }]);

      await cmd.openWebsite();

      expect(openUrl).not.toHaveBeenCalled();
      expect(cliux.print).not.toHaveBeenCalled();
      expect((cmd as any).log).toHaveBeenCalledWith('Website URL not found.!', 'error');
      expect((cmd as any).exit).toHaveBeenCalledWith(1);
    });
  });
});
