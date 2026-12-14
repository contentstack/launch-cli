import { cliux } from '@contentstack/cli-utilities';
import { Errors, Parser } from '@oclif/core';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { itWithoutRoot as itReadOnly, makeReadOnly, restoreWritable } from '../../../../test/support/read-only';
import { EXIT_RUNTIME, EXIT_USAGE } from '../../../core/constants';
import Contentfly from '../../../functions/index';
import { PortInUseError } from '../../../functions/function.errors';
import Functions from './serve';

jest.mock('../../../functions');

const INVALID_PORT_MESSAGE = 'Invalid port number. Use a port between 0 and 65535.';

const loggedMessages: string[] = [];
const constructedWith: string[] = [];
const servedPorts: number[] = [];
let serveResult: () => Promise<void>;
let originalParse: (typeof Functions.prototype)['parse'];
const originalPort = process.env.PORT;
const temporaryDirectories: string[] = [];
let stdout: string[];

function temporaryDirectory(): string {
  const dir = mkdtempSync(join(tmpdir(), 'launch-serve-'));
  temporaryDirectories.push(dir);
  return dir;
}

function readLog(dir: string, name: string): string {
  const path = join(dir, 'logs', name);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

async function eventually(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error('condition never became true');
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function commandWithFlags(flags: Record<string, unknown>): Functions {
  Functions.prototype['parse'] = jest.fn().mockResolvedValue({ flags });
  return new Functions([], {} as never);
}

beforeEach(() => {
  loggedMessages.length = 0;
  constructedWith.length = 0;
  servedPorts.length = 0;
  serveResult = async () => undefined;
  originalParse = Functions.prototype['parse'];
  delete process.env.PORT;
  stdout = [];
  jest.spyOn((console as unknown as { _stdout: NodeJS.WriteStream })._stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });

  jest.spyOn(Functions.prototype, 'log').mockImplementation((message?: string) => {
    loggedMessages.push(message as string);
  });

  (Contentfly as unknown as jest.Mock).mockImplementation((projectBasePath: string) => {
    constructedWith.push(projectBasePath);
    return {
      serveCloudFunctions: async (port: number) => {
        servedPorts.push(port);
        return serveResult();
      },
    };
  });
});

afterEach(async () => {
  for (const dir of temporaryDirectories.splice(0)) {
    restoreWritable(dir);
    if (existsSync(join(dir, 'logs'))) {
      await eventually(() => readLog(dir, 'error.log') !== '');
    }

    rmSync(dir, { recursive: true, force: true });
  }

  Functions.prototype['parse'] = originalParse;
  if (originalPort === undefined) {
    delete process.env.PORT;
  } else {
    process.env.PORT = originalPort;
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
      '$ csdx launch:functions:serve --port <port-number>',
      '$ csdx launch:functions:serve --data-dir <project-folder>',
      '$ csdx launch:functions:serve --data-dir <project-folder> --port <port-number>',
    ]);
  });

  it('declares a port flag defaulting to 3000 and read from PORT, with no short flag, and a data-dir flag', () => {
    expect(Functions.flags.port).toMatchObject({ default: '3000', env: 'PORT', description: 'Port number' });
    expect(Functions.flags.port.char).toBeUndefined();
    expect(Functions.flags['data-dir']).toMatchObject({ char: 'd', description: 'Path to the project folder' });
    expect(Functions.flags['data-dir'].default).toBeUndefined();
  });

  it('declares a type flag with the single option cloud, no default, no short flag and no env', () => {
    const type = Functions.flags.type;

    expect(type).toMatchObject({ options: ['cloud'], description: 'Type of functions to serve' });
    expect(type.default).toBeUndefined();
    expect(type.char).toBeUndefined();
    expect(type.env).toBeUndefined();
    expect(Functions.flags.port).toMatchObject({ default: '3000', env: 'PORT', description: 'Port number' });
    expect(Functions.flags['data-dir']).toMatchObject({ char: 'd', description: 'Path to the project folder' });
  });

  it('leaves type undefined when --type is not given and parses --type cloud as cloud', async () => {
    const absent = await Parser.parse([], { flags: Functions.flags });
    const given = await Parser.parse(['--type', 'cloud'], { flags: Functions.flags });

    expect(absent.flags.type).toBeUndefined();
    expect(given.flags.type).toBe('cloud');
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
    'rejects the invalid port %p, with it on disk in error.log before failing with it to stderr, exiting 1',
    async (port) => {
      const dataDir = temporaryDirectory();
      const command = commandWithFlags({ 'data-dir': dataDir, port });

      const failure = await command.init().catch((error: Error & { oclif?: { exit?: number } }) => error);

      expect(failure).toBeInstanceOf(Errors.CLIError);
      expect(failure).toMatchObject({ message: INVALID_PORT_MESSAGE, oclif: { exit: EXIT_RUNTIME } });
      expect(command['sharedConfig']).toBeUndefined();
      expect(stdout).toEqual([]);
      expect(readLog(dataDir, 'error.log')).toBe(`{"level":"error","message":"${INVALID_PORT_MESSAGE}"}\n`);
      expect(readLog(dataDir, 'info.log')).toBe('');
    },
  );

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

    expect(command['sharedConfig']).toEqual({ projectBasePath: dataDir, port: 4000 });
    expect(constructedWith).toEqual([dataDir]);
    expect(servedPorts).toEqual([4000]);
    expect(stdout).toEqual([]);
    expect(readdirSync(dataDir)).toEqual(['functions']);
  });

  itReadOnly('rejects an invalid port with the usual error, without hanging and without creating a logs folder', async () => {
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
});
