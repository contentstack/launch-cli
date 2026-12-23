import { rmSync } from 'node:fs';
import type { Server } from 'node:net';
import { join } from 'node:path';

import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';

import { CloudFunctions } from '../../src/functions/cloud-functions';
import { closeAll, freePort, spyOnListen } from '../support/network';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';
import { createProject, edgeFunction, startEdge } from '../support/edge-serve';

const originalPort = process.env.PORT;
const EDGE_SOURCE = 'export default function handler() { return new Response("edge", { headers: { "x-test": "1" } }); }';
const CLOUD_SOURCE = 'export default function hello(request, response) { response.send("hello cloud"); }';

let config: Interfaces.Config;
let projectDirectory: string;
let stopEdge: (() => Promise<number | undefined>) | undefined;
let created: Server[];

function loadedEdgeModules(): string[] {
  return Reflect.ownKeys(require.cache)
    .filter((file): file is string => typeof file === 'string')
    .filter((file) => /edge[\\/]edge-runtime|edge[\\/]load-miniflare|node_modules[\\/]miniflare[\\/]/.test(file));
}

async function serveWithoutEdgeFlag(extra: string[]): Promise<{ stdout: string; port: number }> {
  projectDirectory = createProject({
    ...edgeFunction(EDGE_SOURCE),
    [join('functions', 'hello.js')]: CLOUD_SOURCE,
  });
  const port = await freePort();
  created = spyOnListen().created;
  jest
    .spyOn(CloudFunctions.prototype as never as Record<string, unknown>, 'parseCloudFunctionResources' as never)
    .mockResolvedValue([
      {
        cloudFunctionFilePath: join(projectDirectory, 'functions', 'hello.js'),
        apiResourceURI: '/hello',
        handler: (_request: unknown, response: { send: (body: string) => void }) => response.send('hello cloud'),
      },
    ] as never);

  const { stdout, error } = await runCommand(
    ['launch:functions:serve', ...extra, '--port', String(port), '--data-dir', projectDirectory],
    config,
  );

  expect(error).toBeUndefined();

  return { stdout, port };
}

describe('integration: launch:functions:serve with and without --type', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
  }, 60000);

  beforeEach(() => {
    process.exitCode = 0;
    routeConsoleLogToStdout();
    delete process.env.PORT;
    stopEdge = undefined;
    created = [];
  });

  afterEach(async () => {
    await stopEdge?.();
    await closeAll(created);
    jest.restoreAllMocks();
    rmSync(projectDirectory, { recursive: true, force: true });
    if (originalPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = originalPort;
    }

    process.exitCode = 0;
  });

  it('serves only the cloud functions with --type cloud and never loads the edge runtime or Miniflare', async () => {
    const { stdout, port } = await serveWithoutEdgeFlag(['--type', 'cloud']);

    const response = await fetch(`http://127.0.0.1:${port}/hello`);

    expect(stdout).toContain('Serving cloud functions at http://localhost:');
    expect(stdout).not.toContain('Serving on http://localhost:');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('hello cloud');
    expect(response.headers.get('x-test')).toBeNull();
    expect(loadedEdgeModules()).toEqual([]);
  });

  it('serves only the cloud functions with no --type and never loads the edge runtime or Miniflare', async () => {
    const { stdout, port } = await serveWithoutEdgeFlag([]);

    const response = await fetch(`http://127.0.0.1:${port}/hello`);

    expect(stdout).toContain('Serving cloud functions at http://localhost:');
    expect(stdout).not.toContain('Serving on http://localhost:');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('hello cloud');
    expect(response.headers.get('x-test')).toBeNull();
    expect(loadedEdgeModules()).toEqual([]);
  });

  it('does load the edge runtime and Miniflare once --type edge is served, so the checks above can fail', async () => {
    projectDirectory = createProject(edgeFunction(EDGE_SOURCE));
    const port = await freePort();

    const edge = await startEdge(config, projectDirectory, port);
    stopEdge = () => edge.stop();
    const response = await fetch(`${edge.url}/`);

    expect(response.headers.get('x-test')).toBe('1');
    expect(loadedEdgeModules().length).toBeGreaterThan(0);
  });
});
