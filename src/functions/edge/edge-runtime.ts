import { mkdtempSync, rmSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import { messageOf } from '../../core/values';
import { EDGE_COMPATIBILITY_DATE, MINIFLARE_VERSION, TERMINATION_SIGNALS } from '../constants';
import { bundleEdgeFunction, NO_EDGE_FUNCTION } from './edge-bundle';
import { edgeLauncherSource } from './edge-launcher';
import { createOutboundHandler, edgeRouterSource } from './edge-router';
import { EdgeRuntimeUnavailableError, PortInUseError } from '../function.errors';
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
): Record<string, unknown>[] {
  const router = {
    name: 'router',
    compatibilityDate: EDGE_COMPATIBILITY_DATE,
    modulesRoot: temporaryDirectory,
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

export async function serveEdge({ projectDirectory, port }: EdgeServeOptions): Promise<EdgeServer> {
  assertSupportedPlatform();
  const { Miniflare, fetch } = await loadMiniflareOrExplain();
  await assertLoopbackPortFree(port);

  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'launch-edge-'));
  let miniflare: EdgeMiniflare | undefined;
  let servingPort = port;
  let stopping: Promise<void> | undefined;

  const removeTemporaryDirectory = (): void => rmSync(temporaryDirectory, { recursive: true, force: true });
  const stop = (): Promise<void> => {
    stopping ??= (async () => {
      process.off('exit', removeTemporaryDirectory);
      try {
        await miniflare?.dispose();
      } finally {
        removeTemporaryDirectory();
      }
    })();

    return stopping;
  };
  process.on('exit', removeTemporaryDirectory);

  try {
    const bundle = await bundleEdgeFunction({ projectDirectory, outputDirectory: temporaryDirectory });
    const outboundService = createOutboundHandler(() => servingPort, fetch);
    const options = {
      host: LOOPBACK_IPV4,
      port,
      cf: false,
      workers: workersFor(temporaryDirectory, bundle === NO_EDGE_FUNCTION ? undefined : bundle.file, outboundService),
    };
    miniflare = withoutNewSignalListeners(() =>
      withTemporaryDirectory(temporaryDirectory, () => new Miniflare(options)),
    );
    const bound = await miniflare.ready;
    servingPort = port === 0 ? Number(bound.port) : port;
  } catch (error) {
    await stop().catch(() => undefined);
    throw asPortInUse(error, port);
  }

  console.log(`Serving on http://localhost:${servingPort}`);

  return { stop };
}
