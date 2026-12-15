import { configHandler } from '@contentstack/cli-utilities';

/**
 * Which proxy, if any, a request to a host goes through. A local copy of getProxyConfigForHost from
 * @contentstack/cli-utilities/lib/proxy-helper, which the package does not export from its root, so
 * the plugin does not depend on that package's internal file layout. Behaviour matches it for the
 * hostnames the CLI passes (a URL's hostname): NO_PROXY wins, then `csdx config:set:proxy`, then
 * HTTPS_PROXY or HTTP_PROXY.
 */

export interface ProxyConfig {
  protocol: string;
  host: string;
  port: number;
  auth?: { username: string; password: string };
}

const MIN_PORT = 1;
const MAX_PORT = 65535;

function isUsablePort(port: unknown): boolean {
  const value = Number(port);

  return port !== undefined && value >= MIN_PORT && value <= MAX_PORT;
}

function noProxyList(): string[] {
  const raw = process.env.NO_PROXY || process.env.no_proxy || '';

  return raw
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function bypassesProxy(host: string): boolean {
  const normalized = host.trim().toLowerCase();

  if (normalized === '') {
    return false;
  }

  return noProxyList().some((entry) => {
    if (entry === '*') {
      return true;
    }

    if (entry.startsWith('.')) {
      return normalized === entry.slice(1) || normalized.endsWith(entry);
    }

    return normalized === entry;
  });
}

function fromUrl(value: string): ProxyConfig | undefined {
  let url: URL;

  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  const defaultPort = url.protocol === 'https:' ? 443 : 80;
  const port = url.port ? Number.parseInt(url.port, 10) : defaultPort;

  if (!isUsablePort(port)) {
    return undefined;
  }

  const config: ProxyConfig = { protocol: url.protocol.replace(':', ''), host: url.hostname, port };

  if (url.username || url.password) {
    config.auth = { username: url.username, password: url.password };
  }

  return config;
}

function configuredProxy(): ProxyConfig | undefined {
  const configured: unknown = configHandler.get('proxy');

  if (typeof configured === 'object' && configured !== null) {
    return isUsablePort((configured as { port?: unknown }).port) ? (configured as ProxyConfig) : undefined;
  }

  return typeof configured === 'string' && configured !== '' ? fromUrl(configured) : undefined;
}

function environmentProxy(): ProxyConfig | undefined {
  const value = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;

  return value ? fromUrl(value) : undefined;
}

export function proxyConfigForHost(host: string): ProxyConfig | undefined {
  if (bypassesProxy(host)) {
    return undefined;
  }

  return configuredProxy() ?? environmentProxy();
}
