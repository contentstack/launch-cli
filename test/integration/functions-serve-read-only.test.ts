import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import { itWithoutRoot, makeReadOnly, restoreWritable } from '../support/read-only';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';

const INVALID_PORT_MESSAGE = 'Invalid port number. Use a port between 0 and 65535.';
const consoleStreams = console as unknown as { _stderr: unknown };
const originalStderr = consoleStreams._stderr;

let config: Interfaces.Config;
let projectDir: string;

function snapshotOf(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return `${path.slice(folder.length)} ${statSync(path).mtimeMs}`;
    })
    .sort();
}

describe('integration: launch:functions:serve in a read-only project folder', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
  });

  beforeEach(() => {
    process.exitCode = 0;
    routeConsoleLogToStdout();
    consoleStreams._stderr = process.stderr;
    projectDir = mkdtempSync(join(tmpdir(), 'launch-serve-read-only-'));
  });

  afterEach(() => {
    consoleStreams._stderr = originalStderr;
    restoreWritable(projectDir);
    rmSync(projectDir, { recursive: true, force: true });
    process.exitCode = 0;
  });

  itWithoutRoot('starts, reports there is nothing to serve and writes nothing', async () => {
    mkdirSync(join(projectDir, 'functions'));
    makeReadOnly(join(projectDir, 'functions'));
    makeReadOnly(projectDir);
    const before = snapshotOf(projectDir);

    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--type', 'cloud', '--port', '0', '--data-dir', projectDir],
      config,
    );

    expect(error).toBeUndefined();
    expect(stdout).toBe('No cloud functions found.\n');
    expect(stderr).toBe('');
    expect(snapshotOf(projectDir)).toEqual(before);
    expect(readdirSync(projectDir)).toEqual(['functions']);
  });

  itWithoutRoot('refuses an invalid port with the error on stderr, exit 1, and writes nothing', async () => {
    makeReadOnly(projectDir);

    const { error, stdout, stderr } = await runCommand(
      ['launch:functions:serve', '--type', 'cloud', '--port', '70000', '--data-dir', projectDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toBe('');
    expect(stripVTControlCharacters(stderr)).toBe(`error: ${INVALID_PORT_MESSAGE}\nerror: ${INVALID_PORT_MESSAGE}\n`);
    expect(readdirSync(projectDir)).toEqual([]);
  });
});
