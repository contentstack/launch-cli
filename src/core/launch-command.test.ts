import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve as resolvePath, join } from 'node:path';

import { HttpClient, authHandler, configHandler } from '@contentstack/cli-utilities';
import { Errors } from '@oclif/core';

import { EXIT_RUNTIME, PROJECT_CONFIG_FILE } from './constants';
import { ProjectConfigStore } from './project-config';
import { getManageApiBaseUrl } from './region';
import { CancelledError, MissingInputError, UsageError } from './errors';
import { exactlyOneOf } from './rules';
import { LaunchApiError } from '../transport/errors';
import type { UxLike } from './prompt';
import type { AnyInputs } from './inputs';
import type { FlagKey } from '../resources';
import { LaunchCommand, projectConfigLoader, resolveLaunchContext } from './launch-command';
import * as serviceContext from './service-context';
import type { SearchListClass } from './search-list';
import { promptLibrary, utilitiesLoader } from './search-list';
import { pretendTerminal, stdinReportingTTY, stdoutReportingTTY } from '../../test/support/terminal';

const ORG_UID = 'blt1111111111111111';
const ORG_FROM_FLAG = 'blt2222222222222222';
const PROJECT_FROM_CONFIG = 'a'.repeat(24);

class Probe extends LaunchCommand {
  static flags = {};
  static inputs = {};

  async run(): Promise<void> {
    return undefined;
  }
}

class ProbeWithoutInputs extends LaunchCommand {
  static flags = {};

  async run(): Promise<void> {
    return undefined;
  }
}

class ProbeWithRules extends LaunchCommand {
  static flags = {};
  static inputs = { org: {}, limit: {} };
  static rules = [exactlyOneOf('org', 'limit')];

  async run(): Promise<void> {
    return undefined;
  }
}

class ProbeWithYes extends LaunchCommand {
  static flags = {};
  static inputs = { yes: {} };

  async run(): Promise<void> {
    return undefined;
  }
}

function probe(): Probe & { error: jest.Mock } {
  const instance = new Probe([], {} as never) as Probe & { error: jest.Mock };
  (instance as unknown as { error: unknown }).error = jest.fn();
  return instance;
}

function stdoutIsTTY(value: boolean): void {
  Object.defineProperty(process.stdout, 'isTTY', { value, configurable: true });
}

interface Wire {
  queries: unknown[];
  bodies: unknown[];
  sent: [string, string][];
}

function fakeHttpClient(
  onBaseUrl: (url: string) => void,
  onHeaders: (headers: Record<string, string>) => void = () => undefined,
  wire: Wire = { queries: [], bodies: [], sent: [] },
) {
  const client: Record<string, unknown> = {};
  client.baseUrl = (url: string) => {
    onBaseUrl(url);
    return client;
  };
  client.interceptors = { response: { use: () => 0 } };
  client.requestConfig = () => ({});
  client.asJson = () => client;
  client.timeout = () => client;
  client.headers = (headers: Record<string, string>) => {
    onHeaders(headers);
    return client;
  };
  client.queryParams = (query: unknown) => {
    wire.queries.push(query);
    return client;
  };
  client.payload = (body: unknown) => {
    wire.bodies.push(body);
    return client;
  };
  client.send = async (method: string, path: string) => {
    wire.sent.push([method, path]);
    return {
      status: 200,
      data: { projects: [], pagination: { count: 0, limit: 0, skip: 0 }, project: { uid: 'p1', name: 'Renamed' } },
    };
  };
  return client as unknown as ReturnType<typeof HttpClient.create>;
}

describe('LaunchCommand.catch', () => {
  const original = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

  beforeEach(() => stdoutIsTTY(false));

  afterEach(() => {
    if (original) {
      Object.defineProperty(process.stdout, 'isTTY', original);
    } else {
      delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });

  async function caught(err: Error) {
    const instance = probe();
    const lines: string[] = [];
    const spy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      lines.push(String(chunk).replace(/\n$/, ''));
      return true;
    });
    const thrown = (await instance['catch'](err)
      .catch((failure: unknown) => failure)
      .finally(() => spy.mockRestore())) as Errors.CLIError & { skipOclifErrorHandling?: boolean };

    return { instance, lines, thrown };
  }

  it.each([
    [new MissingInputError('org', { config: true }), 2],
    [new UsageError('No project named "ghost" found in this organization.'), 2],
    [new CancelledError(), 3],
    [new LaunchApiError(404, [{ code: 'launch.SOMETHING.ELSE', message: 'the api said no' }]), 1],
    [new LaunchApiError(500, []), 1],
  ])('prints %p once as a lowercase error line and exits %i without oclif printing it again', async (err, exit) => {
    const { instance, lines, thrown } = await caught(err);

    expect(lines).toEqual([`error: ${err.message}`]);
    expect(thrown).toBeInstanceOf(Errors.CLIError);
    expect(thrown.message).toBe(err.message);
    expect(thrown.oclif.exit).toBe(exit);
    expect(thrown.skipOclifErrorHandling).toBe(true);
    expect(instance.error).not.toHaveBeenCalled();
  });

  it('prints the whole error line in red when the output is a terminal', async () => {
    stdoutIsTTY(true);

    const { lines } = await caught(new UsageError('No project named "ghost" found in this organization.'));

    expect(lines).toEqual(['\u001b[31merror: No project named "ghost" found in this organization.\u001b[39m']);
  });

  it('prints an oclif error, such as an unknown flag, the same way and keeps its exit code', async () => {
    const { lines, thrown } = await caught(new Errors.CLIError('Nonexistent flag: --json', { exit: 2 }));

    expect(lines).toEqual(['error: Nonexistent flag: --json']);
    expect(thrown.oclif.exit).toBe(2);
    expect(thrown.skipOclifErrorHandling).toBe(true);
  });

  it('lets an exit request pass through untouched and prints nothing', async () => {
    const exit = new Errors.ExitError(3);

    const { lines, thrown } = await caught(exit);

    expect(lines).toEqual([]);
    expect(thrown).toBe(exit);
  });

  it('prints an unexpected failure as an error line and exits 1, keeping the stack for DEBUG runs', async () => {
    const { lines, thrown } = await caught(new Error('boom'));

    expect(lines).toEqual(['error: boom']);
    expect(thrown.oclif.exit).toBe(1);
    expect(thrown.skipOclifErrorHandling).toBe(true);
  });
});

afterEach(() => {
  process.exitCode = undefined;
});

const QUESTION = 'Delete project "marketing-site"?';
const REQUIREMENT = 'Deleting the project "marketing-site" needs confirmation.';

describe('LaunchCommand.confirm', () => {
  function gated(yes: boolean, isTTY: boolean, answer?: boolean) {
    const instance = new ProbeWithYes([], {} as never) as ProbeWithYes & { error: jest.Mock };
    (instance as unknown as { error: unknown }).error = jest.fn();
    const inquired: unknown[] = [];
    const ux: UxLike = {
      print: () => undefined,
      inquire: async (payload: unknown) => {
        inquired.push(payload);
        return answer as never;
      },
    };
    (instance as unknown as { ux: UxLike }).ux = ux;
    (instance as unknown as { services: { ux: UxLike; isTTY: boolean } }).services = { ux, isTTY };
    (instance as unknown as { resolved: Record<string, unknown> }).resolved = { yes };
    return { instance, inquired };
  }

  it('throws a developer error when the command has not declared yes: {} in its static inputs', async () => {
    const instance = probe();
    (instance as unknown as { services: { ux: UxLike; isTTY: boolean } }).services = {
      ux: { print: () => undefined, inquire: async () => undefined as never },
      isTTY: false,
    };
    (instance as unknown as { resolved: Record<string, unknown> }).resolved = {};

    await expect(instance['confirm'](QUESTION, REQUIREMENT)).rejects.toThrow(
      'Probe calls confirm() but does not declare yes: {} in its static inputs.',
    );
  });

  it('resolves true without prompting when --yes was supplied, even with no TTY', async () => {
    const { instance, inquired } = gated(true, false);

    await expect(instance['confirm'](QUESTION, REQUIREMENT)).resolves.toBe(true);

    expect(inquired).toEqual([]);
    expect(instance.error).not.toHaveBeenCalled();
  });

  it('prompts on a TTY and resolves true when the user accepts', async () => {
    const { instance, inquired } = gated(false, true, true);

    await expect(instance['confirm'](QUESTION, REQUIREMENT)).resolves.toBe(true);

    expect(inquired).toEqual([
      { type: 'confirm', name: 'confirm', message: QUESTION, default: false },
    ]);
  });

  it('resolves false when the user declines on a TTY, leaving the command to report it', async () => {
    const { instance, inquired } = gated(false, true, false);

    await expect(instance['confirm'](QUESTION, REQUIREMENT)).resolves.toBe(false);

    expect(inquired).toHaveLength(1);
    expect(instance.error).not.toHaveBeenCalled();
  });

  it('fails as a usage error without prompting when there is no TTY and no --yes', async () => {
    const { instance, inquired } = gated(false, false);

    const spy = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const rejection = await instance['confirm'](QUESTION, REQUIREMENT).catch((err: Error) => err);
    const reported = (await instance['catch'](rejection as Error).catch((err: unknown) => err)) as Errors.CLIError;

    expect(rejection).toBeInstanceOf(UsageError);
    expect(inquired).toEqual([]);
    expect(reported.message).toBe(
      'Deleting the project "marketing-site" needs confirmation. Pass --yes to confirm without an interactive terminal.',
    );
    expect(reported.oclif.exit).toBe(2);
    spy.mockRestore();
  });

  it('does not accept a truthy non-boolean yes value as a confirmation', async () => {
    const { instance, inquired } = gated('true' as unknown as boolean, false);

    const rejection = await instance['confirm'](QUESTION, REQUIREMENT).catch((err: Error) => err);

    expect(rejection).toBeInstanceOf(UsageError);
    expect(inquired).toEqual([]);
  });
});

describe('LaunchCommand.requireAuth', () => {
  it('does nothing when the user is authenticated', () => {
    const instance = probe();
    const spy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);

    instance['requireAuth']();

    expect(instance.error).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('reports a runtime error when the user is not authenticated', () => {
    const instance = probe();
    const spy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(false);

    instance['requireAuth']();

    expect(instance.error).toHaveBeenCalledWith('You are not logged in. Run csdx auth:login to continue.', {
      exit: EXIT_RUNTIME,
    });
    spy.mockRestore();
  });
});

describe('LaunchCommand.init', () => {
  it('never reaches the real authHandler/configHandler singletons that api calls in this suite fall through to', () => {
    expect(jest.isMockFunction(configHandler.get)).toBe(true);
    expect(jest.isMockFunction(authHandler.compareOAuthExpiry)).toBe(true);
  });

  it('parses using the declared flags and base flags, and wires the hub url into the built client', async () => {
    const instance = probe();
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    const restoreTTY = pretendTerminal();
    Object.defineProperty(instance, 'launchRegion', {
      value: { launchHubUrl: 'https://launch-api.test' },
      configurable: true,
    });
    Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
    const parseMock = jest.fn().mockResolvedValue({ flags: {} });
    (instance as unknown as { parse: jest.Mock }).parse = parseMock;
    let capturedBaseUrl: string | undefined;
    const createSpy = jest.spyOn(HttpClient, 'create').mockReturnValue(fakeHttpClient((url) => {
      capturedBaseUrl = url;
    }));

    await instance.init();
    await instance['services'].api.projects.list({ org: ORG_UID });

    expect(parseMock).toHaveBeenCalledWith({ flags: Probe.flags, baseFlags: LaunchCommand.baseFlags, strict: true });
    expect(capturedBaseUrl).toBe(getManageApiBaseUrl('https://launch-api.test'));
    expect(instance['services'].isTTY).toBe(true);
    expect(instance['services'].ux).toBe(instance['ux']);
    expect(instance['resolved']).toEqual({});

    createSpy.mockRestore();
    authSpy.mockRestore();
    restoreTTY();
  });

  it('registers the searchable picker on the inquirer terminalUx prompts through before anything can prompt', async () => {
    const prompts = promptLibrary().prompt.prompts;
    delete prompts['search-list'];
    const instance = probe();
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    Object.defineProperty(instance, 'launchRegion', { value: { launchHubUrl: 'https://launch-api.test' }, configurable: true });
    Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
    let registeredWhenParsed: unknown;
    (instance as unknown as { parse: jest.Mock }).parse = jest.fn(async () => {
      registeredWhenParsed = prompts['search-list'];
      return { flags: {} };
    });

    await instance.init();

    expect((registeredWhenParsed as SearchListClass).prototype).toBeInstanceOf(
      utilitiesLoader()('inquirer-search-list') as SearchListClass,
    );
    expect(prompts['search-list']).toBe(registeredWhenParsed);
    authSpy.mockRestore();
  });

  it('raises the stdin listener limit so a long run of prompts does not warn of a leak', async () => {
    const instance = probe();
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    Object.defineProperty(instance, 'launchRegion', { value: { launchHubUrl: 'https://launch-api.test' }, configurable: true });
    Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
    (instance as unknown as { parse: jest.Mock }).parse = jest.fn().mockResolvedValue({ flags: {} });
    const previous = process.stdin.getMaxListeners();

    await instance.init();

    expect(process.stdin.getMaxListeners()).toBe(50);
    process.stdin.setMaxListeners(previous);
    authSpy.mockRestore();
  });

  it('derives the hub url from the configured region cma when the region declares no launch hub url', async () => {
    const instance = probe();
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    const regionSpy = jest.spyOn(configHandler, 'get').mockImplementation((key: string) => {
      if (key === 'region') return { cma: 'api.contentstack.io' };
      return key === 'authorisationType' ? 'BASIC' : undefined;
    });
    Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
    (instance as unknown as { parse: jest.Mock }).parse = jest.fn().mockResolvedValue({ flags: {} });
    let capturedBaseUrl: string | undefined;
    const createSpy = jest.spyOn(HttpClient, 'create').mockReturnValue(fakeHttpClient((url) => {
      capturedBaseUrl = url;
    }));

    const contextSpy = jest.spyOn(serviceContext, 'buildServiceContext');

    await instance.init();
    await instance['services'].api.projects.list({ org: ORG_UID });

    expect(capturedBaseUrl).toBe(getManageApiBaseUrl('https://launch-api.contentstack.com'));
    expect(contextSpy).toHaveBeenCalledWith(
      expect.objectContaining({ launchHubUrl: 'https://launch-api.contentstack.com', cma: 'api.contentstack.io' }),
    );

    createSpy.mockRestore();
    regionSpy.mockRestore();
    authSpy.mockRestore();
  });

  it('fails with a usage error instead of a type error when no region is configured', async () => {
    const instance = probe();
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
    (instance as unknown as { parse: jest.Mock }).parse = jest.fn().mockResolvedValue({ flags: {} });

    await expect(instance.init()).rejects.toBeInstanceOf(UsageError);
    await expect(instance.init()).rejects.toThrow(
      'Region not configured. Set it with csdx config:set:region.',
    );

    authSpy.mockRestore();
  });

  it('resolves no inputs instead of throwing when the subclass declares no static inputs', async () => {
    const instance = new ProbeWithoutInputs([], {} as never) as ProbeWithoutInputs & { error: jest.Mock };
    (instance as unknown as { error: unknown }).error = jest.fn();
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    Object.defineProperty(instance, 'launchRegion', {
      value: { launchHubUrl: 'https://launch-api.test' },
      configurable: true,
    });
    Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
    (instance as unknown as { parse: jest.Mock }).parse = jest.fn().mockResolvedValue({ flags: {} });

    await instance.init();

    expect(instance['resolved']).toEqual({});
    authSpy.mockRestore();
  });
});

describe('LaunchCommand.init authentication gate', () => {
  it('parses the flags first, so a bad flag is a usage error, then stops at the auth check without building the service context', async () => {
    const instance = new Probe([], {} as never) as Probe & { error: jest.Mock };
    const failure = new Error('You are not logged in. Run csdx auth:login to continue.');
    (instance as unknown as { error: unknown }).error = jest.fn(() => {
      throw failure;
    });
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(false);
    const parseMock = jest.fn().mockResolvedValue({ flags: {} });
    (instance as unknown as { parse: jest.Mock }).parse = parseMock;
    const createSpy = jest.spyOn(HttpClient, 'create');

    await expect(instance.init()).rejects.toBe(failure);

    expect(instance.error).toHaveBeenCalledWith('You are not logged in. Run csdx auth:login to continue.', {
      exit: EXIT_RUNTIME,
    });
    expect(parseMock).toHaveBeenCalledTimes(1);
    expect(createSpy).not.toHaveBeenCalled();
    expect(instance['services']).toBeUndefined();
    expect(instance['resolved']).toBeUndefined();

    createSpy.mockRestore();
    authSpy.mockRestore();
  });
});

describe('LaunchCommand.init password on the command line', () => {
  it('leaves -p and its value to the flag parser when the command has no --password flag', async () => {
    const instance = new Probe(['-p', 'staging'], {} as never);
    const parserRefusal = new Error('Nonexistent flag: -p');
    (instance as unknown as { parse: jest.Mock }).parse = jest.fn().mockRejectedValue(parserRefusal);

    await expect(instance.init()).rejects.toBe(parserRefusal);
  });
});

describe('LaunchCommand.init terminal detection', () => {
  it.each([[false], [undefined]])('resolves isTTY to false when process.stdin.isTTY is %p', async (isTTY) => {
    const instance = probe();
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    const restoreTTY = stdinReportingTTY(isTTY);
    Object.defineProperty(instance, 'launchRegion', {
      value: { launchHubUrl: 'https://launch-api.test' },
      configurable: true,
    });
    Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
    (instance as unknown as { parse: jest.Mock }).parse = jest.fn().mockResolvedValue({ flags: {} });

    await instance.init();

    expect(instance['services'].isTTY).toBe(false);

    authSpy.mockRestore();
    restoreTTY();
  });

  it.each([
    [true, false],
    [false, true],
    [true, undefined],
  ])(
    'takes whether output reaches a terminal from stdout, not stdin (stdin %p, stdout %p)',
    async (stdin, stdout) => {
      const instance = probe();
      const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
      const restoreStdin = stdinReportingTTY(stdin);
      const restoreStdout = stdoutReportingTTY(stdout);
      Object.defineProperty(instance, 'launchRegion', {
        value: { launchHubUrl: 'https://launch-api.test' },
        configurable: true,
      });
      Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
      (instance as unknown as { parse: jest.Mock }).parse = jest.fn().mockResolvedValue({ flags: {} });

      try {
        await instance.init();
      } finally {
        restoreStdout();
        restoreStdin();
        authSpy.mockRestore();
      }

      expect(instance['services'].isTTY).toBe(stdin);
      expect(instance['services'].outputIsTTY).toBe(stdout === true);
    },
  );

  it('sends the oclif user agent, the query and the body on the requests the context makes', async () => {
    const instance = probe();
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    Object.defineProperty(instance, 'launchRegion', {
      value: { launchHubUrl: 'https://launch-api.test' },
      configurable: true,
    });
    Object.defineProperty(instance, 'config', { value: { userAgent: 'csdx-cli/2.0.0 darwin-arm64' }, configurable: true });
    (instance as unknown as { parse: jest.Mock }).parse = jest.fn().mockResolvedValue({ flags: {} });
    let capturedHeaders: Record<string, string> | undefined;
    const wire: Wire = { queries: [], bodies: [], sent: [] };
    const createSpy = jest.spyOn(HttpClient, 'create').mockReturnValue(
      fakeHttpClient(
        () => undefined,
        (headers) => {
          capturedHeaders = headers;
        },
        wire,
      ),
    );

    await instance.init();
    await instance['services'].api.projects.list({ org: ORG_UID, limit: 5, skip: 10 });
    await instance['services'].api.projects.update({ org: ORG_UID, project: 'p1', update: { name: 'Renamed' } });

    expect(capturedHeaders?.['X-CS-CLI']).toBe('csdx-cli/2.0.0 darwin-arm64');
    expect(wire.sent).toEqual([
      ['GET', '/projects'],
      ['PUT', '/projects/p1'],
    ]);
    expect(wire.queries).toEqual([{ limit: 5, skip: 10 }]);
    expect(wire.bodies).toEqual([{ name: 'Renamed' }]);

    createSpy.mockRestore();
    authSpy.mockRestore();
  });
});

class ProbeWithOrg extends LaunchCommand {
  static flags = {};
  static inputs = { org: {} };

  async run(): Promise<void> {
    return undefined;
  }
}

class ProbeWithOrgAndType extends LaunchCommand {
  static flags = {};
  static inputs = { org: {}, type: {}, limit: {} };
  static rules = [exactlyOneOf('org', 'type')];

  async run(): Promise<void> {
    return undefined;
  }
}

class ProbeWithOrgAndProject extends LaunchCommand {
  static flags = {};
  static inputs = { org: {}, project: { required: true } };

  async run(): Promise<void> {
    return undefined;
  }
}

describe('LaunchCommand.init config file notice', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
    tempDirs.length = 0;
  });

  type Layout = 'cwd' | 'data-dir' | 'config';

  interface InitOptions {
    layout?: Layout;
    command?: new (argv: string[], config: never) => LaunchCommand;
    contents?: unknown;
    inquire?: UxLike['inquire'];
  }

  async function initWithConfig(
    flags: Record<string, unknown>,
    {
      layout = 'cwd',
      command = ProbeWithOrg,
      contents = { project: { organizationUid: 'org-from-cwd' } },
      inquire = async () => undefined as never,
    }: InitOptions = {},
  ): Promise<{ failure: unknown; printed: string[]; stderr: string[]; configFile: string }> {
    const dir = mkdtempSync(join(tmpdir(), 'launch-cli-'));
    tempDirs.push(dir);
    const configFile = join(dir, layout === 'config' ? 'named.json' : PROJECT_CONFIG_FILE);
    writeFileSync(configFile, JSON.stringify(contents));
    const layoutFlags: Record<Layout, Record<string, unknown>> = {
      cwd: {},
      'data-dir': { 'data-dir': dir },
      config: { config: configFile },
    };
    jest.spyOn(process, 'cwd').mockReturnValue(layout === 'cwd' ? dir : tmpdir());
    jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    const instance = new command([], {} as never);
    Object.defineProperty(instance, 'launchRegion', {
      value: { launchHubUrl: 'https://launch-api.test' },
      configurable: true,
    });
    Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
    (instance as unknown as { parse: jest.Mock }).parse = jest
      .fn()
      .mockResolvedValue({ flags: { ...layoutFlags[layout], ...flags } });
    const printed: string[] = [];
    const ux: UxLike = { print: (message) => printed.push(message), inquire };
    Object.defineProperty(instance, 'ux', { value: ux, configurable: true });
    const stderr: string[] = [];
    jest.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      stderr.push(String(chunk));
      return true;
    });

    const failure = await instance.init().then(
      () => undefined,
      (error: unknown) => error,
    );

    return { failure, printed, stderr, configFile: resolvePath(configFile) };
  }

  it('writes the notice to stderr, never stdout, when a value came from the config file', async () => {
    const { failure, printed, stderr, configFile } = await initWithConfig({});

    expect(failure).toBeUndefined();
    expect(stderr).toEqual([`Using the organization UID from ${configFile}.\n`]);
    expect(printed).toEqual([]);
  });

  it('colours only the config file path cyan when stdout is a terminal', async () => {
    const restore = stdoutReportingTTY(true);

    const { failure, printed, stderr, configFile } = await initWithConfig({}).finally(restore);

    expect(failure).toBeUndefined();
    expect(stderr).toEqual([`Using the organization UID from \u001b[36m${configFile}\u001b[39m.\n`]);
    expect(printed).toEqual([]);
  });

  it('prints nothing when every value came from a flag', async () => {
    const { failure, printed, stderr } = await initWithConfig({ org: ORG_FROM_FLAG });

    expect(failure).toBeUndefined();
    expect(printed).toEqual([]);
    expect(stderr).toEqual([]);
  });

  it.each<Layout>(['cwd', 'data-dir', 'config'])(
    'prints the notice on stderr before the missing-input error when the org came from the config file (%s)',
    async (layout) => {
      const { failure, printed, stderr, configFile } = await initWithConfig(
        {},
        { layout, command: ProbeWithOrgAndProject },
      );

      expect(failure).toBeInstanceOf(MissingInputError);
      expect((failure as MissingInputError).flag).toBe('project');
      expect(stderr).toEqual([`Using the organization UID from ${configFile}.\n`]);
      expect(printed).toEqual([]);
    },
  );

  it('colours only the config file path cyan on a terminal when a later input fails', async () => {
    const restore = stdoutReportingTTY(true);

    const { failure, printed, stderr, configFile } = await initWithConfig(
      {},
      { command: ProbeWithOrgAndProject },
    ).finally(restore);

    expect(failure).toBeInstanceOf(MissingInputError);
    expect(stderr).toEqual([`Using the organization UID from \u001b[36m${configFile}\u001b[39m.\n`]);
    expect(printed).toEqual([]);
  });

  it('names only the organization when a project flag beats the config file and then names no project', async () => {
    const headers: Record<string, string>[] = [];
    jest.spyOn(HttpClient, 'create').mockReturnValue(fakeHttpClient(() => undefined, (sent) => headers.push(sent)));

    const { failure, printed, stderr, configFile } = await initWithConfig(
      { project: 'ghost' },
      {
        command: ProbeWithOrgAndProject,
        contents: { project: { organizationUid: 'org-from-cwd', uid: PROJECT_FROM_CONFIG } },
      },
    );

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe('No project named "ghost" found in this organization.');
    expect(stderr).toEqual([`Using the organization UID from ${configFile}.\n`]);
    expect(printed).toEqual([]);
    expect(headers.map((sent) => sent['x-organization-uid'])).toEqual(['org-from-cwd']);
  });

  it('prints nothing when the org flag is a name, so the config file was never read', async () => {
    const loadSpy = jest.spyOn(ProjectConfigStore.prototype, 'load');

    const { failure, printed, stderr } = await initWithConfig({ org: 'acme' }, { command: ProbeWithOrgAndProject });

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe('--org accepts an organization UID, not a name.');
    expect(loadSpy).not.toHaveBeenCalled();
    expect(stderr).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('names only the organization when a cross-flag rule fails after a prompt and a default filled the rest', async () => {
    const restore = pretendTerminal();

    const { failure, printed, stderr, configFile } = await initWithConfig(
      {},
      { command: ProbeWithOrgAndType, inquire: async () => 'FileUpload' as never },
    ).finally(restore);

    expect(failure).toBeInstanceOf(UsageError);
    expect(String(failure)).toContain('exactly one of --org, --type');
    expect(stderr).toEqual([`Using the organization UID from ${configFile}.\n`]);
    expect(printed).toEqual([]);
  });

  it.each<Layout>(['cwd', 'data-dir', 'config'])(
    'names both inputs when a uid read from the config file is rejected by its lookup (%s)',
    async (layout) => {
      const requests: [string, string][] = [];
      const stale = fakeHttpClient(() => undefined, undefined, { queries: [], bodies: [], sent: requests });
      jest.spyOn(HttpClient, 'create').mockReturnValue(stale);
      (stale as unknown as { send: unknown }).send = async (method: string, path: string) => {
        requests.push([method, path]);
        return { status: 200, data: { project: { uid: PROJECT_FROM_CONFIG, organizationUid: 'org-of-someone-else' } } };
      };

      const { failure, printed, stderr, configFile } = await initWithConfig(
        {},
        {
          layout,
          command: ProbeWithOrgAndProject,
          contents: { project: { organizationUid: 'org-from-cwd', uid: PROJECT_FROM_CONFIG } },
        },
      );

      expect(failure).toBeInstanceOf(UsageError);
      expect((failure as UsageError).message).toBe(
        `No project with UID "${PROJECT_FROM_CONFIG}" found in this organization.`,
      );
      expect(requests).toEqual([['GET', `/projects/${PROJECT_FROM_CONFIG}`]]);
      expect(stderr).toEqual([`Using the organization and project UIDs from ${configFile}.\n`]);
      expect(printed).toEqual([]);
    },
  );

  it('prints no notice when the user cancels a prompt after the org came from the config file', async () => {
    const restore = pretendTerminal();
    const cancelled = new CancelledError();
    const picker = fakeHttpClient(() => undefined);
    jest.spyOn(HttpClient, 'create').mockReturnValue(picker);
    (picker as unknown as { send: unknown }).send = async () => ({
      status: 200,
      data: { projects: [{ uid: PROJECT_FROM_CONFIG, name: 'Project One' }], pagination: { count: 1, limit: 1, skip: 0 } },
    });
    const prompts: unknown[] = [];

    const { failure, printed, stderr } = await initWithConfig(
      {},
      {
        command: ProbeWithOrgAndProject,
        inquire: async (question) => {
          prompts.push(question);
          throw cancelled;
        },
      },
    ).finally(restore);

    expect(prompts).toHaveLength(1);
    expect(failure).toBe(cancelled);
    expect(stderr).toEqual([]);
    expect(printed).toEqual([]);
  });
});

describe('LaunchCommand.init rules', () => {
  it('evaluates the rules the subclass declares as a static rules array', async () => {
    const instance = new ProbeWithRules([], {} as never) as ProbeWithRules & { error: jest.Mock };
    (instance as unknown as { error: unknown }).error = jest.fn();
    const authSpy = jest.spyOn(authHandler, 'isAuthenticated').mockReturnValue(true);
    Object.defineProperty(instance, 'launchRegion', {
      value: { launchHubUrl: 'https://launch-api.test' },
      configurable: true,
    });
    Object.defineProperty(instance, 'config', { value: { userAgent: 'cli/2.0.0' }, configurable: true });
    (instance as unknown as { parse: jest.Mock }).parse = jest
      .fn()
      .mockResolvedValue({ flags: { org: ORG_UID, limit: 10 } });

    await expect(instance.init()).rejects.toThrow('Pass exactly one of --org, --limit; --org, --limit were supplied.');

    authSpy.mockRestore();
  });
});

describe('resolveLaunchContext rules', () => {
  it('passes the declared rules through to the resolver, which evaluates them', async () => {
    const promise = resolveLaunchContext({
      flags: { org: ORG_UID, limit: 10 },
      inputs: { org: {}, limit: {} },
      rules: [exactlyOneOf('org', 'limit')],
      launchHubUrl: 'https://launch-api.test',
      analyticsInfo: 'cli/2.0.0',
      ux: { print: () => undefined, inquire: async () => undefined as never },
      isTTY: false,
    });

    await expect(promise).rejects.toBeInstanceOf(UsageError);
    await expect(promise).rejects.toThrow('Pass exactly one of --org, --limit; --org, --limit were supplied.');
  });
});

describe('resolveLaunchContext', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    tempDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true }));
    tempDirs.length = 0;
  });

  it('reads .cs-launch.json from the default data-dir/config path when neither flag is supplied', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'launch-cli-'));
    tempDirs.push(dir);
    writeFileSync(join(dir, PROJECT_CONFIG_FILE), JSON.stringify({ project: { organizationUid: 'org-from-cwd' } }));
    const cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(dir);
    const loadSpy = jest.spyOn(ProjectConfigStore.prototype, 'load');

    const result = await resolveLaunchContext({
      flags: {},
      inputs: { org: {} },
      launchHubUrl: 'https://launch-api.test',
      analyticsInfo: 'cli/2.0.0',
      ux: { print: () => undefined, inquire: async () => undefined as never },
      isTTY: false,
    });

    expect((loadSpy.mock.instances[0] as ProjectConfigStore).path).toBe(resolvePath(dir, PROJECT_CONFIG_FILE));
    expect(result.configPath).toBe(resolvePath(dir, PROJECT_CONFIG_FILE));
    expect(result.dataDir).toBe(dir);
    expect(result.resolved).toEqual({ org: 'org-from-cwd' });
    expect(result.services.isTTY).toBe(false);
    cwdSpy.mockRestore();
    loadSpy.mockRestore();
  });

  it('reads the config file from the supplied data-dir using the default file name when no config flag is given', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'launch-cli-'));
    tempDirs.push(dir);
    writeFileSync(
      join(dir, PROJECT_CONFIG_FILE),
      JSON.stringify({ project: { organizationUid: 'org-from-data-dir' } }),
    );

    const result = await resolveLaunchContext({
      flags: { 'data-dir': dir },
      inputs: { org: {} },
      launchHubUrl: 'https://launch-api.test',
      analyticsInfo: 'cli/2.0.0',
      ux: { print: () => undefined, inquire: async () => undefined as never },
      isTTY: false,
    });

    expect(result.resolved).toEqual({ org: 'org-from-data-dir' });
    expect(result.configPath).toBe(resolvePath(dir, PROJECT_CONFIG_FILE));
  });

  it('reads the exact file named by the config flag, ignoring data-dir and the default file name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'launch-cli-'));
    tempDirs.push(dir);
    const customPath = join(dir, 'custom.json');
    writeFileSync(customPath, JSON.stringify({ project: { organizationUid: 'org-from-custom-config' } }));
    const ux = { print: () => undefined, inquire: async () => undefined as never };

    const result = await resolveLaunchContext({
      flags: { 'data-dir': '/should/not/be/used', config: customPath },
      inputs: { org: {} },
      launchHubUrl: 'https://launch-api.test',
      analyticsInfo: 'cli/2.0.0',
      ux,
      isTTY: true,
    });

    expect(result.resolved).toEqual({ org: 'org-from-custom-config' });
    expect(result.configPath).toBe(customPath);
    expect(result.services.ux).toBe(ux);
    expect(result.services.isTTY).toBe(true);
  });

  async function contextInFolderHoldingAnOrg(flags: Partial<Record<FlagKey, unknown>>) {
    const dir = mkdtempSync(join(tmpdir(), 'launch-cli-'));
    tempDirs.push(dir);
    writeFileSync(join(dir, PROJECT_CONFIG_FILE), JSON.stringify({ project: { organizationUid: 'org-from-cwd' } }));
    jest.spyOn(process, 'cwd').mockReturnValue(dir);

    return resolveLaunchContext({
      flags,
      inputs: { org: {} },
      launchHubUrl: 'https://launch-api.test',
      analyticsInfo: 'cli/2.0.0',
      ux: { print: () => undefined, inquire: async () => undefined as never },
      isTTY: false,
    });
  }

  it('words a notice naming the values the config file supplied and where that file is', async () => {
    const result = await contextInFolderHoldingAnOrg({});

    expect(result.configNotice).toBe(`Using the organization UID from ${result.configPath}.`);
  });

  it('names a config file passed by a relative --config path by its full path', async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'launch-cli-')));
    tempDirs.push(dir);
    writeFileSync(join(dir, 'staging.json'), JSON.stringify({ project: { organizationUid: 'org-from-staging' } }));
    const startedIn = process.cwd();
    process.chdir(dir);

    try {
      const result = await resolveLaunchContext({
        flags: { config: 'staging.json' },
        inputs: { org: {} },
        launchHubUrl: 'https://launch-api.test',
        analyticsInfo: 'cli/2.0.0',
        ux: { print: () => undefined, inquire: async () => undefined as never },
        isTTY: false,
      });

      expect(result.configNotice).toBe(`Using the organization UID from ${join(dir, 'staging.json')}.`);
    } finally {
      process.chdir(startedIn);
    }
  });

  it('words no notice when the flags supplied every value the config file also holds', async () => {
    const result = await contextInFolderHoldingAnOrg({ org: ORG_FROM_FLAG });

    expect(result.configNotice).toBeUndefined();
  });

  async function brokenConfigFor(inputs: AnyInputs, flags: Partial<Record<FlagKey, unknown>> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'launch-cli-'));
    tempDirs.push(dir);
    writeFileSync(join(dir, PROJECT_CONFIG_FILE), '{ not json');
    const cwdSpy = jest.spyOn(process, 'cwd').mockReturnValue(dir);

    try {
      return await resolveLaunchContext({
        flags,
        inputs,
        launchHubUrl: 'https://launch-api.test',
        analyticsInfo: 'cli/2.0.0',
        ux: { print: () => undefined, inquire: async () => undefined as never },
        isTTY: false,
      }).catch((error: Error) => error);
    } finally {
      cwdSpy.mockRestore();
    }
  }

  it('suggests only --org in a config-file error when the command reads org but not project', async () => {
    const error = await brokenConfigFor({ org: {} });

    expect(error).toBeInstanceOf(UsageError);
    expect((error as UsageError).message).toContain('is not valid JSON. Pass --org to skip it.');
  });

  it('suggests both --org and --project when the command reads both from the config', async () => {
    const error = await brokenConfigFor({ org: {}, project: {} });

    expect((error as UsageError).message).toContain('is not valid JSON. Pass --org and --project to skip it.');
  });

  it('drops a config-file hint flag the user already supplied, naming only the one still missing', async () => {
    const error = await brokenConfigFor({ org: {}, project: {} }, { org: 'blt2222222222222222' });

    expect((error as UsageError).message).toContain('is not valid JSON. Pass --project to skip it.');
  });

  it('names --org only when project is supplied but org is left to the config', async () => {
    const error = await brokenConfigFor({ org: {}, project: {} }, { project: 'a'.repeat(24) });

    expect((error as UsageError).message).toContain('is not valid JSON. Pass --org to skip it.');
  });

  it.each([
    ['empty', ''],
    ['whitespace-only', '   '],
  ])('keeps an %s flag in the hint, since the config is still read for it', async (_kind, org) => {
    const error = await brokenConfigFor({ org: {}, project: {} }, { org });

    expect((error as UsageError).message).toContain('is not valid JSON. Pass --org and --project to skip it.');
  });
});

describe('projectConfigLoader', () => {
  function store(config: object) {
    const load = jest.fn(() => config);

    return { store: { load } as unknown as ProjectConfigStore, load };
  }

  it('reads a default-location config only when a value is first needed, and only once', () => {
    const { store: lazy, load } = store({ organizationUid: ORG_UID });

    const loader = projectConfigLoader(lazy, false);

    expect(load).not.toHaveBeenCalled();
    expect(typeof loader).toBe('function');
    expect((loader as () => object)()).toEqual({ organizationUid: ORG_UID });
    expect((loader as () => object)()).toEqual({ organizationUid: ORG_UID });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('reads a config named by --config at once, so a wrong path fails before anything else happens', () => {
    const { store: named, load } = store({ uid: 'p1' });

    expect(projectConfigLoader(named, true)).toEqual({ uid: 'p1' });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('lets a load failure surface from the lazy read, not from building the loader', () => {
    const failing = { load: jest.fn(() => { throw new Error('branches disagree'); }) } as unknown as ProjectConfigStore;

    const loader = projectConfigLoader(failing, false);

    expect(() => (loader as () => object)()).toThrow('branches disagree');
  });
});
