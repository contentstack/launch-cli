import { randomBytes } from 'node:crypto';

import { configHandler } from '@contentstack/cli-utilities';

import { proxyConfigForHost } from './proxy-config';

const PROXY_VARIABLES = ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'no_proxy'];
const HOST = 'storage.example.test';

function login(): { user: string; phrase: string } {
  return { user: `u${randomBytes(4).toString('hex')}`, phrase: randomBytes(12).toString('hex') };
}

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = {};
  for (const key of PROXY_VARIABLES) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of PROXY_VARIABLES) {
    if (saved[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = saved[key];
    }
  }
});

function configuredProxy(value: unknown) {
  return jest.spyOn(configHandler, 'get').mockImplementation((key: string) => (key === 'proxy' ? value : undefined));
}

describe('proxyConfigForHost from the environment', () => {
  beforeEach(() => configuredProxy(undefined));

  it('is undefined when neither the config nor the environment names a proxy', () => {
    expect(proxyConfigForHost(HOST)).toBeUndefined();
  });

  it('reads HTTPS_PROXY as protocol, host and port', () => {
    process.env.HTTPS_PROXY = 'http://proxy.internal:3128';

    expect(proxyConfigForHost(HOST)).toEqual({ protocol: 'http', host: 'proxy.internal', port: 3128 });
  });

  it('falls back to HTTP_PROXY when HTTPS_PROXY is unset', () => {
    process.env.HTTP_PROXY = 'http://fallback.internal:8080';

    expect(proxyConfigForHost(HOST)).toEqual({ protocol: 'http', host: 'fallback.internal', port: 8080 });
  });

  it('prefers HTTPS_PROXY over HTTP_PROXY', () => {
    process.env.HTTPS_PROXY = 'http://first.internal:3128';
    process.env.HTTP_PROXY = 'http://second.internal:8080';

    expect(proxyConfigForHost(HOST)?.host).toBe('first.internal');
  });

  it.each([
    ['http', 80],
    ['https', 443],
  ])('uses the default port of an %s proxy url that names none', (protocol, port) => {
    process.env.HTTPS_PROXY = `${protocol}://proxy.internal`;

    expect(proxyConfigForHost(HOST)).toEqual({ protocol, host: 'proxy.internal', port });
  });

  it('carries the credentials of the proxy url', () => {
    const { user, phrase } = login();
    process.env.HTTPS_PROXY = `http://${user}:${phrase}@proxy.internal:3128`;

    expect(proxyConfigForHost(HOST)).toEqual({
      protocol: 'http',
      host: 'proxy.internal',
      port: 3128,
      auth: { username: user, password: phrase },
    });
  });

  it.each([
    ['a value that is not a url', 'not a url'],
    ['a url whose port is 0', 'http://proxy.internal:0'],
  ])('is undefined for %s', (_label, value) => {
    process.env.HTTPS_PROXY = value;

    expect(proxyConfigForHost(HOST)).toBeUndefined();
  });
});

describe('proxyConfigForHost from csdx config:set:proxy', () => {
  it('prefers a configured object with a usable port over the environment, returning it as stored', () => {
    const stored = { protocol: 'http', host: 'configured.internal', port: 3128 };
    configuredProxy(stored);
    process.env.HTTPS_PROXY = 'http://ignored.internal:8080';

    expect(proxyConfigForHost(HOST)).toBe(stored);
  });

  it.each([
    ['no port', { protocol: 'http', host: 'configured.internal' }],
    ['port 0', { protocol: 'http', host: 'configured.internal', port: 0 }],
    ['a port above 65535', { protocol: 'http', host: 'configured.internal', port: 70000 }],
    ['a port that is not numeric', { protocol: 'http', host: 'configured.internal', port: 'abc' }],
  ])('falls back to the environment for a configured object with %s', (_label, stored) => {
    configuredProxy(stored);
    process.env.HTTPS_PROXY = 'http://env.internal:8080';

    expect(proxyConfigForHost(HOST)?.host).toBe('env.internal');
  });

  it('accepts a configured object whose port is a numeric string, as stored', () => {
    const stored = { protocol: 'http', host: 'configured.internal', port: '3128' };
    configuredProxy(stored);

    expect(proxyConfigForHost(HOST)).toBe(stored);
  });

  it('parses a configured string url, credentials and default port included', () => {
    const { user, phrase } = login();
    configuredProxy(`https://${user}:${phrase}@configured.internal`);

    expect(proxyConfigForHost(HOST)).toEqual({
      protocol: 'https',
      host: 'configured.internal',
      port: 443,
      auth: { username: user, password: phrase },
    });
  });

  it.each([
    ['a string that is not a url', 'not a url'],
    ['a string url whose port is 0', 'http://configured.internal:0'],
    ['a value of another type', 3128],
  ])('falls back to the environment for %s', (_label, stored) => {
    configuredProxy(stored);
    process.env.HTTPS_PROXY = 'http://env.internal:8080';

    expect(proxyConfigForHost(HOST)?.host).toBe('env.internal');
  });
});

describe('proxyConfigForHost and NO_PROXY', () => {
  beforeEach(() => {
    configuredProxy({ protocol: 'http', host: 'configured.internal', port: 3128 });
  });

  it.each([
    ['the exact host', 'storage.example.test'],
    ['a leading-dot parent domain', '.example.test'],
    ['a leading-dot entry naming the host itself', '.storage.example.test'],
    ['the * wildcard', '*'],
    ['one entry of a padded list with blanks', ' other.test , ,storage.example.test '],
    ['an entry in other letter case', 'STORAGE.Example.Test'],
  ])('bypasses the configured proxy when NO_PROXY lists %s', (_label, list) => {
    process.env.NO_PROXY = list;

    expect(proxyConfigForHost(HOST)).toBeUndefined();
  });

  it('reads the lowercase no_proxy spelling too', () => {
    process.env.no_proxy = '.example.test';

    expect(proxyConfigForHost(HOST)).toBeUndefined();
  });

  it.each([
    ['a different host', 'other.example.test'],
    ['a domain that only ends with the same letters', 'example.test.evil'],
    ['a bare parent domain without the leading dot', 'example.test'],
  ])('keeps the proxy when NO_PROXY lists only %s', (_label, list) => {
    process.env.NO_PROXY = list;

    expect(proxyConfigForHost(HOST)?.host).toBe('configured.internal');
  });

  it('keeps the proxy for an empty host', () => {
    process.env.NO_PROXY = '*';

    expect(proxyConfigForHost('')?.host).toBe('configured.internal');
  });
});
