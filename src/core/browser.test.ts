import { existsSync } from 'node:fs';
import { release } from 'node:os';

import type { BrowserHost } from './browser';
import { loadOpen, openInBrowser } from './browser';

jest.mock('node:os', () => ({ ...jest.requireActual('node:os'), release: jest.fn() }));
jest.mock('node:fs', () => ({ ...jest.requireActual('node:fs'), existsSync: jest.fn() }));

const URL = 'https://app.contentstack.com';
const DESKTOP: BrowserHost = { platform: 'darwin', env: {}, release: '23.0.0', insideContainer: false };

function host(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  release = '6.1.0-generic',
  insideContainer = false,
): BrowserHost {
  return { platform, env, release, insideContainer };
}

const WSL_KERNEL = '5.15.90.1-microsoft-standard-WSL2';

function loaderOf(open: jest.Mock) {
  return jest.fn(async () => ({ default: open }));
}

describe('loadOpen', () => {
  it('loads the ESM-only open package at runtime', async () => {
    const { default: open } = await loadOpen();

    expect(typeof open).toBe('function');
  });
});

describe('openInBrowser', () => {
  it('hands the url to the open it loads lazily', async () => {
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open), DESKTOP)).resolves.toBe(true);

    expect(open).toHaveBeenCalledWith(URL);
  });

  it('reports a browser that will not open as false, because the message it accompanies still has to be read', async () => {
    const open = jest.fn().mockRejectedValue(new Error('no handler'));

    await expect(openInBrowser(URL, loaderOf(open), DESKTOP)).resolves.toBe(false);
    expect(open).toHaveBeenCalledWith(URL);
  });

  it('reports a browser that throws outright rather than rejecting as false', async () => {
    const open = jest.fn(() => {
      throw new Error('spawn failed');
    });

    await expect(openInBrowser(URL, loaderOf(open), DESKTOP)).resolves.toBe(false);
    expect(open).toHaveBeenCalledWith(URL);
  });

  it('reports an open module that cannot be loaded as false', async () => {
    const load = jest.fn().mockRejectedValue(new Error('ERR_REQUIRE_ESM'));

    await expect(openInBrowser(URL, load, DESKTOP)).resolves.toBe(false);
    expect(load).toHaveBeenCalled();
  });

  it('answers false without calling open on a Linux box with no display to show a browser on', async () => {
    const open = jest.fn().mockResolvedValue(undefined);
    const load = loaderOf(open);

    await expect(openInBrowser(URL, load, host('linux', {}))).resolves.toBe(false);

    expect(open).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });

  it.each([
    ['an X11 display', { DISPLAY: ':0' }],
    ['a Wayland display', { WAYLAND_DISPLAY: 'wayland-0' }],
  ])('still opens the url on Linux with %s', async (_label, env) => {
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open), host('linux', env))).resolves.toBe(true);

    expect(open).toHaveBeenCalledWith(URL);
  });

  it.each([
    ['a WSL release', host('linux', {}, WSL_KERNEL)],
    ['a WSL distro variable', host('linux', { WSL_DISTRO_NAME: 'Ubuntu' })],
    ['macOS with no display variables', host('darwin', {})],
    ['Windows with no display variables', host('win32', {})],
  ])('leaves %s on the normal path, opening the url', async (_label, where) => {
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open), where)).resolves.toBe(true);

    expect(open).toHaveBeenCalledWith(URL);
  });

  it('answers false for a failing loader on Linux with a display too', async () => {
    const load = jest.fn().mockRejectedValue(new Error('ERR_REQUIRE_ESM'));

    await expect(openInBrowser(URL, load, host('linux', { DISPLAY: ':0' }))).resolves.toBe(false);
  });

  it.each([
    ['inside a container', host('linux', {}, WSL_KERNEL, true)],
    ['in an SSH session through SSH_CONNECTION', host('linux', { SSH_CONNECTION: '10.0.0.1 22 10.0.0.2 22' }, WSL_KERNEL)],
    ['in an SSH session through SSH_CLIENT', host('linux', { SSH_CLIENT: '10.0.0.1 22 22' }, WSL_KERNEL)],
    ['in an SSH session through SSH_TTY', host('linux', { SSH_TTY: '/dev/pts/0' }, WSL_KERNEL)],
    ['named by WSL_DISTRO_NAME inside a container', host('linux', { WSL_DISTRO_NAME: 'Ubuntu' }, '6.1.0', true)],
  ])('does not count a WSL kernel %s as WSL, so a box with no display answers false up front', async (_label, where) => {
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open), where)).resolves.toBe(false);

    expect(open).not.toHaveBeenCalled();
  });

  it('still opens on a WSL kernel that is neither in a container nor in an SSH session', async () => {
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open), host('linux', {}, WSL_KERNEL))).resolves.toBe(true);
  });

  it('leaves a Linux box with no display on the normal path when BROWSER names a browser', async () => {
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open), host('linux', { BROWSER: '/usr/bin/code-open' }))).resolves.toBe(true);

    expect(open).toHaveBeenCalledWith(URL);
  });

  it.each([['DISPLAY'], ['WAYLAND_DISPLAY'], ['BROWSER']])('treats an empty %s as absent', async (name) => {
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open), host('linux', { [name]: '' }))).resolves.toBe(false);

    expect(open).not.toHaveBeenCalled();
  });

  it('treats an empty WSL_DISTRO_NAME as absent, so a native kernel with no display answers false', async () => {
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open), host('linux', { WSL_DISTRO_NAME: '' }))).resolves.toBe(false);

    expect(open).not.toHaveBeenCalled();
  });
});

describe('openInBrowser on the machine it runs on', () => {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;
  const saved = {
    DISPLAY: process.env.DISPLAY,
    WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY,
    BROWSER: process.env.BROWSER,
    WSL_DISTRO_NAME: process.env.WSL_DISTRO_NAME,
    SSH_CONNECTION: process.env.SSH_CONNECTION,
    SSH_CLIENT: process.env.SSH_CLIENT,
    SSH_TTY: process.env.SSH_TTY,
  };

  function runOn(linux: boolean, env: Record<string, string | undefined>): void {
    Object.defineProperty(process, 'platform', { ...platform, value: linux ? 'linux' : 'darwin' });

    for (const name of Object.keys(saved)) {
      delete process.env[name];
    }

    for (const [name, value] of Object.entries(env)) {
      process.env[name] = value;
    }

    jest.mocked(release).mockReturnValue('6.1.0-generic');
    jest.mocked(existsSync).mockReturnValue(false);
  }

  afterEach(() => {
    Object.defineProperty(process, 'platform', platform);

    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  it('answers false without opening anything on a Linux process with no display', async () => {
    runOn(true, {});
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open))).resolves.toBe(false);

    expect(open).not.toHaveBeenCalled();
  });

  it('opens the url on a Linux process with a display', async () => {
    runOn(true, { DISPLAY: ':0' });
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open))).resolves.toBe(true);

    expect(open).toHaveBeenCalledWith(URL);
  });

  it.each([['/.dockerenv'], ['/run/.containerenv']])('reads %s as a container marker for a WSL kernel with no display', async (marker) => {
    runOn(true, {});
    jest.mocked(release).mockReturnValue(WSL_KERNEL);
    jest.mocked(existsSync).mockImplementation((path) => path === marker);
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open))).resolves.toBe(false);

    expect(open).not.toHaveBeenCalled();
  });

  it('leaves a macOS process on the normal path', async () => {
    runOn(false, {});
    const open = jest.fn().mockResolvedValue(undefined);

    await expect(openInBrowser(URL, loaderOf(open))).resolves.toBe(true);
  });
});
