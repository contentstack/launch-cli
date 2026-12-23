import { mkdtempSync, rmSync, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import os, { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { messageOf } from '../../core/values';
import {
  EDGE_COMPATIBILITY_DATE,
  LAUNCH_JSON_FILE_NAME,
  MINIFLARE_VERSION,
  RELOAD_DEBOUNCE_MS,
  TERMINATION_SIGNALS,
} from '../constants';
import { bundleEdgeFunction, NO_EDGE_FUNCTION } from './edge-bundle';
import { edgeLauncherSource } from './edge-launcher';
import { createOutboundHandler, edgeRouterSource } from './edge-router';
import { EdgeRuntimeUnavailableError, PortInUseError } from '../function.errors';
import { loadLaunchJson } from './launch-json';
import type { LaunchJsonRules } from './launch-json';
import { loadMiniflare } from './load-miniflare';
import type { EdgeMiniflare, MiniflareModule } from './load-miniflare';
import { assertLoopbackPortFree, LOOPBACK_IPV4 } from '../loopback-port';

const WINDOWS_ON_ARM_MESSAGE =
  'Running edge functions locally is not supported on Windows on Arm: workerd has no build for it. ' +
  'Run with --type cloud, or use an x64 Node.';
const MINIFLARE_MISSING_MESSAGE =
  `Running edge functions locally needs the optional package miniflare@${MINIFLARE_VERSION}, which is not installed. ` +
  `Reinstall the plugin without --omit=optional, or install miniflare@${MINIFLARE_VERSION} next to it.`;

export interface EdgeServeOptions {
  projectDirectory: string;
  port: number;
}

export interface EdgeServer {
  stop(): Promise<void>;
}

function assertSupportedPlatform(): void {
  if (process.platform === 'win32' && process.arch === 'arm64') {
    throw new EdgeRuntimeUnavailableError(WINDOWS_ON_ARM_MESSAGE);
  }
}

async function loadMiniflareOrExplain(): Promise<MiniflareModule> {
  try {
    return await loadMiniflare();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'MODULE_NOT_FOUND' && /'miniflare'/.test(messageOf(error))) {
      throw new EdgeRuntimeUnavailableError(MINIFLARE_MISSING_MESSAGE);
    }

    throw error;
  }
}

function workersFor(
  temporaryDirectory: string,
  bundleFile: string | undefined,
  outboundService: (request: Request) => Promise<Response>,
  rules: LaunchJsonRules,
): Record<string, unknown>[] {
  const router = {
    name: 'router',
    compatibilityDate: EDGE_COMPATIBILITY_DATE,
    modulesRoot: temporaryDirectory,
    outboundService,
    bindings: { LAUNCH_RULES: rules },
    modules: [{ type: 'ESModule', path: join(temporaryDirectory, 'edge-router.mjs'), contents: edgeRouterSource() }],
  };
  if (bundleFile === undefined) {
    return [router];
  }

  return [
    { ...router, serviceBindings: { USER_WORKER: 'user' } },
    {
      name: 'user',
      compatibilityDate: EDGE_COMPATIBILITY_DATE,
      modulesRoot: temporaryDirectory,
      bindings: { HTTPStreamingEnabled: 'true' },
      outboundService,
      modules: [
        {
          type: 'ESModule',
          path: join(temporaryDirectory, 'edge-launcher.mjs'),
          contents: edgeLauncherSource(`./${basename(bundleFile)}`),
        },
        { type: 'ESModule', path: bundleFile },
      ],
    },
  ];
}

function withTemporaryDirectory<T>(directory: string, create: () => T): T {
  const writable = os as { tmpdir: () => string };
  const original = writable.tmpdir;
  writable.tmpdir = () => directory;
  try {
    return create();
  } finally {
    writable.tmpdir = original;
  }
}

function withoutNewSignalListeners<T>(create: () => T): T {
  const before = TERMINATION_SIGNALS.map((signal) => process.listeners(signal));
  const created = create();
  TERMINATION_SIGNALS.forEach((signal, index) => {
    process
      .listeners(signal)
      .filter((listener) => !before[index].includes(listener))
      .forEach((listener) => process.off(signal, listener));
  });

  return created;
}

function asPortInUse(error: unknown, port: number): unknown {
  return (error as NodeJS.ErrnoException).code === 'ERR_ADDRESS_IN_USE' ? new PortInUseError(port) : error;
}

function watchLaunchJson(directory: string, onChange: () => void): FSWatcher | undefined {
  try {
    const watcher = watch(directory, (_event, fileName) => {
      if (fileName === LAUNCH_JSON_FILE_NAME) {
        onChange();
      }
    });
    watcher.on('error', (error) => {
      console.error(messageOf(error));
      watcher.close();
    });

    return watcher;
  } catch (error) {
    console.error(`Live reload of launch.json is off: ${messageOf(error)}`);

    return undefined;
  }
}

export async function serveEdge({ projectDirectory, port }: EdgeServeOptions): Promise<EdgeServer> {
  assertSupportedPlatform();
  const { Miniflare, fetch } = await loadMiniflareOrExplain();
  await assertLoopbackPortFree(port);
  let ready = false;
  let changed = false;
  let reloadTimer: NodeJS.Timeout | undefined;
  let reload!: () => Promise<void>;
  const watcher = watchLaunchJson(projectDirectory, () => {
    if (!ready) {
      changed = true;
      return;
    }

    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => void reload(), RELOAD_DEBOUNCE_MS);
  });
  let rules: LaunchJsonRules;
  try {
    rules = loadLaunchJson(projectDirectory);
  } catch (error) {
    watcher?.close();
    throw error;
  }

  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'launch-edge-'));
  let miniflare: EdgeMiniflare | undefined;
  let servingPort = port;
  let stopping: Promise<void> | undefined;

  const removeTemporaryDirectory = (): void => rmSync(temporaryDirectory, { recursive: true, force: true });
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      process.off('exit', removeTemporaryDirectory);
      clearTimeout(reloadTimer);
      watcher?.close();
      try {
        await miniflare?.dispose();
      } finally {
        removeTemporaryDirectory();
      }
    })();

    return stopping;
  };
  const stopQuietly = (): Promise<void | undefined> => stop().catch(() => undefined);
  process.on('exit', removeTemporaryDirectory);

  try {
    const bundle = await bundleEdgeFunction({ projectDirectory, outputDirectory: temporaryDirectory });
    const outboundService = createOutboundHandler(() => servingPort, fetch);
    const optionsFor = (current: LaunchJsonRules): Record<string, unknown> => ({
      host: LOOPBACK_IPV4,
      port: servingPort,
      cf: false,
      workers: workersFor(
        temporaryDirectory,
        bundle === NO_EDGE_FUNCTION ? undefined : bundle.file,
        outboundService,
        current,
      ),
    });
    const running = withoutNewSignalListeners(() =>
      withTemporaryDirectory(temporaryDirectory, () => new Miniflare(optionsFor(rules))),
    );
    miniflare = running;
    const bound = await running.ready;
    servingPort = port === 0 ? Number(bound.port) : port;
    let lastGood = optionsFor(rules);
    reload = async () => {
      let reloaded: LaunchJsonRules;
      try {
        reloaded = loadLaunchJson(projectDirectory);
      } catch (error) {
        console.error(messageOf(error));
        return;
      }

      const next = optionsFor(reloaded);
      try {
        await running.setOptions(next);
        lastGood = next;
        console.log(
          `Reloaded launch.json (${reloaded.redirects.length} redirects, ${reloaded.rewrites.length} rewrites)`,
        );
      } catch (error) {
        console.error(messageOf(error));
        try {
          await running.setOptions(lastGood);
        } catch (restoreError) {
          console.error(messageOf(restoreError));
          process.exitCode = 1;
          await stopQuietly();
        }
      }
    };
    ready = true;
    console.log(`Serving on http://localhost:${servingPort}`);
    if (changed) {
      await reload();
    }
  } catch (error) {
    await stopQuietly();
    throw asPortInUse(error, port);
  }

  return { stop };
}
