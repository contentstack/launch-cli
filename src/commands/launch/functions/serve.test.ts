import { cliux } from '@contentstack/cli-utilities';
import { Errors, Parser } from '@oclif/core';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { itWithoutRoot as itReadOnly, makeReadOnly, restoreWritable } from '../../../../test/support/read-only';
import { EXIT_RUNTIME, EXIT_USAGE } from '../../../core/constants';
import Contentfly from '../../../functions/index';
import {
  EdgeBundleError,
  EdgeRuntimeUnavailableError,
  LaunchJsonError,
  PortInUseError,
} from '../../../functions/function.errors';
import { Logger } from '../../../functions/function.logger';
import Functions from './serve';

jest.mock('../../../functions');

const mockServeEdge = jest.fn();
const mockEdgeModuleFactory = jest.fn();
jest.mock('../../../functions/edge/edge-runtime', () => mockEdgeModuleFactory());

const INVALID_PORT_MESSAGE = 'Invalid port number. Use a port between 0 and 65535.';
const invalidHostMessage = (value: string): string => `Invalid host "${value}". Use an IP address or a hostname.`;

function labelled(values: string[]): [string, string][] {
  return values.map((value) => [value.length > 40 ? `${value.slice(0, 12)}... (${value.length} characters)` : value, value]);
}
const HOST_DESCRIPTION =
  'Address to listen on, an IP address or a hostname. Defaults to the loopback addresses 127.0.0.1 and ::1. Use 0.0.0.0 to listen on every IPv4 interface, or :: on every interface. Applies to cloud functions only: --type edge always listens on 127.0.0.1.';

const loggedMessages: string[] = [];
const constructedWith: string[] = [];
const servedPorts: number[] = [];
const servedCalls: unknown[][] = [];
let serveResult: () => Promise<void>;
let originalParse: (typeof Functions.prototype)['parse'];
const originalPort = process.env.PORT;
const originalHost = process.env.HOST;
const temporaryDirectories: string[] = [];
let stdout: string[];
let stderr: string[];
let originalStreams: { _stdout: unknown; _stderr: unknown };
const consoleStreams = console as unknown as { _stdout: unknown; _stderr: unknown };

function temporaryDirectory(): string {
  const dir = mkdtempSync(join(tmpdir(), 'launch-serve-'));
  temporaryDirectories.push(dir);
  return dir;
}

function commandWithFlags(flags: Record<string, unknown>): Functions {
  Functions.prototype['parse'] = jest.fn().mockResolvedValue({ flags });
  return new Functions([], {} as never);
}

beforeEach(() => {
  loggedMessages.length = 0;
  constructedWith.length = 0;
  servedPorts.length = 0;
  servedCalls.length = 0;
  serveResult = async () => undefined;
  originalParse = Functions.prototype['parse'];
  mockServeEdge.mockReset();
  mockServeEdge.mockResolvedValue({ stop: async () => undefined });
  mockEdgeModuleFactory.mockReset();
  mockEdgeModuleFactory.mockImplementation(() => ({ serveEdge: mockServeEdge }));
  delete process.env.PORT;
  delete process.env.HOST;
  stdout = [];
  stderr = [];
  originalStreams = { _stdout: consoleStreams._stdout, _stderr: consoleStreams._stderr };
  consoleStreams._stdout = { write: (chunk: string | Uint8Array) => stdout.push(String(chunk)) > 0 };
  consoleStreams._stderr = { write: (chunk: string | Uint8Array) => stderr.push(String(chunk)) > 0 };

  jest.spyOn(Functions.prototype, 'log').mockImplementation((message?: string) => {
    loggedMessages.push(message as string);
  });

  (Contentfly as unknown as jest.Mock).mockImplementation((projectBasePath: string) => {
    constructedWith.push(projectBasePath);
    return {
      serveCloudFunctions: async (...args: unknown[]) => {
        servedCalls.push(args);
        servedPorts.push(args[0] as number);
        return serveResult();
      },
    };
  });
});

afterEach(() => {
  consoleStreams._stdout = originalStreams._stdout;
  consoleStreams._stderr = originalStreams._stderr;
  for (const dir of temporaryDirectories.splice(0)) {
    restoreWritable(dir);
    rmSync(dir, { recursive: true, force: true });
  }

  Functions.prototype['parse'] = originalParse;
  if (originalPort === undefined) {
    delete process.env.PORT;
  } else {
    process.env.PORT = originalPort;
  }
  if (originalHost === undefined) {
    delete process.env.HOST;
  } else {
    process.env.HOST = originalHost;
  }
  jest.restoreAllMocks();
  jest.resetAllMocks();
});

describe('launch:functions:serve flag definitions', () => {
  it('describes the command and its examples', () => {
    expect(Functions.description).toBe('Serve cloud functions locally');
    expect(Functions.examples).toEqual([
      '$ csdx launch:functions:serve',
      '$ csdx launch:functions:serve --type cloud',
      '$ csdx launch:functions:serve --type edge',
      '$ csdx launch:functions:serve --port <port-number>',
      '$ csdx launch:functions:serve --data-dir <project-folder>',
      '$ csdx launch:functions:serve --data-dir <project-folder> --port <port-number>',
      '$ csdx launch:functions:serve --host 0.0.0.0',
      '$ csdx launch:functions:serve --host 0.0.0.0 --port <port-number>',
    ]);
  });

  it('declares a host flag with no short flag, no env and no default, beside the unchanged port, data-dir and type flags', () => {
    const host = Functions.flags.host;

    expect(host).toMatchObject({ description: HOST_DESCRIPTION });
    expect(host.default).toBeUndefined();
    expect(host.char).toBeUndefined();
    expect(host.env).toBeUndefined();
    expect(Functions.flags.port).toMatchObject({ default: '3000', env: 'PORT', description: 'Port number' });
    expect(Functions.flags['data-dir']).toMatchObject({ char: 'd', description: 'Path to the project folder' });
    expect(Functions.flags.type).toMatchObject({
      options: ['cloud', 'edge'],
      description: 'Type of functions to serve',
    });
  });

  it('leaves host undefined when --host is not given and parses --host 0.0.0.0 as given', async () => {
    const absent = await Parser.parse([], { flags: Functions.flags });
    const given = await Parser.parse(['--host', '0.0.0.0'], { flags: Functions.flags });

    expect(absent.flags.host).toBeUndefined();
    expect(given.flags.host).toBe('0.0.0.0');
  });

  it('does not read the HOST environment variable, so nothing in the environment can widen the bind', async () => {
    process.env.HOST = '0.0.0.0';

    const { flags } = await Parser.parse([], { flags: Functions.flags });

    expect(flags.host).toBeUndefined();
  });

  it('declares a type flag with the options cloud and edge, no default, no short flag and no env', () => {
    const type = Functions.flags.type;

    expect(type).toMatchObject({ options: ['cloud', 'edge'], description: 'Type of functions to serve' });
    expect(type.default).toBeUndefined();
    expect(type.char).toBeUndefined();
    expect(type.env).toBeUndefined();
    expect(Functions.flags.port).toMatchObject({ default: '3000', env: 'PORT', description: 'Port number' });
    expect(Functions.flags['data-dir']).toMatchObject({ char: 'd', description: 'Path to the project folder' });
  });

  it('leaves type undefined when --type is not given and parses --type edge and --type cloud as given', async () => {
    const absent = await Parser.parse([], { flags: Functions.flags });
    const edge = await Parser.parse(['--type', 'edge'], { flags: Functions.flags });
    const cloud = await Parser.parse(['--type', 'cloud'], { flags: Functions.flags });

    expect(absent.flags.type).toBeUndefined();
    expect(edge.flags.type).toBe('edge');
    expect(cloud.flags.type).toBe('cloud');
  });

  it('refuses --host together with --type edge, which always listens on 127.0.0.1', async () => {
    const failure = await Parser.parse(['--type', 'edge', '--host', '0.0.0.0'], { flags: Functions.flags }).catch(
      (error: Error & { oclif?: { exit?: number } }) => error,
    );

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('--type=edge');
    expect((failure as Error).message).toContain('--host');
    expect((failure as Error & { oclif?: { exit?: number } }).oclif?.exit).toBe(2);
  });

  it.each([
    [['--type', 'cloud', '--host', '0.0.0.0'], 'cloud', '0.0.0.0'],
    [['--host', '0.0.0.0'], undefined, '0.0.0.0'],
    [['--type', 'edge'], 'edge', undefined],
  ])('accepts %j', async (argv, type, host) => {
    const { flags } = await Parser.parse(argv, { flags: Functions.flags });

    expect([flags.type, flags.host]).toEqual([type, host]);
  });

  it.each(['Edge', 'both'])('rejects --type %s naming the two options', async (value) => {
    const failure = await Parser.parse(['--type', value], { flags: Functions.flags }).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain(`Expected --type=${value} to be one of: cloud, edge`);
  });
});

describe('launch:functions:serve init', () => {
  it('stores the supplied data directory and port without creating a logs folder there', async () => {
    const dataDir = temporaryDirectory();
    const command = commandWithFlags({ 'data-dir': dataDir, port: '4000' });

    await command.init();

    expect(Functions.prototype['parse']).toHaveBeenCalledWith(Functions);
    expect(command['sharedConfig']).toEqual({ projectBasePath: dataDir, port: 4000 });
    expect(existsSync(join(dataDir, 'logs'))).toBe(false);
    expect(stdout).toEqual([]);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['an empty string', ''],
  ])('falls back to the working directory when data-dir is %s', async (_label, dataDir) => {
    const workingDirectory = temporaryDirectory();
    jest.spyOn(process, 'cwd').mockReturnValue(workingDirectory);
    const command = commandWithFlags({ 'data-dir': dataDir, port: '3000' });

    await command.init();

    expect(command['sharedConfig']).toEqual({ projectBasePath: workingDirectory, port: 3000 });
  });

  it.each(['0', '1', '3000', '65535'])('accepts the boundary port %s', async (port) => {
    const dataDir = temporaryDirectory();
    const command = commandWithFlags({ 'data-dir': dataDir, port });

    await command.init();

    expect(command['sharedConfig']).toEqual({ projectBasePath: dataDir, port: Number(port) });
    expect(existsSync(join(dataDir, 'logs'))).toBe(false);
    expect(stdout).toEqual([]);
  });

  it.each(['-1', '65536', '3000.5', 'abc', 'NaN', '1e400', '', '   ', '0x10', '1e3', '+3000', ' 3000', '70000'])(
    'rejects the invalid port %p with the message exiting 1, without recording it through the logger or writing anything',
    async (port) => {
      const dataDir = temporaryDirectory();
      const record = jest.spyOn(Logger.prototype, 'log');
      const command = commandWithFlags({ 'data-dir': dataDir, port });

      const failure = await command.init().catch((error: Error & { oclif?: { exit?: number } }) => error);

      expect(failure).toBeInstanceOf(Errors.CLIError);
      expect(failure).toMatchObject({ message: INVALID_PORT_MESSAGE, oclif: { exit: EXIT_RUNTIME } });
      expect(command['sharedConfig']).toBeUndefined();
      expect(record).not.toHaveBeenCalled();
      expect(stdout).toEqual([]);
      expect(stderr).toEqual([]);
      expect(readdirSync(dataDir)).toEqual([]);
    },
  );

  it.each(
    labelled([
      '0.0.0.0',
      '127.0.0.1',
      '::',
      '::1',
      'localhost',
      'my-host',
      'host.docker.internal',
      'my-laptop.local',
      `${'a'.repeat(63)}.example`,
      `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`,
    ]),
  )('keeps the host %s exactly as given in the shared config', async (_label, host) => {
    const dataDir = temporaryDirectory();
    const command = commandWithFlags({ 'data-dir': dataDir, port: '4000', host });

    await command.init();
    await command.run();

    expect(command['sharedConfig']).toStrictEqual({ projectBasePath: dataDir, port: 4000, host });
    expect(servedCalls).toEqual([[4000, host]]);
    expect(stdout).toEqual([]);
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it('leaves the host out of the shared config and serves with no host when --host is not given', async () => {
    const dataDir = temporaryDirectory();
    const command = commandWithFlags({ 'data-dir': dataDir, port: '4000' });

    await command.init();
    await command.run();

    expect(command['sharedConfig']).toStrictEqual({ projectBasePath: dataDir, port: 4000 });
    expect(servedCalls).toEqual([[4000, undefined]]);
  });

  it('serves with no host even when the HOST environment variable is set', async () => {
    const dataDir = temporaryDirectory();
    process.env.HOST = '0.0.0.0';
    const { flags } = await Parser.parse(['--data-dir', dataDir], { flags: Functions.flags });
    const command = commandWithFlags({ ...flags, port: '3000' });

    await command.init();
    await command.run();

    expect(servedCalls).toEqual([[3000, undefined]]);
  });

  it.each(
    labelled([
      '',
      '   ',
      ' 0.0.0.0',
      '0.0.0.0 ',
      'http://0.0.0.0',
      'https://localhost',
      '127.0.0.1:3000',
      'localhost:3000',
      '[::1]',
      '[::1]:3000',
      '0.0.0.0/',
      'local host',
      'host;rm',
      'exa$mple.com',
      '-bad.example',
      'bad-.example',
      `${'a'.repeat(64)}.example`,
      `${'a.'.repeat(127)}ab`,
      `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(62)}`,
      'example.com.',
      'my_host',
      '0',
      '127.1',
      '1.2.3',
      '2130706433',
      '0x7f.1',
      '0x0',
      '0X0',
      '0x7f000001',
      'example.0x1f',
      'example.123',
      '999.1.1.1',
      '256.0.0.1',
    ]),
  )('rejects the invalid host %p naming it and exiting 1, before anything is written or served', async (_label, host) => {
    const dataDir = temporaryDirectory();
    const record = jest.spyOn(Logger.prototype, 'log');
    const command = commandWithFlags({ 'data-dir': dataDir, port: '4000', host });

    const failure = await command.init().catch((error: Error & { oclif?: { exit?: number } }) => error);

    expect(failure).toBeInstanceOf(Errors.CLIError);
    expect(failure).toMatchObject({ message: invalidHostMessage(host), oclif: { exit: EXIT_RUNTIME } });
    expect(command['sharedConfig']).toBeUndefined();
    expect(record).not.toHaveBeenCalled();
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
    expect(readdirSync(dataDir)).toEqual([]);
    expect(constructedWith).toEqual([]);
    expect(servedCalls).toEqual([]);
  });

  it.each([[null], [false], [0]])('rejects the non-string host %p as supplied but invalid', async (host) => {
    const dataDir = temporaryDirectory();
    const command = commandWithFlags({ 'data-dir': dataDir, port: '4000', host });

    const failure = await command.init().catch((error: Error & { oclif?: { exit?: number } }) => error);

    expect(failure).toBeInstanceOf(Errors.CLIError);
    expect(failure).toMatchObject({ message: invalidHostMessage(String(host)), oclif: { exit: EXIT_RUNTIME } });
    expect(command['sharedConfig']).toBeUndefined();
  });

  it('fails with the invalid base path error, exiting 1, before validating the port when the data directory does not exist', async () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const missing = join(temporaryDirectory(), 'no-such-dir');
    const command = commandWithFlags({ 'data-dir': missing, port: '99999' });

    const failure = await command.init().catch((error: Error & { oclif?: { exit?: number } }) => error);

    expect(failure).toBeInstanceOf(Errors.CLIError);
    expect(failure).toMatchObject({
      message: `--data-dir "${missing}" does not exist.`,
      oclif: { exit: EXIT_RUNTIME },
    });
    expect(exit).not.toHaveBeenCalled();
    expect(stdout).toEqual([]);
    expect(existsSync(missing)).toBe(false);
    expect(command['sharedConfig']).toBeUndefined();
  });

  it('fails naming the path, exiting 1, when the data directory is a file', async () => {
    const file = join(temporaryDirectory(), 'not-a-dir.txt');
    writeFileSync(file, 'x');
    const command = commandWithFlags({ 'data-dir': file, port: '3000' });

    const failure = await command.init().catch((error: Error & { oclif?: { exit?: number } }) => error);

    expect(failure).toBeInstanceOf(Errors.CLIError);
    expect(failure).toMatchObject({ message: `--data-dir ${file} is not a directory`, oclif: { exit: EXIT_RUNTIME } });
    expect(stdout).toEqual([]);
    expect(command['sharedConfig']).toBeUndefined();
  });

  it('routes the command log through the project logger', async () => {
    const dataDir = temporaryDirectory();
    const print = jest.spyOn(cliux, 'print').mockImplementation(() => undefined);
    const command = commandWithFlags({ 'data-dir': dataDir, port: '3000' });
    await command.init();

    command.log('plain');

    expect(print.mock.calls).toEqual([['plain', {}]]);
    expect(loggedMessages).toEqual([]);
  });

  it('propagates a rejection raised while parsing', async () => {
    Functions.prototype['parse'] = jest.fn().mockRejectedValue(new Error('parse failed'));
    const command = new Functions([], {} as never);

    await expect(command.init()).rejects.toThrow('parse failed');
    expect(loggedMessages).toEqual([]);
    expect(stdout).toEqual([]);
  });

  itReadOnly('serves the project folder on the given port without writing anything or printing', async () => {
    const dataDir = temporaryDirectory();
    mkdirSync(join(dataDir, 'functions'));
    makeReadOnly(dataDir);
    const command = commandWithFlags({ type: 'cloud', 'data-dir': dataDir, port: '4000' });

    await expect(command.init()).resolves.toBeUndefined();
    await command.run();

    expect(command['sharedConfig']).toEqual({ projectBasePath: dataDir, port: 4000, type: 'cloud' });
    expect(constructedWith).toEqual([dataDir]);
    expect(servedPorts).toEqual([4000]);
    expect(stdout).toEqual([]);
    expect(readdirSync(dataDir)).toEqual(['functions']);
  });

  itReadOnly('rejects an invalid port with the usual error and without creating a logs folder', async () => {
    const dataDir = temporaryDirectory();
    makeReadOnly(dataDir);
    const command = commandWithFlags({ type: 'cloud', 'data-dir': dataDir, port: '70000' });

    const failure = await command.init().catch((error: Error & { oclif?: { exit?: number } }) => error);

    expect(failure).toBeInstanceOf(Errors.CLIError);
    expect(failure).toMatchObject({ message: INVALID_PORT_MESSAGE, oclif: { exit: EXIT_RUNTIME } });
    expect(command['sharedConfig']).toBeUndefined();
    expect(servedPorts).toEqual([]);
    expect(readdirSync(dataDir)).toEqual([]);
  });
});

describe('launch:functions:serve run', () => {
  it('serves the stored base path on the stored port', async () => {
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/path/to/data/dir', port: 4000 };

    await command.run();

    expect(constructedWith).toEqual(['/path/to/data/dir']);
    expect(servedPorts).toEqual([4000]);
  });

  it('serves port zero rather than treating it as absent', async () => {
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/data', port: 0 };

    await command.run();

    expect(servedPorts).toEqual([0]);
  });

  it('reports a port already in use as a usage error rather than a stack trace', async () => {
    serveResult = async () => {
      throw new PortInUseError(4000);
    };
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/data', port: 4000 };

    const failure = await command.run().catch((error: Error & { oclif?: { exit?: number } }) => error);

    expect(failure).toMatchObject({ oclif: { exit: EXIT_USAGE } });
    expect((failure as Error).message).toContain('Port 4000 is already in use');
    expect((failure as Error).message).toContain('--port');
  });

  it('propagates a rejection raised while serving', async () => {
    serveResult = async () => {
      throw new Error('no functions directory');
    };
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/data', port: 4000 };

    await expect(command.run()).rejects.toThrow('no functions directory');
    expect(constructedWith).toEqual(['/data']);
    expect(servedPorts).toEqual([4000]);
  });
});

describe('launch:functions:serve type', () => {
  it.each([['cloud'], [undefined]])(
    'serves cloud functions without loading the edge runtime when --type is %p',
    async (type) => {
      const dataDir = temporaryDirectory();
      const command = commandWithFlags({ 'data-dir': dataDir, port: '4000', type });
      await command.init();

      await command.run();

      expect(command['sharedConfig']).toEqual({ projectBasePath: dataDir, port: 4000, ...(type ? { type } : {}) });
      expect(constructedWith).toEqual([dataDir]);
      expect(servedPorts).toEqual([4000]);
      expect(mockEdgeModuleFactory).not.toHaveBeenCalled();
      expect(mockServeEdge).not.toHaveBeenCalled();
    },
  );

  it('serves the edge function on the port, without constructing the cloud functions server', async () => {
    const dataDir = temporaryDirectory();
    const command = commandWithFlags({ 'data-dir': dataDir, port: '4000', type: 'edge' });
    await command.init();

    await command.run();

    expect(mockServeEdge).toHaveBeenCalledTimes(1);
    expect(mockServeEdge).toHaveBeenCalledWith({ projectDirectory: dataDir, port: 4000 });
    expect(constructedWith).toEqual([]);
    expect(servedCalls).toEqual([]);
  });

  it('serves the edge function on port zero rather than treating it as absent', async () => {
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/data', port: 0, type: 'edge' };

    await command.run();

    expect(mockServeEdge).toHaveBeenCalledWith({ projectDirectory: '/data', port: 0 });
  });

  it.each([
    ['a bundle failure', new EdgeBundleError('functions/[proxy].edge.js imports "fs", a Node.js built-in module.')],
    ['an edge runtime that cannot run', new EdgeRuntimeUnavailableError('Running edge functions locally needs it.')],
    ['an invalid launch.json', new LaunchJsonError('Error while parsing launch.json data')],
  ])('fails with its message and exit 1 for %s', async (_label, error) => {
    mockServeEdge.mockRejectedValue(error);
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/data', port: 4000, type: 'edge' };

    const failure = await command.run().catch((raised: Error & { oclif?: { exit?: number } }) => raised);

    expect(failure).toBeInstanceOf(Errors.CLIError);
    expect(failure).toMatchObject({ message: error.message, oclif: { exit: EXIT_RUNTIME } });
  });

  it('reports a port already in use as a usage error with exit 2', async () => {
    mockServeEdge.mockRejectedValue(new PortInUseError(4000));
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/data', port: 4000, type: 'edge' };

    const failure = await command.run().catch((raised: Error & { oclif?: { exit?: number } }) => raised);

    expect(failure).toMatchObject({ oclif: { exit: EXIT_USAGE } });
    expect((failure as Error).message).toContain('Port 4000 is already in use');
  });

  it('propagates any other failure of the edge runtime unchanged', async () => {
    const failure = new Error('workerd failed');
    mockServeEdge.mockRejectedValue(failure);
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/data', port: 4000, type: 'edge' };

    await expect(command.run()).rejects.toBe(failure);
  });
});

describe('launch:functions:serve ending an edge run', () => {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  const baseline = Object.fromEntries(signals.map((signal) => [signal, process.listeners(signal)]));

  function edgeCommand(): Functions {
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/data', port: 4000, type: 'edge' };
    return command;
  }

  function waitForExit(): Promise<number | undefined> {
    return new Promise((resolve) => {
      jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        resolve(code);
      }) as never);
    });
  }

  function addedListeners(signal: (typeof signals)[number]): NodeJS.SignalsListener[] {
    return process.listeners(signal).filter((listener) => !baseline[signal].includes(listener));
  }

  afterEach(() => {
    signals.forEach((signal) => addedListeners(signal).forEach((listener) => process.off(signal, listener)));
  });

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const)('stops the edge runtime and then exits %s with %d, leaving no listener behind', async (signal, code) => {
    const stop = jest.fn().mockResolvedValue(undefined);
    mockServeEdge.mockResolvedValue({ stop });
    await edgeCommand().run();
    const exited = waitForExit();

    process.emit(signal);
    const exitCode = await exited;

    expect(exitCode).toBe(code);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(signals.flatMap((name) => addedListeners(name))).toEqual([]);
  });

  it('reports a failure to stop on stderr and still exits with the signal code', async () => {
    const reported = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockServeEdge.mockResolvedValue({ stop: jest.fn().mockRejectedValue(new Error('dispose failed')) });
    await edgeCommand().run();
    const exited = waitForExit();

    process.emit('SIGINT');
    const exitCode = await exited;

    expect(exitCode).toBe(130);
    expect(reported.mock.calls).toEqual([['dispose failed']]);
  });

  it('exits with the signal code when the signal arrives while the runtime is still starting', async () => {
    let started: (value: { stop: () => Promise<void> }) => void = () => undefined;
    const stop = jest.fn();
    mockServeEdge.mockReturnValue(new Promise((resolve) => (started = resolve)));
    const running = edgeCommand().run();
    await new Promise((resolve) => setImmediate(resolve));
    const exited = waitForExit();

    process.emit('SIGTERM');
    const exitCode = await exited;
    started({ stop });
    await running;

    expect(exitCode).toBe(143);
    expect(stop).not.toHaveBeenCalled();
    expect(signals.flatMap((name) => addedListeners(name))).toEqual([]);
  });

  it('leaves no signal listener behind when the runtime fails to start', async () => {
    mockServeEdge.mockRejectedValue(new Error('workerd failed'));

    await expect(edgeCommand().run()).rejects.toThrow('workerd failed');

    expect(signals.flatMap((name) => addedListeners(name))).toEqual([]);
  });

  it('adds no signal listener when serving cloud functions', async () => {
    const command = new Functions([], {} as never);
    command['sharedConfig'] = { projectBasePath: '/data', port: 4000 };

    await command.run();

    expect(signals.flatMap((name) => addedListeners(name))).toEqual([]);
  });
});

describe('launch:functions:serve port precedence', () => {
  it('lets an explicit --port beat the PORT environment variable', async () => {
    process.env.PORT = '4557';

    const { flags } = await Parser.parse(['--port', '4558'], { flags: Functions.flags });

    expect(flags.port).toBe('4558');
  });

  it('reads PORT when --port is not given', async () => {
    process.env.PORT = '4711';

    const { flags } = await Parser.parse([], { flags: Functions.flags });

    expect(flags.port).toBe('4711');
  });

  it.each([[undefined], ['']])('defaults to 3000 when --port is not given and PORT is %p', async (env) => {
    if (env !== undefined) {
      process.env.PORT = env;
    }

    const { flags } = await Parser.parse([], { flags: Functions.flags });

    expect(flags.port).toBe('3000');
  });

  it('serves on the parsed port, so an explicit --port wins over PORT end to end', async () => {
    const dataDir = temporaryDirectory();
    process.env.PORT = '4557';
    const { flags } = await Parser.parse(['--port', '4558', '--data-dir', dataDir], { flags: Functions.flags });
    const command = commandWithFlags(flags);

    await command.init();

    expect(command['sharedConfig']).toEqual({ projectBasePath: dataDir, port: 4558 });
  });

  it.each(['70000', 'abc', '   '])('rejects an invalid PORT %p when --port is not given', async (env) => {
    const dataDir = temporaryDirectory();
    process.env.PORT = env;
    const { flags } = await Parser.parse(['--data-dir', dataDir], { flags: Functions.flags });
    const command = commandWithFlags(flags);

    const failure = await command.init().catch((error: Error & { oclif?: { exit?: number } }) => error);

    expect(failure).toBeInstanceOf(Errors.CLIError);
    expect(failure).toMatchObject({ message: INVALID_PORT_MESSAGE, oclif: { exit: EXIT_RUNTIME } });
    expect(command['sharedConfig']).toBeUndefined();
    expect(stdout).toEqual([]);
  });

  it('ignores an invalid PORT when a valid --port is given', async () => {
    const dataDir = temporaryDirectory();
    process.env.PORT = '70000';
    const { flags } = await Parser.parse(['--port', '4000', '--data-dir', dataDir], { flags: Functions.flags });
    const command = commandWithFlags(flags);

    await command.init();

    expect(command['sharedConfig']).toEqual({ projectBasePath: dataDir, port: 4000 });
  });

  it('keeps an explicit --port over PORT when --host is given, and stores both', async () => {
    const dataDir = temporaryDirectory();
    process.env.PORT = '4557';
    const { flags } = await Parser.parse(['--port', '4558', '--host', '::1', '--data-dir', dataDir], {
      flags: Functions.flags,
    });
    const command = commandWithFlags(flags);

    await command.init();

    expect(command['sharedConfig']).toStrictEqual({ projectBasePath: dataDir, port: 4558, host: '::1' });
  });

  it('reads PORT when --port is not given and --host is', async () => {
    const dataDir = temporaryDirectory();
    process.env.PORT = '4711';
    const { flags } = await Parser.parse(['--host', '0.0.0.0', '--data-dir', dataDir], { flags: Functions.flags });
    const command = commandWithFlags(flags);

    await command.init();

    expect(command['sharedConfig']).toStrictEqual({ projectBasePath: dataDir, port: 4711, host: '0.0.0.0' });
  });

  it('still rejects an invalid PORT with the invalid port message when a valid --host is given', async () => {
    const dataDir = temporaryDirectory();
    process.env.PORT = '70000';
    const { flags } = await Parser.parse(['--host', '0.0.0.0', '--data-dir', dataDir], { flags: Functions.flags });
    const command = commandWithFlags(flags);

    const failure = await command.init().catch((error: Error & { oclif?: { exit?: number } }) => error);

    expect(failure).toBeInstanceOf(Errors.CLIError);
    expect(failure).toMatchObject({ message: INVALID_PORT_MESSAGE, oclif: { exit: EXIT_RUNTIME } });
    expect(command['sharedConfig']).toBeUndefined();
  });
});
