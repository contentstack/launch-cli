import { createServer } from 'node:net';

import { PortInUseError } from './function.errors';

const LOOPBACK_IPV4 = '127.0.0.1';
const WILDCARD_IPV6 = '::';
const WILDCARD_IPV4 = '0.0.0.0';

export const IPV6_UNAVAILABLE_CODES: (string | undefined)[] = ['EAFNOSUPPORT', 'EADDRNOTAVAIL'];

function bindAndRelease(port: number, host: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', (error) => probe.close(() => reject(error)));
    probe.listen(port, host, () => probe.close(() => resolve()));
  });
}

export async function probeWildcard(port: number): Promise<void> {
  try {
    await bindAndRelease(port, WILDCARD_IPV6);
  } catch (error) {
    if (!IPV6_UNAVAILABLE_CODES.includes((error as NodeJS.ErrnoException).code)) {
      throw error;
    }

    await bindAndRelease(port, WILDCARD_IPV4);
  }
}

export async function assertLoopbackPortFree(port: number): Promise<void> {
  try {
    if (port !== 0 && process.platform === 'darwin') {
      await probeWildcard(port);
    }

    await bindAndRelease(port, LOOPBACK_IPV4);
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === 'EADDRINUSE' ? new PortInUseError(port) : error;
  }
}
