import { ChildProcess, execSync, spawn } from 'child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import http from 'http';
import net from 'net';
import { networkInterfaces, tmpdir } from 'os';
import { join, resolve } from 'path';

const REPO_ROOT = resolve(__dirname, '../../..');
const STARTUP_TIMEOUT_MS = 20_000;
const CHILD_ENV = { ...process.env, NODE_ENV: 'production', PORT: '' };

type Served = { child: ChildProcess; output: () => string };
type Finished = { exitCode: number | null; stdout: string; stderr: string };

const externalIPv4 = (): string | undefined =>
  Object.values(networkInterfaces())
    .flat()
    .find((address) => address && address.family === 'IPv4' && !address.internal)?.address;

const hasIPv6Loopback = (): boolean =>
  Object.values(networkInterfaces())
    .flat()
    .some((address) => address && address.family === 'IPv6' && address.address === '::1');

const freePort = (): Promise<number> =>
  new Promise((resolvePort, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolvePort(port));
    });
  });

const get = (host: string, port: number): Promise<{ status: number; body: string }> =>
  new Promise((resolveGet, reject) => {
    const request = http.get({ host, port, path: '/hello', timeout: 3000 }, (response) => {
      let body = '';
      response.on('data', (chunk) => (body += chunk));
      response.on('end', () => resolveGet({ status: response.statusCode as number, body }));
    });
    request.once('timeout', () => request.destroy(new Error('timeout')));
    request.once('error', reject);
  });

describe('launch:functions (real server)', () => {
  let projectDir: string;
  const running: ChildProcess[] = [];

  const start = (args: string[]): Served => {
    const child = spawn('node', [join(REPO_ROOT, 'bin/run.js'), 'launch:functions', '-d', projectDir, ...args], {
      cwd: projectDir,
      env: CHILD_ENV,
    });
    running.push(child);
    let collected = '';
    child.stdout?.on('data', (chunk) => (collected += chunk));
    child.stderr?.on('data', (chunk) => (collected += chunk));
    return { child, output: () => collected };
  };

  const waitUntilServing = async (served: Served): Promise<void> => {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (served.output().includes('Serving on port')) return;
      if (served.child.exitCode !== null) {
        throw new Error(`launch:functions exited early: ${served.output()}`);
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    throw new Error(`launch:functions did not start: ${served.output()}`);
  };

  const finish = (args: string[]): Promise<Finished> =>
    new Promise((resolveFinish) => {
      const child = spawn('node', [join(REPO_ROOT, 'bin/run.js'), 'launch:functions', '-d', projectDir, ...args], {
        cwd: projectDir,
        env: CHILD_ENV,
      });
      running.push(child);
      let stdout = '';
      let stderr = '';
      child.stdout?.on('data', (chunk) => (stdout += chunk));
      child.stderr?.on('data', (chunk) => (stderr += chunk));
      child.once('close', (exitCode) => resolveFinish({ exitCode, stdout, stderr }));
    });

  beforeAll(() => {
    execSync('npm run build', { cwd: REPO_ROOT, stdio: 'inherit' });
  }, 240_000);

  beforeEach(() => {
    projectDir = mkdtempSync(join(tmpdir(), 'launch-functions-'));
    mkdirSync(join(projectDir, 'functions'));
    writeFileSync(
      join(projectDir, 'functions', 'hello.js'),
      "export default function handler(req, res) { res.send('hello from the function'); }\n",
    );
  });

  afterEach(async () => {
    running.splice(0).forEach((child) => child.kill('SIGKILL'));
    rmSync(projectDir, { recursive: true, force: true });
  });

  it('answers on localhost and 127.0.0.1 by default, and on [::1] where IPv6 loopback exists', async () => {
    const port = await freePort();
    const served = start(['--port', String(port)]);
    await waitUntilServing(served);

    const viaIPv4 = await get('127.0.0.1', port);
    const viaLocalhost = await get('localhost', port);

    expect(viaIPv4).toEqual({ status: 200, body: 'hello from the function' });
    expect(viaLocalhost).toEqual({ status: 200, body: 'hello from the function' });
    if (hasIPv6Loopback()) {
      expect(await get('::1', port)).toEqual({ status: 200, body: 'hello from the function' });
    }
    expect(served.output()).toContain(`Serving on port ${port}`);
  });

  it('refuses connections arriving on a non-loopback address by default', async () => {
    const address = externalIPv4();
    if (!address) {
      return;
    }
    const port = await freePort();
    const served = start(['--port', String(port)]);
    await waitUntilServing(served);

    await expect(get(address, port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    expect((await get('127.0.0.1', port)).status).toBe(200);
  });

  it('answers on every interface with --host 0.0.0.0', async () => {
    const port = await freePort();
    const served = start(['--port', String(port), '--host', '0.0.0.0']);
    await waitUntilServing(served);

    expect(await get('127.0.0.1', port)).toEqual({ status: 200, body: 'hello from the function' });
    const address = externalIPv4();
    if (address) {
      expect(await get(address, port)).toEqual({ status: 200, body: 'hello from the function' });
    }
    expect(served.output()).toContain(`Serving on port ${port} (host 0.0.0.0)`);
  });

  it('listens only on the one address given with --host', async () => {
    const address = externalIPv4();
    if (!address) {
      return;
    }
    const port = await freePort();
    const served = start(['--port', String(port), '--host', address]);
    await waitUntilServing(served);

    expect(await get(address, port)).toEqual({ status: 200, body: 'hello from the function' });
    await expect(get('127.0.0.1', port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it.each([[''], ['   ']])('rejects an empty --host value %j with a clear message and exit code 1', async (host) => {
    const port = await freePort();

    const result = await finish(['--port', String(port), '--host', host]);

    expect(result.exitCode).toBe(1);
    expect(`${result.stdout}${result.stderr}`).toContain('Invalid host');
    await expect(get('127.0.0.1', port)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });

  it('CL-9644: prints a one-line error and exits 1 when the port is busy', async () => {
    const port = await freePort();
    const blocker = net.createServer();
    await new Promise<void>((resolveListen) => blocker.listen(port, '127.0.0.1', resolveListen));

    try {
      const result = await finish(['--port', String(port)]);

      const errorLines = result.stderr.split('\n').filter((line) => line.trim() !== '');
      expect(result.exitCode).toBe(1);
      expect(result.stdout).not.toContain('Serving on port');
      expect(errorLines).toHaveLength(1);
      expect(errorLines[0]).toContain('EADDRINUSE');
    } finally {
      await new Promise((resolveClose) => blocker.close(resolveClose));
    }
  });

  it('CL-9644: keeps the busy-port error on one stderr line when the --host value is long', async () => {
    if (!hasIPv6Loopback()) {
      return;
    }
    const longHost = '0000:0000:0000:0000:0000:0000:0000:0001';
    const port = await freePort();
    const blocker = net.createServer();
    await new Promise<void>((resolveListen) => blocker.listen(port, '::1', resolveListen));

    try {
      const result = await finish(['--port', String(port), '--host', longHost]);

      const errorLines = result.stderr.split('\n').filter((line) => line.trim() !== '');
      expect(result.exitCode).toBe(1);
      expect(result.stdout).not.toContain('Serving on port');
      expect(errorLines).toHaveLength(1);
      expect(errorLines[0]).toContain('EADDRINUSE');
      expect(errorLines[0]).toContain(longHost);
    } finally {
      await new Promise((resolveClose) => blocker.close(resolveClose));
    }
  });
});
