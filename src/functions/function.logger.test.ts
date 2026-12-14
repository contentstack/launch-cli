import { cliux } from '@contentstack/cli-utilities';
import { randomBytes } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import winston from 'winston';

import { itWithoutRoot as itReadOnly, makeReadOnly, restoreWritable } from '../../test/support/read-only';
import { Logger } from './function.logger';

const created: Logger[] = [];
let projectBasePath: string;
let stdout: string[];
let stderr: string[];
let originalStreams: { _stdout: unknown; _stderr: unknown };
const consoleStreams = console as unknown as { _stdout: unknown; _stderr: unknown };
const originalLambdaName = process.env.AWS_LAMBDA_FUNCTION_NAME;
const originalLambdaRoot = process.env.LAMBDA_TASK_ROOT;
const INVALID_PORT_MESSAGE = 'Invalid port number.';
const RED_ERROR_LINE = `\u001b[31merror: ${INVALID_PORT_MESSAGE}\u001b[39m\n`;
const INFO_LINES = ['\u001b[32minfo: first\u001b[39m\n', '\u001b[33mwarn: second\u001b[39m\n'];

function loggerAt(path: string): Logger {
  const logger = new Logger({ projectBasePath: path });
  created.push(logger);
  return logger;
}

function winstonLoggers(logger: Logger): { info: winston.Logger; error: winston.Logger } {
  return { info: logger['infoLogger'], error: logger['errorLogger'] };
}

function fileTransport(logger: winston.Logger): winston.transports.FileTransportInstance {
  return logger.transports.find((transport) => transport instanceof winston.transports.File) as winston.transports.FileTransportInstance;
}

function consoleTransport(logger: winston.Logger): winston.transports.ConsoleTransportInstance {
  return logger.transports.find((transport) => transport instanceof winston.transports.Console) as winston.transports.ConsoleTransportInstance;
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

function failLogsFolderCreation(code: string): jest.SpyInstance {
  const logs = join(projectBasePath, 'logs');
  const original = fs.mkdirSync;
  return jest.spyOn(fs, 'mkdirSync').mockImplementation(((path: fs.PathLike, options?: fs.MakeDirectoryOptions) => {
    if (path === logs) {
      throw Object.assign(new Error(`${code}: simulated failure`), { code });
    }

    return original(path, options);
  }) as never);
}

function read(name: string): string {
  const path = join(projectBasePath, 'logs', name);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

beforeEach(() => {
  projectBasePath = mkdtempSync(join(tmpdir(), 'launch-serve-log-'));
  stdout = [];
  stderr = [];
  originalStreams = { _stdout: consoleStreams._stdout, _stderr: consoleStreams._stderr };
  consoleStreams._stdout = { write: (chunk: string | Uint8Array) => stdout.push(String(chunk)) > 0 };
  consoleStreams._stderr = { write: (chunk: string | Uint8Array) => stderr.push(String(chunk)) > 0 };
});

afterEach(async () => {
  for (const logger of created.splice(0)) {
    const { info, error } = winstonLoggers(logger);
    info.close();
    error.close();
  }

  await new Promise((resolve) => setTimeout(resolve, 20));
  consoleStreams._stdout = originalStreams._stdout;
  consoleStreams._stderr = originalStreams._stderr;
  restoreWritable(projectBasePath);
  rmSync(projectBasePath, { recursive: true, force: true });
  for (const [name, original] of [
    ['AWS_LAMBDA_FUNCTION_NAME', originalLambdaName],
    ['LAMBDA_TASK_ROOT', originalLambdaRoot],
  ] as const) {
    if (original === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = original;
    }
  }
});

describe('function logger', () => {
  it('creates no logs folder until a message is written to a log file', () => {
    jest.spyOn(cliux, 'print').mockImplementation(() => undefined);
    const logger = loggerAt(projectBasePath);

    logger.log('printed, not logged');

    expect(existsSync(join(projectBasePath, 'logs'))).toBe(false);
  });

  it('writes an error to logs/error.log as a json line without printing it, leaving that to the command', async () => {
    const logger = loggerAt(projectBasePath);

    logger.log('Invalid port number.', 'error');

    await eventually(() => read('error.log') !== '');
    expect(read('error.log')).toBe('{"level":"error","message":"Invalid port number."}\n');
    expect(read('info.log')).toBe('');
    expect(stdout).toEqual([]);
  });

  it('has the error on disk by the time flush resolves, so a process exiting straight after keeps it', async () => {
    const logger = new Logger({ projectBasePath });

    logger.log('Invalid port number.', 'error');
    await logger.flush();

    expect(read('error.log')).toBe('{"level":"error","message":"Invalid port number."}\n');
  });

  it('writes info and warn to logs/info.log, never to error.log, and drops debug everywhere', async () => {
    const logger = loggerAt(projectBasePath);

    logger.log('first', 'info');
    logger.log('second', 'warn');
    logger.log('third', 'debug');

    await eventually(() => read('info.log').split('\n').length === 3);
    expect(read('info.log')).toBe('{"level":"info","message":"first"}\n{"level":"warn","message":"second"}\n');
    expect(read('error.log')).toBe('');
    expect(stdout).toEqual(['\u001b[32minfo: first\u001b[39m\n', '\u001b[33mwarn: second\u001b[39m\n']);
  });

  it('configures each file transport with the v1 path, level and rotation settings', () => {
    const { info, error } = winstonLoggers(loggerAt(projectBasePath));

    expect(fileTransport(info)).toMatchObject({
      dirname: join(projectBasePath, 'logs'),
      filename: 'info.log',
      level: 'info',
      maxFiles: 20,
      tailable: true,
      maxsize: 1000000,
    });
    expect(fileTransport(error)).toMatchObject({
      dirname: join(projectBasePath, 'logs'),
      filename: 'error.log',
      level: 'error',
      maxFiles: 20,
      tailable: true,
      maxsize: 1000000,
    });
  });

  it('gives the info logger the warn, info and debug levels and the error logger the error level alone', () => {
    const { info, error } = winstonLoggers(loggerAt(projectBasePath));

    expect(info.levels).toEqual({ warn: 1, info: 2, debug: 3 });
    expect(error.levels).toEqual({ error: 0 });
    expect(consoleTransport(info).level).toBeUndefined();
    expect(consoleTransport(error)).toBeUndefined();
  });

  it('normalises a base path containing parent segments', () => {
    const { info } = winstonLoggers(loggerAt(join(projectBasePath, 'nested', '..')));

    expect(fileTransport(info).dirname).toBe(join(projectBasePath, 'logs'));
  });

  it('prints the invalid base path error and exits 1 when the base path does not exist', () => {
    const exit = jest.spyOn(process, 'exit').mockImplementation(((code: number) => {
      throw new Error(`exit ${code}`);
    }) as never);
    const missing = join(projectBasePath, 'no-such-dir');

    expect(() => new Logger({ projectBasePath: missing })).toThrow('exit 1');

    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(stdout).toEqual([`\u001b[31merror: --data-dir "${missing}" does not exist.\u001b[39m\n`]);
    expect(existsSync(missing)).toBe(false);
  });

  it('prints any other log type through cliux with its print options', () => {
    const print = jest.spyOn(cliux, 'print').mockImplementation(() => undefined);
    const logger = loggerAt(projectBasePath);

    logger.log('plain');
    logger.log('coloured', { color: 'green' });

    expect(print.mock.calls).toEqual([
      ['plain', {}],
      ['coloured', { color: 'green' }],
    ]);
    expect(stdout).toEqual([]);
  });

  it('redacts the sixteen characters after an authtoken blt prefix in an object', () => {
    const logger = loggerAt(projectBasePath);
    const secret = randomBytes(8).toString('hex');

    expect(logger.returnString({ authtoken: `blt${secret}tail`, other: 1 })).toBe('{"authtoken":"blt....tail","other":1}');
  });

  it('redacts every authtoken inside the objects of an array and joins the items with two spaces', () => {
    const logger = loggerAt(projectBasePath);
    const first = randomBytes(8).toString('hex');
    const second = randomBytes(8).toString('hex');

    const text = logger.returnString(['  start', { authtoken: `blt${first}` }, [{ authtoken: `blt${second}` }], null, 'end  ']);

    expect(text).toBe('start  {"authtoken":"blt...."}  [{"authtoken":"blt...."}]    end');
  });

  it('strips ansi escapes from a string and trims it', () => {
    const logger = loggerAt(projectBasePath);

    expect(logger.returnString('  \u001b[31mred\u001b[39m and \u001b]8;;https://x.test\u0007link\u001b]8;;\u0007  ')).toBe('red and link');
  });

  it('strips ansi escapes from the joined text of an array', () => {
    const logger = loggerAt(projectBasePath);

    expect(logger.returnString(['\u001b[1mbold\u001b[22m', 'plain'])).toBe('bold  plain');
  });

  it('stringifies an empty array rather than joining it', () => {
    const logger = loggerAt(projectBasePath);

    expect(logger.returnString([])).toBe('[]');
  });

  it('renders primitives as lodash toString did', () => {
    const logger = loggerAt(projectBasePath);

    expect(logger.returnString(42)).toBe('42');
    expect(logger.returnString(-0)).toBe('-0');
    expect(logger.returnString(false)).toBe('false');
    expect(logger.returnString(null)).toBe('');
    expect(logger.returnString(undefined)).toBe('');
  });

  it('returns an object it cannot stringify unchanged', () => {
    const logger = loggerAt(projectBasePath);
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const fn = () => 'x';

    expect(logger.returnString(circular)).toBe(circular);
    expect(logger.returnString(fn)).toBe(fn);
    expect(logger.returnString(['a', circular])).toBe('a  [object Object]');
  });

  it('writes the cleaned text to the log file', async () => {
    const logger = loggerAt(projectBasePath);
    const secret = randomBytes(8).toString('hex');

    logger.log(['\u001b[31mfailed\u001b[39m', { authtoken: `blt${secret}` }], 'error');

    await eventually(() => read('error.log') !== '');
    expect(read('error.log')).toBe('{"level":"error","message":"failed  {\\"authtoken\\":\\"blt....\\"}"}\n');
  });

  itReadOnly('logs info and warn to the console only, writing nothing, when the project folder is read-only', () => {
    makeReadOnly(projectBasePath);
    const logger = loggerAt(projectBasePath);

    expect(() => {
      logger.log('first', 'info');
      logger.log('second', 'warn');
    }).not.toThrow();

    expect(stdout).toEqual(INFO_LINES);
    expect(stderr).toEqual([]);
    expect(readdirSync(projectBasePath)).toEqual([]);
  });

  itReadOnly('logs an error to the console on stderr, writing nothing, when the project folder is read-only', () => {
    makeReadOnly(projectBasePath);
    const logger = loggerAt(projectBasePath);

    expect(() => logger.log(INVALID_PORT_MESSAGE, 'error')).not.toThrow();

    expect(stderr).toEqual([RED_ERROR_LINE]);
    expect(stdout).toEqual([]);
    expect(existsSync(join(projectBasePath, 'logs'))).toBe(false);
  });

  itReadOnly('falls back to the console when logs already exists and is read-only, with no unhandled error', async () => {
    mkdirSync(join(projectBasePath, 'logs'));
    makeReadOnly(join(projectBasePath, 'logs'));
    makeReadOnly(projectBasePath);
    const logger = loggerAt(projectBasePath);

    expect(() => {
      logger.log('first', 'info');
      logger.log('second', 'warn');
      logger.log(INVALID_PORT_MESSAGE, 'error');
    }).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(stdout).toEqual(INFO_LINES);
    expect(stderr).toEqual([RED_ERROR_LINE]);
    expect(readdirSync(join(projectBasePath, 'logs'))).toEqual([]);
  });

  itReadOnly('resolves flush without creating anything when the project folder is read-only', async () => {
    makeReadOnly(projectBasePath);
    const logger = loggerAt(projectBasePath);

    logger.log(INVALID_PORT_MESSAGE, 'error');
    await logger.flush();

    expect(stderr).toEqual([RED_ERROR_LINE]);
    expect(readdirSync(projectBasePath)).toEqual([]);
  });

  itReadOnly('resolves flush when logs already exists and is read-only', async () => {
    mkdirSync(join(projectBasePath, 'logs'));
    makeReadOnly(join(projectBasePath, 'logs'));
    makeReadOnly(projectBasePath);
    const logger = loggerAt(projectBasePath);

    logger.log(INVALID_PORT_MESSAGE, 'error');
    await logger.flush();

    expect(stderr).toEqual([RED_ERROR_LINE]);
    expect(readdirSync(join(projectBasePath, 'logs'))).toEqual([]);
  });

  it.each(['EROFS', 'EACCES', 'EPERM'])('falls back to the console when creating the logs folder fails with %s', (code) => {
    const mkdir = failLogsFolderCreation(code);
    const logger = loggerAt(projectBasePath);

    expect(() => {
      logger.log('first', 'info');
      logger.log('second', 'warn');
      logger.log(INVALID_PORT_MESSAGE, 'error');
    }).not.toThrow();

    expect(mkdir.mock.calls.map(([path]) => path)).toContain(join(projectBasePath, 'logs'));
    expect(stdout).toEqual(INFO_LINES);
    expect(stderr).toEqual([RED_ERROR_LINE]);
    expect(existsSync(join(projectBasePath, 'logs'))).toBe(false);
  });

  it('rethrows a failure to create the logs folder that is not a permission or read-only error', () => {
    const mkdir = failLogsFolderCreation('ENOSPC');
    const logger = new Logger({ projectBasePath });

    expect(() => logger.log('first', 'info')).toThrow('ENOSPC: simulated failure');
    expect(() => logger.log(INVALID_PORT_MESSAGE, 'error')).toThrow('ENOSPC: simulated failure');

    expect(mkdir.mock.calls.map(([path]) => path)).toContain(join(projectBasePath, 'logs'));
    expect(stdout).toEqual([]);
    expect(stderr).toEqual([]);
  });

  it('does not look at the Lambda environment: with those variables set it still writes both log files', async () => {
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'fn';
    process.env.LAMBDA_TASK_ROOT = '/var/task';
    const logger = loggerAt(projectBasePath);

    logger.log('first', 'info');
    logger.log(INVALID_PORT_MESSAGE, 'error');

    await eventually(() => read('info.log') !== '' && read('error.log') !== '');
    expect(read('info.log')).toBe('{"level":"info","message":"first"}\n');
    expect(read('error.log')).toBe(`{"level":"error","message":"${INVALID_PORT_MESSAGE}"}\n`);
    expect(stderr).toEqual([]);
  });
});
