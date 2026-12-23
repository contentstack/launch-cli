import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';

import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';

const operatingSystemTemporaryFolder = os.tmpdir();

export const EDGE_FILE = join('functions', '[proxy].edge.js');
export const NO_ORIGIN_BODY = 'No origin. Run with --origin <url> or without --type to reach your app.';

export interface EdgeRun {
  stdout: string;
  stderr: string;
  error?: { oclif?: { exit?: number }; message: string };
}

export interface RunningEdge extends EdgeRun {
  url: string;
  stop(signal?: 'SIGINT' | 'SIGTERM'): Promise<number | undefined>;
}

export function createProject(files: Record<string, string>): string {
  const directory = mkdtempSync(join(operatingSystemTemporaryFolder, 'launch-edge-project-'));
  for (const [name, contents] of Object.entries(files)) {
    mkdirSync(join(directory, name, '..'), { recursive: true });
    writeFileSync(join(directory, name), contents);
  }

  return directory;
}

export function edgeFunction(source: string): Record<string, string> {
  return { [EDGE_FILE]: source };
}

export function runEdge(
  config: Interfaces.Config,
  projectDirectory: string,
  port: number,
  extra: string[] = [],
): Promise<EdgeRun> {
  return runCommand(
    ['launch:functions:serve', '--type', 'edge', '--port', String(port), '--data-dir', projectDirectory, ...extra],
    config,
  ) as Promise<EdgeRun>;
}

export function stopOnSignal(signal: 'SIGINT' | 'SIGTERM' = 'SIGINT'): Promise<number | undefined> {
  const exited = new Promise<number | undefined>((resolve) => {
    jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      resolve(code);
    }) as never);
  });
  process.emit(signal);

  return exited;
}

export async function startEdge(
  config: Interfaces.Config,
  projectDirectory: string,
  port: number,
  extra: string[] = [],
): Promise<RunningEdge> {
  const run = await runEdge(config, projectDirectory, port, extra);
  let stopped: Promise<number | undefined> | undefined;

  return {
    ...run,
    url: `http://127.0.0.1:${port}`,
    stop: (signal) => (stopped ??= stopOnSignal(signal)),
  };
}
