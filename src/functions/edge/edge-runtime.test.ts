import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import { join, sep } from 'node:path';

import { serveEdge } from './edge-runtime';
import { edgeRouterSource } from './edge-router';
import { edgeLauncherSource } from './edge-launcher';
import { EdgeBundleError, EdgeRuntimeUnavailableError, LaunchJsonError, PortInUseError } from '../function.errors';
import { loadMiniflare } from './load-miniflare';
import { assertLoopbackPortFree } from '../loopback-port';

jest.mock('./load-miniflare', () => ({ loadMiniflare: jest.fn() }));
jest.mock('../loopback-port', () => ({
  ...jest.requireActual('../loopback-port'),
  assertLoopbackPortFree: jest.fn(),
}));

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
  bindings?: Record<string, unknown>;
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
  static setOptions: (options: RecordedOptions) => Promise<void> = async () => undefined;
  readonly ready: Promise<URL>;
  readonly temporaryDirectory = os.tmpdir();
  readonly dispose = jest.fn(() => FakeMiniflare.dispose());
  readonly setOptions = jest.fn((options: RecordedOptions) => FakeMiniflare.setOptions(options));

  constructor(readonly options: RecordedOptions) {
    process.on('SIGINT', ownSignalExit);
    process.on('SIGTERM', ownSignalExit);
    process.on('SIGHUP', ownSignalExit);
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
let watchListener: (event: string, fileName: string | null) => void;
let watchFailure: (error: Error) => void;
const watcherClose = jest.fn();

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

function routerWorker(): WorkerOptions {
  return recordedOptions().workers[0];
}

function userWorker(): WorkerOptions {
  return recordedOptions().workers[1];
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
  FakeMiniflare.setOptions = async () => undefined;
  jest.spyOn(fs, 'watch').mockImplementation(((_directory: string, listener: typeof watchListener) => {
    watchListener = listener;
    return {
      close: watcherClose,
      on: (_event: string, handler: typeof watchFailure) => {
        watchFailure = handler;
      },
    };
  }) as never);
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
  jest.useRealTimers();
  process.exitCode = undefined;
  process.off('SIGINT', ownSignalExit);
  process.off('SIGTERM', ownSignalExit);
  process.off('SIGHUP', ownSignalExit);
  Object.defineProperty(process, 'platform', realPlatform);
  Object.defineProperty(process, 'arch', realArch);
  rmSync(scratch, { recursive: true, force: true });
});

describe('edge runtime', () => {
  it('refuses to start on an invalid launch.json, creating no Miniflare and leaving no temporary folder', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');
    writeFileSync(join(projectDirectory, 'launch.json'), '{ not json');

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toEqual(new LaunchJsonError('Error while parsing launch.json data'));
    expect(FakeMiniflare.instances).toEqual([]);
    expect(foldersUnderTemporaryRoot()).toEqual([]);
    expect(stdout).toEqual([]);
    expect(watcherClose).toHaveBeenCalledTimes(1);
  });

  it('watches launch.json in the project and, 200 ms after a save, gives Miniflare the new rules and prints the counts', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    const server = await serveEdge({ projectDirectory, port: 0 });
    jest.useFakeTimers();
    writeFileSync(
      join(projectDirectory, 'launch.json'),
      JSON.stringify({
        redirects: [{ source: '/a', destination: '/b' }],
        rewrites: [
          { source: '/c', destination: '/d' },
          { source: '/e', destination: '/f' },
        ],
      }),
    );

    watchListener('change', 'launch.json');
    await jest.advanceTimersByTimeAsync(199);
    const early = FakeMiniflare.instances[0].setOptions.mock.calls.length;
    await jest.advanceTimersByTimeAsync(1);

    const [options] = FakeMiniflare.instances[0].setOptions.mock.calls[0];
    expect(jest.mocked(fs.watch).mock.calls[0][0]).toBe(projectDirectory);
    expect(early).toBe(0);
    expect(options).toMatchObject({ host: '127.0.0.1', port: 54123, cf: false });
    expect(options.workers[0].bindings).toEqual({
      LAUNCH_RULES: {
        redirects: [{ source: '/a', destination: '/b', statusCode: 308 }],
        rewrites: [
          { source: '/c', destination: '/d' },
          { source: '/e', destination: '/f' },
        ],
      },
    });
    expect(options.workers[0].outboundService).toBe(routerWorker().outboundService);
    expect(options.workers[1].name).toBe('user');
    expect(stdout).toEqual(['Serving on http://localhost:54123', 'Reloaded launch.json (1 redirects, 2 rewrites)']);
    await server.stop();
  });

  it('reloads once for a burst of saves and ignores changes to other files', async () => {
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    const server = await serveEdge({ projectDirectory, port: 0 });
    jest.useFakeTimers();

    watchListener('change', 'launch.json');
    await jest.advanceTimersByTimeAsync(150);
    watchListener('rename', 'launch.json');
    watchListener('change', 'package.json');
    await jest.advanceTimersByTimeAsync(150);
    const midway = FakeMiniflare.instances[0].setOptions.mock.calls.length;
    await jest.advanceTimersByTimeAsync(50);

    expect(midway).toBe(0);
    expect(FakeMiniflare.instances[0].setOptions).toHaveBeenCalledTimes(1);
    expect(stdout).toEqual(['Serving on http://localhost:54123', 'Reloaded launch.json (0 redirects, 0 rewrites)']);
    await server.stop();
  });

  it('prints the error for an invalid edit and keeps the last valid rules for the next reload', async () => {
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    const server = await serveEdge({ projectDirectory, port: 0 });
    jest.useFakeTimers();
    writeFileSync(join(projectDirectory, 'launch.json'), '{ not json');

    watchListener('change', 'launch.json');
    await jest.advanceTimersByTimeAsync(200);
    writeFileSync(
      join(projectDirectory, 'launch.json'),
      JSON.stringify({ redirects: [{ source: '/a', destination: '/b' }] }),
    );
    watchListener('change', 'launch.json');
    await jest.advanceTimersByTimeAsync(200);

    const { setOptions } = FakeMiniflare.instances[0];
    expect(stderr).toEqual(['launch.json error: Error while parsing launch.json data']);
    expect(setOptions).toHaveBeenCalledTimes(1);
    expect(stdout).toEqual(['Serving on http://localhost:54123', 'Reloaded launch.json (1 redirects, 0 rewrites)']);
    await server.stop();
  });

  it('puts the last good rules back and keeps serving when Miniflare rejects the new options and has disposed the old runtime', async () => {
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    let disposed = false;
    FakeMiniflare.setOptions = async (options) => {
      const rules = options.workers[0].bindings?.LAUNCH_RULES as { redirects: unknown[] };
      if (rules.redirects.length > 0) {
        disposed = true;
        throw new Error('workerd refused the update');
      }
      disposed = false;
    };
    const server = await serveEdge({ projectDirectory, port: 0 });
    jest.useFakeTimers();
    writeFileSync(
      join(projectDirectory, 'launch.json'),
      JSON.stringify({ redirects: [{ source: '/a', destination: '/b' }] }),
    );

    watchListener('change', 'launch.json');
    await jest.advanceTimersByTimeAsync(200);

    const { setOptions } = FakeMiniflare.instances[0];
    const restored = setOptions.mock.calls[1][0].workers[0].bindings;
    expect(setOptions).toHaveBeenCalledTimes(2);
    expect(restored).toEqual({ LAUNCH_RULES: { redirects: [], rewrites: [] } });
    expect(disposed).toBe(false);
    expect(stderr).toEqual(['workerd refused the update']);
    expect(stdout).toEqual(['Serving on http://localhost:54123']);
    expect(process.exitCode).toBeUndefined();
    await server.stop();
  });

  it('restores the rules of the last successful reload, not the ones it started with', async () => {
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    const server = await serveEdge({ projectDirectory, port: 0 });
    jest.useFakeTimers();
    writeFileSync(
      join(projectDirectory, 'launch.json'),
      JSON.stringify({ redirects: [{ source: '/a', destination: '/b' }] }),
    );
    watchListener('change', 'launch.json');
    await jest.advanceTimersByTimeAsync(200);
    FakeMiniflare.setOptions = async (options) => {
      if ((options.workers[0].bindings?.LAUNCH_RULES as { rewrites: unknown[] }).rewrites.length > 0) {
        throw new Error('workerd refused the update');
      }
    };
    writeFileSync(
      join(projectDirectory, 'launch.json'),
      JSON.stringify({ rewrites: [{ source: '/c', destination: '/d' }] }),
    );

    watchListener('change', 'launch.json');
    await jest.advanceTimersByTimeAsync(200);

    const { setOptions } = FakeMiniflare.instances[0];
    expect(setOptions).toHaveBeenCalledTimes(3);
    expect(setOptions.mock.calls[2][0].workers[0].bindings).toEqual({
      LAUNCH_RULES: { redirects: [{ source: '/a', destination: '/b', statusCode: 308 }], rewrites: [] },
    });
    await server.stop();
  });

  it('prints both errors, disposes Miniflare and exits with code 1 when the last good rules are rejected too', async () => {
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    const server = await serveEdge({ projectDirectory, port: 0 });
    FakeMiniflare.setOptions = async () => {
      throw new Error('workerd is gone');
    };
    jest.useFakeTimers();

    watchListener('change', 'launch.json');
    await jest.advanceTimersByTimeAsync(200);

    expect(FakeMiniflare.instances[0].setOptions).toHaveBeenCalledTimes(2);
    expect(stderr).toEqual(['workerd is gone', 'workerd is gone']);
    expect(FakeMiniflare.instances[0].dispose).toHaveBeenCalledTimes(1);
    expect(watcherClose).toHaveBeenCalledTimes(1);
    expect(foldersUnderTemporaryRoot()).toEqual([]);
    expect(process.exitCode).toBe(1);
    await server.stop();
  });

  it('keeps serving without live reload and prints one line when the launch.json watcher cannot start', async () => {
    jest.mocked(fs.watch).mockImplementation(() => {
      throw new Error('ENOSPC: no watchers left');
    });
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');

    const server = await serveEdge({ projectDirectory, port: 0 });

    expect(stderr).toEqual(['Live reload of launch.json is off: ENOSPC: no watchers left']);
    expect(stdout).toEqual(['Serving on http://localhost:54123']);
    await server.stop();
  });

  it('still refuses an invalid launch.json when the launch.json watcher cannot start', async () => {
    jest.mocked(fs.watch).mockImplementation(() => {
      throw new Error('ENOSPC: no watchers left');
    });
    writeFileSync(join(projectDirectory, 'launch.json'), '{ not json');

    const failure = await serveEdge({ projectDirectory, port: 3000 }).catch((error: Error) => error);

    expect(failure).toEqual(new LaunchJsonError('Error while parsing launch.json data'));
    expect(FakeMiniflare.instances).toEqual([]);
    expect(watcherClose).not.toHaveBeenCalled();
  });

  it('prints the watcher error and closes the watcher without stopping the server', async () => {
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    const server = await serveEdge({ projectDirectory, port: 0 });

    watchFailure(new Error('EPERM: watch failed'));

    expect(stderr).toEqual(['EPERM: watch failed']);
    expect(watcherClose).toHaveBeenCalledTimes(1);
    expect(FakeMiniflare.instances[0].dispose).not.toHaveBeenCalled();
    await server.stop();
  });

  it('installs the watcher before booting and reloads once after start for a save made while booting', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');
    FakeMiniflare.ready = async () => {
      watchListener('change', 'launch.json');
      watchListener('rename', 'launch.json');
      watchListener('change', 'package.json');
      writeFileSync(
        join(projectDirectory, 'launch.json'),
        JSON.stringify({ rewrites: [{ source: '/c', destination: '/d' }] }),
      );
      return new URL('http://127.0.0.1:54123/');
    };

    const server = await serveEdge({ projectDirectory, port: 0 });

    const { setOptions } = FakeMiniflare.instances[0];
    expect(setOptions).toHaveBeenCalledTimes(1);
    expect(setOptions.mock.calls[0][0].workers[0].bindings).toEqual({
      LAUNCH_RULES: { redirects: [], rewrites: [{ source: '/c', destination: '/d' }] },
    });
    expect(stdout).toEqual(['Serving on http://localhost:54123', 'Reloaded launch.json (0 redirects, 1 rewrites)']);
    await server.stop();
  });

  it('does not reload after start for a change to another file made while booting', async () => {
    FakeMiniflare.ready = async () => {
      watchListener('change', 'package.json');
      return new URL('http://127.0.0.1:54123/');
    };

    const server = await serveEdge({ projectDirectory, port: 0 });

    expect(FakeMiniflare.instances[0].setOptions).not.toHaveBeenCalled();
    await server.stop();
  });

  it('stops watching launch.json and drops a pending reload when it stops', async () => {
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    const server = await serveEdge({ projectDirectory, port: 0 });
    jest.useFakeTimers();
    watchListener('change', 'launch.json');

    await server.stop();
    await jest.advanceTimersByTimeAsync(200);

    expect(watcherClose).toHaveBeenCalledTimes(1);
    expect(FakeMiniflare.instances[0].setOptions).not.toHaveBeenCalled();
    expect(stdout).toEqual(['Serving on http://localhost:54123']);
  });

  it('hands the router the rules from launch.json as a binding, next to the edge function', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');
    const launchJson = { redirects: [{ source: '/old', destination: '/new', statusCode: 301 }], rewrites: [] };
    writeFileSync(join(projectDirectory, 'launch.json'), JSON.stringify(launchJson));

    const server = await serveEdge({ projectDirectory, port: 3000 });

    expect(routerWorker().bindings).toEqual({
      LAUNCH_RULES: { redirects: [{ source: '/old', destination: '/new', statusCode: 301 }], rewrites: [] },
    });
    expect(userWorker().bindings).toEqual({ HTTPStreamingEnabled: 'true' });
    await server.stop();
  });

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

  it('gives the router the same outbound rule as the user worker, so a rewrite never loops into the edge', async () => {
    writeEdgeFunction('export default function handler() { return new Response("hi"); }');
    FakeMiniflare.ready = async () => new URL('http://127.0.0.1:54123/');
    const server = await serveEdge({ projectDirectory, port: 0 });
    const router = recordedOptions().workers[0];
    const outbound = router.outboundService as (request: Request) => Promise<Response>;
    const external = new Request('https://api.example.test/v1?q=1', { method: 'POST', body: 'x' });

    const own = await outbound(new Request('http://127.0.0.1:54123/page'));
    const other = await outbound(external);

    expect(own.status).toBe(502);
    expect(await own.text()).toBe('No origin. Run with --origin <url> or without --type to reach your app.');
    expect(other).toBe(networkResponse);
    expect(networkRequests).toEqual([external]);
    await server.stop();
  });

  it('gives the router an outbound service when the project has no edge function', async () => {
    const server = await serveEdge({ projectDirectory, port: 3000 });
    const outbound = recordedOptions().workers[0].outboundService as (request: Request) => Promise<Response>;

    const own = await outbound(new Request('http://localhost:3000/page'));

    expect(own.status).toBe(502);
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

  it('removes the temporary folder synchronously when the process exits without stopping', async () => {
    const server = await serveEdge({ projectDirectory, port: 3000 });

    process.emit('exit', 0);
    const afterExit = foldersUnderTemporaryRoot();
    await server.stop();

    expect(afterExit).toEqual([]);
    expect(process.listenerCount('exit')).toBe(stopListeners.exit);
  });

  it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
    'takes over the %s exit Miniflare installs and adds no signal handling of its own, so the command decides how to end',
    async (signal) => {
      const before = process.listenerCount(signal);
      const server = await serveEdge({ projectDirectory, port: 3000 });

      expect(process.listeners(signal)).not.toContain(ownSignalExit);
      expect(process.listenerCount(signal)).toBe(before);
      expect(ownSignalExit).not.toHaveBeenCalled();
      await server.stop();
    },
  );

  it('leaves the signal listeners that were there before it started alone', async () => {
    const existing = jest.fn();
    process.on('SIGTERM', existing);

    const server = await serveEdge({ projectDirectory, port: 3000 });
    await server.stop();

    expect(process.listeners('SIGTERM')).toContain(existing);
    expect(process.listeners('SIGTERM')).not.toContain(ownSignalExit);
    process.off('SIGTERM', existing);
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
