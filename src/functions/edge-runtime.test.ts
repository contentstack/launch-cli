import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, sep } from 'node:path';

import { serveEdge } from './edge-runtime';
import { edgeRouterSource } from './edge-router';
import { edgeLauncherSource } from './edge/edge-launcher';
import { EdgeBundleError, EdgeRuntimeUnavailableError, PortInUseError } from './function.errors';
import { loadMiniflare } from './load-miniflare';
import { assertLoopbackPortFree } from './loopback-port';

jest.mock('./load-miniflare', () => ({ loadMiniflare: jest.fn() }));
jest.mock('./loopback-port', () => ({ assertLoopbackPortFree: jest.fn() }));

const WINDOWS_ON_ARM_MESSAGE =
  'Running edge functions locally is not supported on Windows on Arm: workerd has no build for it. ' +
  'Run with --type cloud, or use an x64 Node.';
const MINIFLARE_MISSING_MESSAGE =
  'Running edge functions locally needs the optional package miniflare@4.20260730.0, which is not installed. ' +
  'Reinstall the plugin without --omit=optional, or install miniflare@4.20260730.0 next to it.';

interface WorkerOptions {
  name: string;
  compatibilityDate: string;
  compatibilityFlags?: string[];
  modulesRoot: string;
  modules: { type: string; path: string; contents?: string }[];
  serviceBindings?: Record<string, string>;
  bindings?: Record<string, string>;
  outboundService?: (request: Request) => Promise<Response>;
}

interface RecordedOptions {
  host: string;
  port: number;
  cf: boolean;
  workers: WorkerOptions[];
}

const ownSignalExit = jest.fn();

class FakeMiniflare {
  static instances: FakeMiniflare[] = [];
  static ready: () => Promise<URL> = async () => new URL('http://127.0.0.1:3000/');
  static dispose: () => Promise<void> = async () => undefined;
  readonly ready: Promise<URL>;
  readonly temporaryDirectory = os.tmpdir();
  readonly dispose = jest.fn(() => FakeMiniflare.dispose());

  constructor(readonly options: RecordedOptions) {
    process.on('SIGINT', ownSignalExit);
    process.on('SIGTERM', ownSignalExit);
    FakeMiniflare.instances.push(this);
    this.ready = FakeMiniflare.ready();
    this.ready.catch(() => undefined);
  }
}

const networkRequests: Request[] = [];
const networkResponse = new Response('from network');
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
const realArch = Object.getOwnPropertyDescriptor(process, 'arch') as PropertyDescriptor;
const stopListeners = {
  SIGINT: process.listenerCount('SIGINT'),
  SIGTERM: process.listenerCount('SIGTERM'),
  SIGHUP: process.listenerCount('SIGHUP'),
  exit: process.listenerCount('exit'),
};

let scratch: string;
let temporaryRoot: string;
let projectDirectory: string;
let stdout: string[];
let stderr: string[];

function pretend(platform: NodeJS.Platform, arch: string): void {
  Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });
  Object.defineProperty(process, 'arch', { ...realArch, value: arch });
}

function writeEdgeFunction(source: string): void {
  mkdirSync(join(projectDirectory, 'functions'), { recursive: true });
  writeFileSync(join(projectDirectory, 'functions', '[proxy].edge.js'), source);
}

function foldersUnderTemporaryRoot(): string[] {
  return readdirSync(temporaryRoot);
}

function recordedOptions(): RecordedOptions {
  return FakeMiniflare.instances[0].options;
}

function userWorker(): WorkerOptions {
  return recordedOptions().workers[1];
}

function waitForExit(): Promise<number | undefined> {
  return new Promise((resolve) => {
    jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      resolve(code);
    }) as never);
  });
}

function loaderFailure(message: string, code: string): Error {
  return Object.assign(new Error(message), { code });
}

beforeEach(() => {
  jest.clearAllMocks();
  scratch = realpathSync(mkdtempSync(join(os.tmpdir(), 'edge-runtime-test-')));
  temporaryRoot = join(scratch, 'tmp');
  projectDirectory = join(scratch, 'project');
  mkdirSync(temporaryRoot);
  mkdirSync(projectDirectory);
  jest.spyOn(os, 'tmpdir').mockReturnValue(temporaryRoot);
  stdout = [];
  stderr = [];
  jest.spyOn(console, 'log').mockImplementation((message: unknown) => {
    stdout.push(String(message));
  });
  jest.spyOn(console, 'error').mockImplementation((message: unknown) => {
    stderr.push(String(message));
  });
  FakeMiniflare.instances = [];
  FakeMiniflare.ready = async () => new URL('http://127.0.0.1:3000/');
  FakeMiniflare.dispose = async () => undefined;
  networkRequests.length = 0;
  (loadMiniflare as jest.Mock).mockResolvedValue({
    Miniflare: FakeMiniflare,
    fetch: async (request: Request) => {
      networkRequests.push(request);
      return networkResponse;
    },
  });
  (assertLoopbackPortFree as jest.Mock).mockResolvedValue(undefined);
});

afterEach(() => {
  process.off('SIGINT', ownSignalExit);
  process.off('SIGTERM', ownSignalExit);
  Object.defineProperty(process, 'platform', realPlatform);
  Object.defineProperty(process, 'arch', realArch);
  rmSync(scratch, { recursive: true, force: true });
});

describe('edge runtime', () => {
  it('starts Miniflare on the loopback address and port, then prints where it serves', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');

    const server = await serveEdge({ projectDirectory, port: 3000 });

    expect(FakeMiniflare.instances).toHaveLength(1);
    expect(recordedOptions()).toMatchObject({ host: '127.0.0.1', port: 3000 });
    expect(stdout).toEqual(['Serving on http://localhost:3000']);
    expect(assertLoopbackPortFree).toHaveBeenCalledWith(3000);
    await server.stop();
  });

  it('hands port 0 on as a value and prints the port Miniflare bound, never 0', async () => {
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');

    const server = await serveEdge({ projectDirectory, port: 0 });

    expect(recordedOptions().port).toBe(0);
    expect(stdout).toEqual(['Serving on http://localhost:54123']);
    await server.stop();
  });

  it('keeps the requested port when ready gives a url with no port, so port 80 prints and guards as 80', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1/');

    const server = await serveEdge({ projectDirectory, port: 80 });
    const outbound = userWorker().outboundService as (request: Request) => Promise<Response>;
    const own = await outbound(new Request('http://localhost/'));

    expect(stdout).toEqual(['Serving on http://localhost:80']);
    expect(own.status).toBe(502);
    expect(networkRequests).toEqual([]);
    await server.stop();
  });

  it('reads the port from ready when port 0 was asked for, and falls back to 80 when that url has none', async () => {
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1/');

    const server = await serveEdge({ projectDirectory, port: 0 });

    expect(stdout).toEqual(['Serving on http://localhost:80']);
    await server.stop();
  });

  it('runs a router worker first and the edge function as the user worker behind a service binding', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');

    const server = await serveEdge({ projectDirectory, port: 3000 });

    const [router, user] = recordedOptions().workers;
    expect(recordedOptions().workers).toHaveLength(2);
    expect(router.name).toBe('router');
    expect(router.serviceBindings).toEqual({ USER_WORKER: 'user' });
    expect(router.modules).toEqual([
      { type: 'ESModule', path: join(router.modulesRoot, 'edge-router.mjs'), contents: edgeRouterSource() },
    ]);
    expect(user.name).toBe('user');
    expect(user.compatibilityDate).toBe('2024-04-19');
    expect('compatibilityFlags' in user).toBe(false);
    expect(user.bindings).toEqual({ HTTPStreamingEnabled: 'true' });
    expect(user.modules.map(({ type, path }) => [type, path])).toEqual([
      ['ESModule', join(user.modulesRoot, 'edge-launcher.mjs')],
      ['ESModule', join(user.modulesRoot, 'edge-function.mjs')],
    ]);
    expect(user.modules[0].contents).toBe(edgeLauncherSource('./edge-function.mjs'));
    expect(readFileSync(user.modules[1].path, 'utf8')).toContain('new Response("hi")');
    await server.stop();
  });

  it('runs only the router when the project has no edge function, so every request reaches the missing origin', async () => {
    const server = await serveEdge({ projectDirectory, port: 3000 });

    const { workers } = recordedOptions();
    expect(workers).toHaveLength(1);
    expect(workers[0].name).toBe('router');
    expect(workers[0].serviceBindings).toBeUndefined();
    expect(stdout).toEqual(['Serving on http://localhost:3000']);
    await server.stop();
  });

  it('answers a request to its own address with 502 and sends every other outbound request to the network', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    const server = await serveEdge({ projectDirectory, port: 0 });
    const outbound = userWorker().outboundService as (request: Request) => Promise<Response>;
    const external = new Request('https://api.example.test/v1?q=1', { method: 'POST', body: 'x' });

    const own = await outbound(new Request('http://localhost:54123/page'));
    const other = await outbound(external);

    expect(own.status).toBe(502);
    expect(await own.text()).toBe('No origin. Run with --origin <url> or without --type to reach your app.');
    expect(other).toBe(networkResponse);
    expect(networkRequests).toEqual([external]);
    await server.stop();
  });

  it('keeps Miniflare out of the project: no persistence, no cf data and every path in the temporary folder', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');

    const server = await serveEdge({ projectDirectory, port: 3000 });

    const options = recordedOptions();
    const paths = options.workers.flatMap((worker) => [worker.modulesRoot, ...worker.modules.map(({ path }) => path)]);
    expect(options.cf).toBe(false);
    expect(Object.entries(options).filter(([name]) => /persist/i.test(name))).toEqual([]);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.every((path) => path.startsWith(`${temporaryRoot}${sep}`))).toBe(true);
    expect(paths.some((path) => path.startsWith(`${projectDirectory}${sep}`))).toBe(false);
    await server.stop();
  });

  it('keeps one temporary folder holding the bundle while it runs, and removes it with Miniflare on stop', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');

    const server = await serveEdge({ projectDirectory, port: 3000 });
    const running = foldersUnderTemporaryRoot();
    const held = readdirSync(join(temporaryRoot, running[0]));
    await server.stop();

    expect(running).toHaveLength(1);
    expect(held).toContain('edge-function.mjs');
    expect(foldersUnderTemporaryRoot()).toEqual([]);
    expect(FakeMiniflare.instances[0].dispose).toHaveBeenCalledTimes(1);
    expect(process.listenerCount('SIGINT')).toBe(stopListeners.SIGINT);
    expect(process.listenerCount('SIGTERM')).toBe(stopListeners.SIGTERM);
  });

  it('has Miniflare create its own temporary files inside the temporary folder, and only while it starts', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');

    const server = await serveEdge({ projectDirectory, port: 3000 });
    const [folder] = foldersUnderTemporaryRoot();

    expect(FakeMiniflare.instances[0].temporaryDirectory).toBe(join(temporaryRoot, folder));
    expect(os.tmpdir()).toBe(temporaryRoot);
    await server.stop();
  });

  it('puts the operating system temporary folder back when Miniflare cannot be created', async () => {
    FakeMiniflare.ready = () => {
      throw new Error('constructor failed');
    };

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toEqual(new Error('constructor failed'));
    expect(os.tmpdir()).toBe(temporaryRoot);
  });

  it('disposes once however many times it is stopped', async () => {
    const server = await serveEdge({ projectDirectory, port: 3000 });

    await Promise.all([server.stop(), server.stop()]);
    await server.stop();

    expect(FakeMiniflare.instances[0].dispose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const)('disposes, removes the temporary folder and then exits %s with %d', async (signal, code) => {
    await serveEdge({ projectDirectory, port: 3000 });
    const exited = waitForExit();

    process.emit(signal);
    const exitCode = await exited;

    expect(exitCode).toBe(code);
    expect(FakeMiniflare.instances[0].dispose).toHaveBeenCalledTimes(1);
    expect(foldersUnderTemporaryRoot()).toEqual([]);
    expect(process.listenerCount('SIGINT')).toBe(stopListeners.SIGINT);
    expect(process.listenerCount('SIGTERM')).toBe(stopListeners.SIGTERM);
    expect(process.listenerCount('SIGHUP')).toBe(stopListeners.SIGHUP);
    expect(process.listenerCount('exit')).toBe(stopListeners.exit);
  });

  it('removes the temporary folder synchronously when the process exits without stopping', async () => {
    const server = await serveEdge({ projectDirectory, port: 3000 });

    process.emit('exit', 0);
    const afterExit = foldersUnderTemporaryRoot();
    await server.stop();

    expect(afterExit).toEqual([]);
    expect(process.listenerCount('exit')).toBe(stopListeners.exit);
  });

  it('takes over the signal exit Miniflare installs, so its own hook cannot exit before the cleanup is done', async () => {
    await serveEdge({ projectDirectory, port: 3000 });
    const exited = waitForExit();

    process.emit('SIGINT');
    await exited;

    expect(ownSignalExit).not.toHaveBeenCalled();
    expect(FakeMiniflare.instances[0].dispose).toHaveBeenCalledTimes(1);
    expect(foldersUnderTemporaryRoot()).toEqual([]);
  });

  it('leaves the signal listeners that were there before it started alone', async () => {
    const existing = jest.fn();
    process.on('SIGTERM', existing);

    const server = await serveEdge({ projectDirectory, port: 3000 });
    await server.stop();

    expect(process.listeners('SIGTERM')).toContain(existing);
    expect(process.listeners('SIGTERM')).not.toContain(ownSignalExit);
    process.off('SIGTERM', existing);
  });

  it('reports a failure to dispose on a signal, still removes the folder and still exits with the signal code', async () => {
    await serveEdge({ projectDirectory, port: 3000 });
    FakeMiniflare.dispose = async () => {
      throw new Error('dispose failed');
    };
    const exited = waitForExit();

    process.emit('SIGINT');
    const exitCode = await exited;

    expect(exitCode).toBe(130);
    expect(stderr).toEqual(['dispose failed']);
    expect(foldersUnderTemporaryRoot()).toEqual([]);
  });

  it('fails with the error Miniflare reports, after disposing it once and removing the temporary folder', async () => {
    FakeMiniflare.ready = async () => {
      throw new Error('workerd failed');
    };

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toEqual(new Error('workerd failed'));
    expect(FakeMiniflare.instances[0].dispose).toHaveBeenCalledTimes(1);
    expect(foldersUnderTemporaryRoot()).toEqual([]);
    expect(process.listenerCount('SIGINT')).toBe(stopListeners.SIGINT);
    expect(process.listenerCount('SIGTERM')).toBe(stopListeners.SIGTERM);
    expect(stdout).toEqual([]);
  });

  it('still fails with the startup error when disposing the failed start fails too', async () => {
    FakeMiniflare.ready = async () => {
      throw new Error('workerd failed');
    };
    FakeMiniflare.dispose = async () => {
      throw new Error('dispose failed');
    };

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toEqual(new Error('workerd failed'));
    expect(foldersUnderTemporaryRoot()).toEqual([]);
  });

  it('removes the temporary folder and rejects with the dispose error when stopping fails', async () => {
    const server = await serveEdge({ projectDirectory, port: 3000 });
    FakeMiniflare.dispose = async () => {
      throw new Error('dispose failed');
    };

    const failure = await server.stop().catch((error: Error) => error);

    expect(failure).toEqual(new Error('dispose failed'));
    expect(foldersUnderTemporaryRoot()).toEqual([]);
  });

  it('fails with the bundle error before starting Miniflare and leaves no temporary folder', async () => {
    writeEdgeFunction('import fs from "fs";\nexport default function handler() { return new Response(typeof fs); }');

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(EdgeBundleError);
    expect((failure as Error).message).toContain('Could not bundle functions/[proxy].edge.js');
    expect((failure as Error).message).toContain('"fs"');
    expect(FakeMiniflare.instances).toEqual([]);
    expect(foldersUnderTemporaryRoot()).toEqual([]);
    expect(stdout).toEqual([]);
  });

  it('prints the skip message and keeps serving when the file has no default export function', async () => {
    writeEdgeFunction('export const notDefault = 1;');

    const server = await serveEdge({ projectDirectory, port: 3000 });

    expect(stdout).toEqual([
      '[proxy].edge.js does not contain a valid export function. Skipping deploying to edge.',
      'Serving on http://localhost:3000',
    ]);
    expect(recordedOptions().workers).toHaveLength(1);
    await server.stop();
  });

  it('fails with a port in use error before creating a temporary folder when the port is taken', async () => {
    (assertLoopbackPortFree as jest.Mock).mockRejectedValue(new PortInUseError(3000));

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect(FakeMiniflare.instances).toEqual([]);
    expect(foldersUnderTemporaryRoot()).toEqual([]);
  });

  it('reports a port taken after the check as a port in use error and cleans up', async () => {
    FakeMiniflare.ready = async () => {
      throw loaderFailure('Address already in use (127.0.0.1:3000).', 'ERR_ADDRESS_IN_USE');
    };

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect((failure as Error).message).toContain('Port 3000 is already in use');
    expect(foldersUnderTemporaryRoot()).toEqual([]);
    expect(FakeMiniflare.instances[0].dispose).toHaveBeenCalledTimes(1);
  });

  it('refuses on Windows on Arm before loading Miniflare, checking the port or creating a temporary folder', async () => {
    pretend('win32', 'arm64');

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(EdgeRuntimeUnavailableError);
    expect((failure as Error).message).toBe(WINDOWS_ON_ARM_MESSAGE);
    expect(loadMiniflare).not.toHaveBeenCalled();
    expect(assertLoopbackPortFree).not.toHaveBeenCalled();
    expect(foldersUnderTemporaryRoot()).toEqual([]);
  });

  it.each([
    ['win32', 'x64'],
    ['linux', 'arm64'],
  ] as const)('loads Miniflare on %s %s', async (platform, arch) => {
    pretend(platform, arch);

    const server = await serveEdge({ projectDirectory, port: 3000 });

    expect(loadMiniflare).toHaveBeenCalledTimes(1);
    expect(stdout).toEqual(['Serving on http://localhost:3000']);
    await server.stop();
  });

  it('explains how to install Miniflare when it is missing, without a temporary folder or the raw module error', async () => {
    (loadMiniflare as jest.Mock).mockRejectedValue(
      loaderFailure("Cannot find module 'miniflare'\nRequire stack:\n- /x/load-miniflare.js", 'MODULE_NOT_FOUND'),
    );

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(EdgeRuntimeUnavailableError);
    expect((failure as Error).message).toBe(MINIFLARE_MISSING_MESSAGE);
    expect(assertLoopbackPortFree).not.toHaveBeenCalled();
    expect(foldersUnderTemporaryRoot()).toEqual([]);
  });

  it.each([
    ['another module is missing', loaderFailure("Cannot find module 'workerd'", 'MODULE_NOT_FOUND')],
    ['loading fails for another reason', loaderFailure("Cannot find module 'miniflare'", 'ERR_REQUIRE_ESM')],
    ['loading fails with no code', new Error('boom')],
  ])('rethrows the loader error when %s', async (_label, error) => {
    (loadMiniflare as jest.Mock).mockRejectedValue(error);

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((raised: Error) => raised);

    expect(failure).toBe(error);
    expect(existsSync(join(temporaryRoot, '..', 'project', 'logs'))).toBe(false);
    expect(foldersUnderTemporaryRoot()).toEqual([]);
  });

  it('writes nothing in the project folder', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');
    const before = readdirSync(projectDirectory, { recursive: true });

    const server = await serveEdge({ projectDirectory, port: 3000 });
    await server.stop();

    expect(readdirSync(projectDirectory, { recursive: true })).toEqual(before);
  });
});
