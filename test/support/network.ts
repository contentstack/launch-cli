import { request } from 'node:http';
import { Server, connect, createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';

const interfaceEntries = Object.values(networkInterfaces()).flatMap((entries) => entries ?? []);

export const externalIPv4: string | undefined = interfaceEntries.find(
  (entry) => entry.family === 'IPv4' && !entry.internal,
)?.address;

export const hasIPv6Loopback = interfaceEntries.some((entry) => entry.address === '::1');

export const loopbackAddresses = hasIPv6Loopback ? ['127.0.0.1', '::1'] : ['127.0.0.1'];

export const itWithIPv6 = hasIPv6Loopback ? it : it.skip;

export const itWithExternalIPv4 = externalIPv4 === undefined ? it.skip : it;

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor;

export function pretendPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });
}

export function restorePlatform(): void {
  Object.defineProperty(process, 'platform', realPlatform);
}

const freePortAttempts = 20;

function bindAndClose(port: number, host?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error) => probe.close(() => reject(error)));
    probe.listen(port, host, () => {
      const { port: bound } = probe.address() as AddressInfo;
      probe.close(() => resolve(bound));
    });
  });
}

export async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < freePortAttempts; attempt += 1) {
    const port = await bindAndClose(0);
    try {
      for (const address of loopbackAddresses) {
        await bindAndClose(port, address);
      }

      return port;
    } catch {
      continue;
    }
  }

  throw new Error(`No port free on the wildcard and ${loopbackAddresses.join(', ')} after ${freePortAttempts} attempts`);
}

export function connectionOutcome(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      socket.destroy();
      resolve(error.code ?? error.message);
    });
  });
}

export function httpGet(host: string, port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const clientRequest = request({ host, port, path, method: 'GET', agent: false }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => resolve({ status: response.statusCode as number, body }));
    });
    clientRequest.on('error', reject);
    clientRequest.end();
  });
}

export interface ListenCall {
  port: unknown;
  host: unknown;
}

export function spyOnListen(
  failures: Record<string, NodeJS.ErrnoException> = {},
  redirects: Record<string, string> = {},
): {
  created: Server[];
  calls: ListenCall[];
} {
  const created: Server[] = [];
  const calls: ListenCall[] = [];
  const realListen = Server.prototype.listen;
  jest.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args: unknown[]) {
    created.push(this);
    calls.push({ port: args[0], host: args[1] });
    const redirect = redirects[String(args[1])];
    if (redirect !== undefined) {
      return realListen.apply(this, [0, redirect, args[2]] as never);
    }

    const failure = failures[String(args[1])];
    if (failure === undefined) {
      return realListen.apply(this, args as never);
    }

    process.nextTick(() => this.emit('error', failure));
    return this;
  } as never);

  return { created, calls };
}

export function closeAll(servers: Server[]): Promise<void> {
  return Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  ).then(() => undefined);
}
