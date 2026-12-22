import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import { loadCliConfig } from '../support/oclif';

const INVALID_PORT_MESSAGE = 'Invalid port number. Use a port between 0 and 65535.';
const originalPort = process.env.PORT;

let config: Interfaces.Config;
let projectDir: string;

describe('integration: launch:functions:serve port handling', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
  });

  beforeEach(() => {
    process.exitCode = 0;
    projectDir = mkdtempSync(join(tmpdir(), 'launch-serve-port-'));
    delete process.env.PORT;
  });

  afterEach(() => {
    rmSync(projectDir, { recursive: true, force: true });
    if (originalPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = originalPort;
    }

    process.exitCode = 0;
  });

  it('prints the invalid port once to stderr uncoloured, exits 1 and creates no logs folder', async () => {
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--port', '70000', '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${INVALID_PORT_MESSAGE}\n`);
    expect(existsSync(join(projectDir, 'logs'))).toBe(false);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it('rejects an invalid PORT through the same invalid port path when --port is not given', async () => {
    process.env.PORT = '70000';

    const { error, stdout, stderr } = await runCommand(['launch:functions:serve', '--data-dir', projectDir], config);

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${INVALID_PORT_MESSAGE}\n`);
    expect(existsSync(join(projectDir, 'logs'))).toBe(false);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it('rejects an empty --port through the same invalid port path', async () => {
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--port', '""', '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${INVALID_PORT_MESSAGE}\n`);
    expect(existsSync(join(projectDir, 'logs'))).toBe(false);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it.each(['Edge', 'Cloud', 'CLOUD', 'both'])('rejects --type %s as a usage error, serves nothing and creates no logs folder', async (value) => {
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--type', value, '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(
      `error: Expected --type=${value} to be one of: cloud, edge.\nRun the command with --help to see its flags.\n`,
    );
    expect(existsSync(join(projectDir, 'logs'))).toBe(false);
  });

  it('rejects --type given without a value as a usage error and serves nothing', async () => {
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--data-dir', projectDir, '--type'],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe('error: Flag --type expects one of these values: cloud, edge\n');
    expect(existsSync(join(projectDir, 'logs'))).toBe(false);
  });

  it.each(['cloud', 'edge'])('accepts --type %s and still prints the invalid port once to stderr, exits 1 and creates no logs folder', async (type) => {
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--type', type, '--port', '70000', '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${INVALID_PORT_MESSAGE}\n`);
    expect(existsSync(join(projectDir, 'logs'))).toBe(false);
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it('refuses --host with --type edge as a usage error, serving nothing', async () => {
    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--type', 'edge', '--host', '0.0.0.0', '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toContain('--type=edge');
    expect(stderr).toContain('--host');
    expect(readdirSync(projectDir)).toEqual([]);
  });

  it('rejects V1 -p as a nonexistent flag, so the port is only ever set with --port', async () => {
    const { error } = await runCommand(['launch:functions:serve', '-p', '4000', '--data-dir', projectDir], config);

    expect(error?.message).toContain('Nonexistent flag: -p');
    expect(error?.oclif?.exit).toBe(2);
  });
});
