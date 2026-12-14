import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import { loadCliConfig } from '../support/oclif';

const INVALID_PORT_MESSAGE = 'Invalid port number. Use a port between 0 and 65535.';
const INVALID_PORT_RECORD = `{"level":"error","message":"${INVALID_PORT_MESSAGE}"}\n`;
const originalPort = process.env.PORT;

let config: Interfaces.Config;
let projectDir: string;
let expectsLogsFolder: boolean;

async function errorLog(): Promise<string> {
  const path = join(projectDir, 'logs', 'error.log');
  const deadline = Date.now() + 4000;
  while ((!existsSync(path) || readFileSync(path, 'utf8') === '') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

describe('integration: launch:functions:serve port handling', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
  });

  beforeEach(() => {
    process.exitCode = 0;
    projectDir = mkdtempSync(join(tmpdir(), 'launch-serve-port-'));
    delete process.env.PORT;
    expectsLogsFolder = true;
  });

  afterEach(async () => {
    const logs = join(projectDir, 'logs');
    const deadline = Date.now() + (expectsLogsFolder ? 4000 : 0);
    while ((!existsSync(logs) || readdirSync(logs).length < 1) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    rmSync(projectDir, { recursive: true, force: true });
    if (originalPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = originalPort;
    }

    process.exitCode = 0;
  });

  it('logs the invalid port to error.log, prints it once to stderr uncoloured and exits 1', async () => {
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--port', '70000', '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${INVALID_PORT_MESSAGE}\n`);
    await expect(errorLog()).resolves.toBe(INVALID_PORT_RECORD);
  });

  it('rejects an invalid PORT through the same invalid port path when --port is not given', async () => {
    process.env.PORT = '70000';

    const { error, stdout, stderr } = await runCommand(['launch:functions:serve', '--data-dir', projectDir], config);

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${INVALID_PORT_MESSAGE}\n`);
    await expect(errorLog()).resolves.toBe(INVALID_PORT_RECORD);
  });

  it('rejects an empty --port through the same invalid port path', async () => {
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--port', '""', '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${INVALID_PORT_MESSAGE}\n`);
    await expect(errorLog()).resolves.toBe(INVALID_PORT_RECORD);
  });

  it.each(['edge', 'Cloud', 'CLOUD'])('rejects --type %s as a usage error, serves nothing and creates no logs folder', async (value) => {
    expectsLogsFolder = false;
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--type', value, '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      `error: Expected --type=${value} to be one of: cloud.\nRun the command with --help to see its flags.\n`,
    );
    expect(existsSync(join(projectDir, 'logs'))).toBe(false);
  });

  it('rejects --type given without a value as a usage error and serves nothing', async () => {
    expectsLogsFolder = false;
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--data-dir', projectDir, '--type'],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe('error: Flag --type expects one of these values: cloud\n');
    expect(existsSync(join(projectDir, 'logs'))).toBe(false);
  });

  it('accepts --type cloud and still logs the invalid port to error.log, prints it once to stderr and exits 1', async () => {
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--type', 'cloud', '--port', '70000', '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${INVALID_PORT_MESSAGE}\n`);
    await expect(errorLog()).resolves.toBe(INVALID_PORT_RECORD);
  });

  it('rejects V1 -p as a nonexistent flag, so the port is only ever set with --port', async () => {
    const { error } = await runCommand(['launch:functions:serve', '-p', '4000', '--data-dir', projectDir], config);

    expect(error?.message).toContain('Nonexistent flag: -p');
    expect(error?.oclif?.exit).toBe(2);
  });
});
