import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo, Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import { CloudFunctions } from '../../src/functions/cloud-functions';
import Contentfly from '../../src/functions';
import { InvalidHostError, PortInUseError } from '../../src/functions/function.errors';
import {
  closeAll,
  connectionOutcome,
  externalIPv4,
  freePort,
  hasIPv6Loopback,
  httpGet,
  itWithExternalIPv4,
  loopbackAddresses,
  spyOnListen,
} from '../support/network';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';

const originalPort = process.env.PORT;
const originalHost = process.env.HOST;

let config: Interfaces.Config;
let projectDir: string;
let listeners: Server[];

function invalidHostMessage(value: string): string {
  return `Invalid host "${value}". Use an IP address or a hostname.`;
}

function serveFixtureFunction(): void {
  jest
    .spyOn(CloudFunctions.prototype as never as Record<string, unknown>, 'parseCloudFunctionResources' as never)
    .mockResolvedValue([
      {
        cloudFunctionFilePath: join(projectDir, 'functions', 'hello.js'),
        apiResourceURI: '/hello',
        handler: (_request: unknown, response: { send: (body: string) => void }) => response.send('hi'),
      },
    ] as never);
}

const busyAddresses = hasIPv6Loopback ? ['127.0.0.1', '::'] : ['127.0.0.1'];

function occupy(port: number, host: string): Promise<Server> {
  return new Promise((resolve) => {
    const blocker = createServer();
    blocker.listen(port, host, () => resolve(blocker));
  });
}

describe('integration: launch:functions:serve host handling', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
  });

  beforeEach(() => {
    process.exitCode = 0;
    routeConsoleLogToStdout();
    projectDir = mkdtempSync(join(tmpdir(), 'launch-serve-host-'));
    delete process.env.PORT;
    delete process.env.HOST;
    listeners = [];
  });

  afterEach(async () => {
    await closeAll(listeners);
    rmSync(projectDir, { recursive: true, force: true });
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

    process.exitCode = 0;
  });

  it('serves on localhost by default and answers on 127.0.0.1 when no --host is given', async () => {
    mkdirSync(join(projectDir, 'functions'));
    serveFixtureFunction();
    const { created } = spyOnListen();
    listeners = created;

    const { error, stdout } = await runCommand(
      ['launch:functions:serve', '--port', '0', '--data-dir', projectDir],
      config,
    );
    const { port } = created[0].address() as AddressInfo;
    const response = await httpGet('127.0.0.1', port, '/hello');

    expect(error).toBeUndefined();
    expect(port).not.toBe(0);
    expect(stdout.endsWith(`Serving cloud functions at http://localhost:${port}\n`)).toBe(true);
    expect(response).toEqual({ status: 200, body: 'hi' });
  });

  itWithExternalIPv4('refuses the machine non-loopback IPv4 address when no --host is given', async () => {
    mkdirSync(join(projectDir, 'functions'));
    serveFixtureFunction();
    const { created } = spyOnListen();
    listeners = created;

    const { error } = await runCommand(['launch:functions:serve', '--port', '0', '--data-dir', projectDir], config);
    const { port } = created[0].address() as AddressInfo;

    expect(error).toBeUndefined();
    expect(await connectionOutcome(externalIPv4 as string, port)).toBe('ECONNREFUSED');
  });

  it('serves on localhost by default even when the HOST environment variable names another address', async () => {
    mkdirSync(join(projectDir, 'functions'));
    serveFixtureFunction();
    process.env.HOST = '0.0.0.0';
    const { created } = spyOnListen();
    listeners = created;

    const { error } = await runCommand(['launch:functions:serve', '--port', '0', '--data-dir', projectDir], config);

    expect(error).toBeUndefined();
    expect(
      created.filter((server) => server.listening).map((server) => (server.address() as AddressInfo).address),
    ).toEqual(loopbackAddresses);
  });

  it('listens on exactly the one address given with --host 0.0.0.0 and prints it', async () => {
    mkdirSync(join(projectDir, 'functions'));
    serveFixtureFunction();
    const { created } = spyOnListen();
    listeners = created;

    const { error, stdout } = await runCommand(
      ['launch:functions:serve', '--port', '0', '--host', '0.0.0.0', '--data-dir', projectDir],
      config,
    );
    const { port } = created[0].address() as AddressInfo;
    const response = await httpGet('127.0.0.1', port, '/hello');

    expect(error).toBeUndefined();
    expect(created.map((server) => server.address())).toEqual([{ address: '0.0.0.0', family: 'IPv4', port }]);
    expect(stdout.endsWith(`Serving cloud functions at http://0.0.0.0:${port}\n`)).toBe(true);
    expect(response).toEqual({ status: 200, body: 'hi' });
  });

  itWithExternalIPv4('answers on the machine non-loopback IPv4 address with --host 0.0.0.0', async () => {
    mkdirSync(join(projectDir, 'functions'));
    serveFixtureFunction();
    const { created } = spyOnListen();
    listeners = created;

    const { error } = await runCommand(
      ['launch:functions:serve', '--port', '0', '--host', '0.0.0.0', '--data-dir', projectDir],
      config,
    );
    const { port } = created[0].address() as AddressInfo;
    const response = await httpGet(externalIPv4 as string, port, '/hello');

    expect(error).toBeUndefined();
    expect(response).toEqual({ status: 200, body: 'hi' });
  });

  it.each([
    ['an empty value', '""', ''],
    ['a whitespace value', '"   "', '   '],
    ['a scheme', 'http://0.0.0.0', 'http://0.0.0.0'],
    ['a port', '127.0.0.1:3000', '127.0.0.1:3000'],
    ['brackets', '[::1]', '[::1]'],
  ])('rejects --host with %s once on stderr, exits 1 and starts nothing', async (_label, argument, value) => {
    const { created } = spyOnListen();
    listeners = created;

    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--host', argument, '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${invalidHostMessage(value)}\n`);
    expect(created).toEqual([]);
    expect(existsSync(join(projectDir, 'logs'))).toBe(false);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it.each(['', '0', '127.1'])(
    'rejects the invalid host %p given to the serving API directly and starts nothing',
    async (host) => {
      mkdirSync(join(projectDir, 'functions'));
      serveFixtureFunction();
      const { created } = spyOnListen();
      listeners = created;

      const failure = await new Contentfly(projectDir).serveCloudFunctions(0, host).catch((error: Error) => error);

      expect(failure).toBeInstanceOf(InvalidHostError);
      expect((failure as Error).message).toBe(invalidHostMessage(host));
      expect(created).toEqual([]);
    },
  );

  it.each([
    ['a single number', '0'],
    ['a shortened IPv4 address', '127.1'],
    ['a decimal IPv4 address', '2130706433'],
    ['a hexadecimal IPv4 address', '0x0'],
  ])('rejects --host with %s once on stderr, exits 1 and starts nothing', async (_label, value) => {
    const { created } = spyOnListen();
    listeners = created;

    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--host', value, '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${invalidHostMessage(value)}\n`);
    expect(created).toEqual([]);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it('rejects --host given without a value as a usage error and starts nothing', async () => {
    const { created } = spyOnListen();
    listeners = created;

    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--data-dir', projectDir, '--host'],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe('error: --host needs a value.\n');
    expect(created).toEqual([]);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it.each(busyAddresses)('reports a port busy on %s in one line, exits 2 and leaves no listener of its own', async (address) => {
    mkdirSync(join(projectDir, 'functions'));
    serveFixtureFunction();
    const port = await freePort();
    const blocker = await occupy(port, address);
    const { created } = spyOnListen();
    listeners = created;

    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--port', String(port), '--data-dir', projectDir],
      config,
    );
    await closeAll([blocker]);

    expect(error?.oclif?.exit).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${new PortInUseError(port).message}\n`);
    expect(stderr.split('\n')).toHaveLength(2);
    expect(stderr).toContain(`Port ${port} is already in use.`);
    expect(stderr).toContain('--port');
    expect(created.filter((server) => server.listening)).toEqual([]);
  });
});
