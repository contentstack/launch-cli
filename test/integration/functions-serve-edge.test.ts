import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { join } from 'node:path';

import type { Interfaces } from '@oclif/core';

import { PortInUseError } from '../../src/functions/function.errors';
import { closeAll, connectionOutcome, freePort } from '../support/network';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';
import { createProject, edgeFunction, NO_ORIGIN_BODY, runEdge, startEdge } from '../support/edge-serve';
import type { RunningEdge } from '../support/edge-serve';

const ERROR_BODY = 'Internal server error CFL-0001';
const originalPort = process.env.PORT;

let config: Interfaces.Config;
let projectDirectory: string;
let temporaryRoot: string;
let running: RunningEdge | undefined;
let listeners: net.Server[];

async function serve(source: string, files: Record<string, string> = {}): Promise<{ edge: RunningEdge; port: number }> {
  projectDirectory = createProject({ ...edgeFunction(source), ...files });
  const port = await freePort();
  running = await startEdge(config, projectDirectory, port);

  return { edge: running, port };
}

describe('integration: launch:functions:serve --type edge', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
  }, 60000);

  beforeEach(() => {
    process.exitCode = 0;
    routeConsoleLogToStdout();
    delete process.env.PORT;
    temporaryRoot = mkdtempSync(join(os.tmpdir(), 'launch-edge-tmp-'));
    jest.spyOn(os, 'tmpdir').mockReturnValue(temporaryRoot);
    running = undefined;
    listeners = [];
  });

  afterEach(async () => {
    await running?.stop();
    await closeAll(listeners);
    jest.restoreAllMocks();
    rmSync(projectDirectory, { recursive: true, force: true });
    rmSync(temporaryRoot, { recursive: true, force: true });
    if (originalPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = originalPort;
    }

    process.exitCode = 0;
  });

  it('serves on the port, prints where, and runs the edge function for a request', async () => {
    const { edge, port } = await serve(`export default function handler(request) {
  const url = new URL(request.url);
  return new Response('hello from edge ' + request.method + ' ' + url.pathname, { headers: { 'x-test': '1' } });
}`);

    const response = await fetch(`${edge.url}/some/path`);

    expect(edge.error).toBeUndefined();
    expect(edge.stdout).toBe(`Serving on http://localhost:${port}\n`);
    expect(edge.stderr).toBe('');
    expect(response.status).toBe(200);
    expect(response.headers.get('x-test')).toBe('1');
    expect(await response.text()).toBe('hello from edge GET /some/path');
  });

  it('gives the function a standard Request and a context with env and waitUntil', async () => {
    const { edge } = await serve(`export default async function handler(request, context) {
  return Response.json({
    isRequest: request instanceof Request,
    body: await request.text(),
    streaming: context.env.HTTPStreamingEnabled,
    waitUntil: typeof context.waitUntil,
  }, { status: 201 });
}`);

    const response = await fetch(edge.url, { method: 'POST', body: 'ping' });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({
      isRequest: true,
      body: 'ping',
      streaming: 'true',
      waitUntil: 'function',
    });
  });

  it('runs the function in workerd without Node.js globals', async () => {
    const { edge } = await serve(`export default function handler() {
  return new Response(typeof process + '|' + typeof Buffer);
}`);

    const response = await fetch(edge.url);

    expect(await response.text()).toBe('undefined|undefined');
  });

  it.each(['fs', 'path', 'node:crypto'])(
    'fails with exit 1 naming the file and %s when the function imports it, serving nothing and leaving no temporary folder',
    async (specifier) => {
      projectDirectory = createProject(
        edgeFunction(`import * as node from '${specifier}';\nexport default function handler() { return new Response(typeof node); }`),
      );
      const port = await freePort();

      const { error, stdout, stderr } = await runEdge(config, projectDirectory, port);

      expect(error?.oclif?.exit).toBe(1);
      expect(stderr).toContain('Could not bundle functions/[proxy].edge.js');
      expect(stderr).toContain(`"${specifier}"`);
      expect(stdout).not.toContain('Serving on');
      expect(await connectionOutcome('127.0.0.1', port)).toBe('ECONNREFUSED');
      expect(readdirSync(temporaryRoot)).toEqual([]);
    },
  );

  it('prints the skip message, keeps running, and answers every request with the no origin 502', async () => {
    const { edge, port } = await serve('export const notDefault = 1;');

    const first = await fetch(`${edge.url}/`);
    const second = await fetch(`${edge.url}/anything?x=1`);

    expect(edge.stdout).toBe(
      '[proxy].edge.js does not contain a valid export function. Skipping deploying to edge.\n' +
        `Serving on http://localhost:${port}\n`,
    );
    expect([first.status, await first.text()]).toEqual([502, NO_ORIGIN_BODY]);
    expect([second.status, await second.text()]).toEqual([502, NO_ORIGIN_BODY]);
  });

  it('answers 500 CFL-0001 when the function throws or returns nothing, and keeps serving', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { edge } = await serve(`export default function handler(request) {
  const url = new URL(request.url);
  if (url.searchParams.has('fail')) throw new Error('boom');
  if (url.searchParams.has('empty')) return undefined;
  return new Response('fine');
}`);

    const failed = await fetch(`${edge.url}/?fail=1`);
    const empty = await fetch(`${edge.url}/?empty=1`);
    const fine = await fetch(`${edge.url}/`);

    expect([failed.status, await failed.text()]).toEqual([500, ERROR_BODY]);
    expect([empty.status, await empty.text()]).toEqual([500, ERROR_BODY]);
    expect([fine.status, await fine.text()]).toEqual([200, 'fine']);
  });

  it('shows the function the client address appended to x-forwarded-for and no request.cf', async () => {
    const { edge } = await serve(`export default function handler(request) {
  return Response.json({ xff: request.headers.get('x-forwarded-for'), cf: typeof request.cf });
}`);

    const spoofed = await fetch(edge.url, {
      headers: { 'x-forwarded-for': '203.0.113.7', 'CF-Connecting-IP': '198.51.100.1' },
    });
    const direct = await fetch(edge.url);

    expect(await spoofed.json()).toEqual({ xff: '203.0.113.7, 127.0.0.1', cf: 'undefined' });
    expect(await direct.json()).toEqual({ xff: '127.0.0.1', cf: 'undefined' });
  });

  it('does not loop fetch(request) back into the edge: the function gets the no origin 502', async () => {
    const { edge } = await serve(`let runs = 0;
export default async function handler(request) {
  runs += 1;
  const upstream = await fetch(request);
  return new Response(await upstream.text(), { status: upstream.status, headers: { 'x-edge-runs': String(runs) } });
}`);

    const response = await fetch(`${edge.url}/page`);

    expect(response.status).toBe(502);
    expect(await response.text()).toBe(NO_ORIGIN_BODY);
    expect(response.headers.get('x-edge-runs')).toBe('1');
  });

  it('does not loop an explicit fetch of the local url back into the edge either', async () => {
    const port = await freePort();
    projectDirectory = createProject(
      edgeFunction(`let runs = 0;
export default async function handler() {
  runs += 1;
  const upstream = await fetch('http://localhost:${port}/page');
  return new Response(await upstream.text(), { status: upstream.status, headers: { 'x-edge-runs': String(runs) } });
}`),
    );
    running = await startEdge(config, projectDirectory, port);

    const response = await fetch(`${running.url}/`);

    expect(response.status).toBe(502);
    expect(await response.text()).toBe(NO_ORIGIN_BODY);
    expect(response.headers.get('x-edge-runs')).toBe('1');
  });

  it('sends a fetch to an external url over the real network with its method, path, query and headers', async () => {
    const seen: { method?: string; url?: string; headers: IncomingHttpHeaders }[] = [];
    const upstream = createServer((request, response) => {
      seen.push({ method: request.method, url: request.url, headers: request.headers });
      response.end('from-upstream');
    });
    listeners.push(upstream as unknown as net.Server);
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as net.AddressInfo).port;
    const { edge } = await serve(`export default function handler() {
  return fetch('http://127.0.0.1:${upstreamPort}/probe?x=1', { headers: { 'x-probe': '1' } });
}`);

    const response = await fetch(edge.url);

    expect([response.status, await response.text()]).toEqual([200, 'from-upstream']);
    expect(seen).toHaveLength(1);
    expect(seen[0].method).toBe('GET');
    expect(seen[0].url).toBe('/probe?x=1');
    expect(seen[0].headers['x-probe']).toBe('1');
  });

  it('leaves redirects to the function: its redirect mode decides whether the 302 is followed', async () => {
    const hits: string[] = [];
    const upstream = createServer((request, response) => {
      hits.push(request.url as string);
      if (request.url === '/start') {
        response.writeHead(302, { location: '/final' });
        response.end();
        return;
      }

      response.end('final body');
    });
    listeners.push(upstream as unknown as net.Server);
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
    const upstreamPort = (upstream.address() as net.AddressInfo).port;
    const { edge } = await serve(`export default async function handler(request) {
  const manual = await fetch('http://127.0.0.1:${upstreamPort}/start', { redirect: 'manual' });
  const followed = await fetch('http://127.0.0.1:${upstreamPort}/start');
  return Response.json({ status: manual.status, location: manual.headers.get('location'), followed: await followed.text() });
}`);

    const response = await fetch(edge.url);

    expect(await response.json()).toEqual({ status: 302, location: '/final', followed: 'final body' });
    expect(hits).toEqual(['/start', '/start', '/final']);
  });

  it('writes nothing in the project or the repository and leaves the temporary folder empty after SIGINT', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { edge } = await serve(`export default function handler(request) {
  if (new URL(request.url).searchParams.has('fail')) throw new Error('boom');
  return new Response('fine');
}`);
    const before = readdirSync(projectDirectory, { recursive: true });

    await fetch(`${edge.url}/`);
    await fetch(`${edge.url}/?fail=1`);
    const heldWhileRunning = readdirSync(temporaryRoot).length;
    const exitCode = await edge.stop('SIGINT');

    expect(exitCode).toBe(130);
    expect(heldWhileRunning).toBeGreaterThan(0);
    expect(readdirSync(projectDirectory, { recursive: true })).toEqual(before);
    expect(readdirSync(join(process.cwd(), 'node_modules')).includes('.mf')).toBe(false);
    expect(readdirSync(temporaryRoot)).toEqual([]);
  });

  it('removes the temporary folder and exits 143 on SIGTERM', async () => {
    const { edge, port } = await serve('export default function handler() { return new Response("fine"); }');

    const exitCode = await edge.stop('SIGTERM');

    expect(exitCode).toBe(143);
    expect(readdirSync(temporaryRoot)).toEqual([]);
    expect(await connectionOutcome('127.0.0.1', port)).toBe('ECONNREFUSED');
  });

  it('exits 2 with the port in use message and no temporary folder when the port is taken', async () => {
    projectDirectory = createProject(edgeFunction('export default function handler() { return new Response("x"); }'));
    const port = await freePort();
    const blocker = net.createServer();
    listeners.push(blocker);
    await new Promise<void>((resolve) => blocker.listen(port, '127.0.0.1', resolve));

    const { error, stdout, stderr } = await runEdge(config, projectDirectory, port);

    expect(error?.oclif?.exit).toBe(2);
    expect(stdout).toBe('');
    expect(stderr).toBe(`error: ${new PortInUseError(port).message}\n`);
    expect(stderr).toContain(`Port ${port} is already in use.`);
    expect(stderr).toContain('--port');
    expect(readdirSync(temporaryRoot)).toEqual([]);
  });
});
