import { createServer } from 'node:net';
import type { Server } from 'node:net';

import { closeAll, freePort, pretendPlatform, restorePlatform, spyOnListen } from '../../test/support/network';
import { PortInUseError } from './function.errors';
import { assertLoopbackPortFree } from './loopback-port';

const occupied: Server[] = [];

function occupy(port: number): Promise<void> {
  return new Promise((resolve) => {
    const blocker = createServer();
    occupied.push(blocker);
    blocker.listen(port, '127.0.0.1', () => resolve());
  });
}

afterEach(async () => {
  restorePlatform();
  await closeAll(occupied.splice(0));
});

describe('loopback port check', () => {
  it('resolves for a free port and leaves it free to bind', async () => {
    const port = await freePort();

    await expect(assertLoopbackPortFree(port)).resolves.toBeUndefined();
    await expect(occupy(port)).resolves.toBeUndefined();
  });

  it('resolves for port 0 without binding a fixed port', async () => {
    await expect(assertLoopbackPortFree(0)).resolves.toBeUndefined();
  });

  it('rejects with PortInUseError naming the port when something listens on it', async () => {
    const port = await freePort();
    await occupy(port);

    const failure = await assertLoopbackPortFree(port).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect((failure as Error).message).toContain(`Port ${port} is already in use.`);
    expect((failure as Error).message).toContain('--port');
  });

  it('rejects with the original error when the bind fails for another reason', async () => {
    const denied = Object.assign(new Error('listen EACCES'), { code: 'EACCES' });
    const { calls } = spyOnListen({ '127.0.0.1': denied });

    const failure = await assertLoopbackPortFree(80).catch((error: Error) => error);

    expect(failure).toBe(denied);
    expect(calls).toEqual([{ port: 80, host: '127.0.0.1' }]);
  });

  it('probes the wildcard, falling back to IPv4, before the loopback on darwin for a fixed port', async () => {
    pretendPlatform('darwin');
    const port = await freePort();
    const noIPv6 = Object.assign(new Error('listen EAFNOSUPPORT'), { code: 'EAFNOSUPPORT' });
    const { calls } = spyOnListen({ '::': noIPv6 });

    await assertLoopbackPortFree(port);

    expect(calls).toEqual([
      { port, host: '::' },
      { port, host: '0.0.0.0' },
      { port, host: '127.0.0.1' },
    ]);
  });

  it('answers PortInUseError on darwin when the wildcard is busy, without probing the loopback', async () => {
    pretendPlatform('darwin');
    const busy = Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' });
    const { calls } = spyOnListen({ '::': busy });

    const failure = await assertLoopbackPortFree(4310).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect(calls).toEqual([{ port: 4310, host: '::' }]);
  });

  it('does not probe the wildcard on darwin for port 0', async () => {
    pretendPlatform('darwin');
    const { calls } = spyOnListen();

    await assertLoopbackPortFree(0);

    expect(calls).toEqual([{ port: 0, host: '127.0.0.1' }]);
  });

  it('does not probe the wildcard on linux', async () => {
    pretendPlatform('linux');
    const port = await freePort();
    const { calls } = spyOnListen();

    await assertLoopbackPortFree(port);

    expect(calls).toEqual([{ port, host: '127.0.0.1' }]);
  });
});
