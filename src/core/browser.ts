import { existsSync } from 'node:fs';
import { release as osRelease } from 'node:os';

interface OpenModule {
  default: (target: string) => Promise<unknown>;
}

export type LoadOpen = () => Promise<OpenModule>;

// open is ESM-only; a Function-built import() survives tsc's CommonJS output, which would turn it into require().
export const loadOpen: LoadOpen = async () => new Function('return import("open")')() as Promise<OpenModule>;

export interface BrowserHost {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  release: string;
  insideContainer: boolean;
}

const CONTAINER_MARKERS = ['/.dockerenv', '/run/.containerenv'];

const currentHost = (): BrowserHost => ({
  platform: process.platform,
  env: process.env,
  release: osRelease(),
  insideContainer: CONTAINER_MARKERS.some((marker) => existsSync(marker)),
});

function inSshSession(host: BrowserHost): boolean {
  return Boolean(host.env.SSH_CONNECTION || host.env.SSH_CLIENT || host.env.SSH_TTY);
}

function runsUnderWsl(host: BrowserHost): boolean {
  const kernelIsWsl = Boolean(host.env.WSL_DISTRO_NAME) || /microsoft/i.test(host.release);

  return kernelIsWsl && !host.insideContainer && !inSshSession(host);
}

function hasNoDisplay(host: BrowserHost): boolean {
  const { DISPLAY, WAYLAND_DISPLAY, BROWSER } = host.env;

  return host.platform === 'linux' && !runsUnderWsl(host) && !DISPLAY && !WAYLAND_DISPLAY && !BROWSER;
}

/**
 * Opening a browser is a courtesy, never the point of a command: a headless box, a locked-down
 * desktop or a missing handler must not turn a reported problem into a crash, whether it fails by
 * rejecting or by throwing on the spawn.
 */
export async function openInBrowser(
  url: string,
  load: LoadOpen = loadOpen,
  host: BrowserHost = currentHost(),
): Promise<boolean> {
  if (hasNoDisplay(host)) {
    return false;
  }

  try {
    const { default: open } = await load();
    await open(url);

    return true;
  } catch {
    return false;
  }
}
