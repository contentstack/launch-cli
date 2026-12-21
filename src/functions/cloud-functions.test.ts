import { randomUUID } from 'crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs';
import type { Server } from 'http';
import { Server as HttpServer, createServer } from 'http';
import { Agent, request as httpRequest } from 'http';
import type { AddressInfo } from 'net';
import { Server as NetServer, connect } from 'net';
import os, { tmpdir } from 'os';
import { dirname, join, win32 } from 'path';
import { pathToFileURL } from 'url';
import type { Readable } from 'stream';

import express from 'express';

import {
  connectionOutcome,
  externalIPv4,
  freePort,
  httpGet,
  itWithExternalIPv4,
  itWithIPv6,
  loopbackAddresses,
  pretendPlatform,
  restorePlatform,
  spyOnListen,
} from '../../test/support/network';
import { itWithoutRoot as itReadOnly, makeTreeReadOnly, restoreWritable } from '../../test/support/read-only';
import {
  answerRequestError,
  CloudFunctions,
  functionFilesImporting,
  isOutsideDirectory,
  listenFailure,
  servingUrlOf,
} from './cloud-functions';
import { InvalidHostError, PortInUseError } from './function.errors';
import * as loader from './load-data-url';
import { loadDataURL } from './load-data-url';
import { keyEqualsValue } from '../../test/support/key-value';

interface HttpResponse {
  status: number;
  body: string;
  cacheControl: string | undefined;
  contentType: string | undefined;
  location: string | undefined;
}

const originalStartServer = (CloudFunctions.prototype as never as Record<string, unknown>).startServer as (
  ...args: unknown[]
) => Promise<Server[]>;

let workspace: string;
let startedServers: Server[];
let loggedLines: string[];
let loggedErrors: unknown[];
let exitCodes: (number | undefined)[];

async function eventually(isDone: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 200 && !isDone(); attempt += 1) {
    await new Promise((done) => setTimeout(done, 10));
  }
}

function writeProjectFile(relativePath: string, source: string): void {
  const absolutePath = join(workspace, relativePath);
  mkdirSync(dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, source);
}

function writeFunctionFile(relativePath: string, source: string): void {
  writeProjectFile(join('functions', relativePath), source);
}

function snapshotOf(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return `${path.slice(folder.length)} ${statSync(path).mtimeMs}`;
    })
    .sort();
}

interface RequestOptions {
  host?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}

function sendRequest(port: number, path: string, { host = '127.0.0.1', method = 'GET', headers = {}, body }: RequestOptions = {}): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const clientRequest = httpRequest({ host, port, path, method, headers }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => {
        resolve({
          status: response.statusCode as number,
          body,
          cacheControl: response.headers['cache-control'],
          contentType: response.headers['content-type'],
          location: response.headers.location,
        });
      });
    });
    clientRequest.on('error', reject);
    clientRequest.end(body);
  });
}

beforeEach(() => {
  workspace = mkdtempSync(join(tmpdir(), 'launch-cloud-functions-'));
  startedServers = [];
  loggedLines = [];
  loggedErrors = [];
  exitCodes = [];

  jest.spyOn(console, 'log').mockImplementation((message?: unknown) => {
    loggedLines.push(String(message));
  });
  jest.spyOn(console, 'error').mockImplementation((error?: unknown) => {
    loggedErrors.push(error);
  });
  jest.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    exitCodes.push(code);
    return undefined as never;
  }) as never);

  jest
    .spyOn(CloudFunctions.prototype as never as Record<string, unknown>, 'startServer' as never)
    .mockImplementation(async function (this: CloudFunctions, ...args: unknown[]) {
      const servers = await originalStartServer.apply(this, args);
      startedServers.push(...servers);
      return servers;
    } as never);
});

afterEach(async () => {
  await Promise.all(
    startedServers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  restoreWritable(workspace);
  rmSync(workspace, { recursive: true, force: true });
  jest.restoreAllMocks();
  restorePlatform();
  delete (globalThis as Record<string, unknown>).openStream;
  delete (globalThis as Record<string, unknown>).lateDone;
  delete (globalThis as Record<string, unknown>).bodyRan;
  delete (globalThis as Record<string, unknown>).requestEnded;
  delete (globalThis as Record<string, unknown>).requestClosed;
  delete (globalThis as Record<string, unknown>).lateResult;
  delete (globalThis as Record<string, unknown>).piped;
  delete (globalThis as Record<string, unknown>).hub;
  delete (globalThis as Record<string, unknown>).received;
  delete (globalThis as Record<string, unknown>).iterated;
  delete process.env.LAUNCH_TEST_PAGE;
  delete process.env.LAUNCH_TEST_UPSTREAM;
  delete (globalThis as Record<string, unknown>).fakeSource;
});

function toDataURL(source: string): string {
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
}

describe('loadDataURL', () => {
  it('resolves the module namespace of a data url module', async () => {
    expect((await loadDataURL(toDataURL('export const answer = 42;'))).answer).toBe(42);
  });

  it('exposes a default exported function that can be invoked', async () => {
    const module = await loadDataURL(toDataURL('export default function handler() { return "ok"; }'));

    const handler = module.default;

    expect(typeof handler).toBe('function');
    expect(typeof handler === 'function' && handler()).toBe('ok');
  });

  it('rejects when the data url holds a syntax error', async () => {
    await expect(loadDataURL(toDataURL('export default function ('))).rejects.toMatchObject({ name: 'SyntaxError' });
  });

  it('rejects when the argument is not an importable url', async () => {
    await expect(loadDataURL('not-a-url')).rejects.toMatchObject({ name: 'Error' });
  });
});

describe('CloudFunctions serve directory handling', () => {
  it('rejects when the functions directory is absent', async () => {
    const cloudFunctions = new CloudFunctions(workspace);

    await expect(cloudFunctions.serve(await freePort())).rejects.toMatchObject({
      name: 'FunctionsDirectoryNotFound',
      message: `No functions directory found at "${workspace}".`,
    });
    expect(startedServers).toHaveLength(0);
  });

  it('reports no functions and exits when the directory is empty', async () => {
    mkdirSync(join(workspace, 'functions'));
    const cloudFunctions = new CloudFunctions(workspace);

    await cloudFunctions.serve(await freePort());

    expect(loggedLines).toContain('No cloud functions found.');
    expect(exitCodes).toEqual([]);
    expect(startedServers).toHaveLength(0);
    expect(loggedLines).not.toContain('Cloud functions found:');
  });

  it('ignores proxy edge files and unsupported extensions', async () => {
    writeFunctionFile('[proxy].edge.js', 'export default function proxy() {}');
    writeFunctionFile('notes.txt', 'not a function');
    writeFunctionFile('readme.md', '# not a function');
    const cloudFunctions = new CloudFunctions(workspace);

    await cloudFunctions.serve(await freePort());

    expect(loggedLines).toContain('No cloud functions found.');
    expect(exitCodes).toEqual([]);
    expect(startedServers).toHaveLength(0);
  });

  it('ignores a module whose default export is not a function', async () => {
    writeFunctionFile('constant.js', 'export const value = 1;');
    writeFunctionFile('object-default.js', 'export default { value: 1 };');
    const cloudFunctions = new CloudFunctions(workspace);

    await cloudFunctions.serve(await freePort());

    expect(loggedLines).toContain('No cloud functions found.');
    expect(exitCodes).toEqual([]);
    expect(startedServers).toHaveLength(0);
  });

  it('strips leading parent traversal from the functions directory path', async () => {
    const cloudFunctions = new CloudFunctions('../../absent-project');

    await expect(cloudFunctions.serve(await freePort())).rejects.toMatchObject({
      message: 'No functions directory found at "../../absent-project".',
    });
  });
});

describe('CloudFunctions serve routing', () => {
  it('serves an es module default export on an exact route', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.json({ ok: true }); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/hello');

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    expect(loggedLines).toEqual([
      'Cloud functions found:',
      '  λ /hello',
      '',
      `Serving cloud functions at http://localhost:${port}`,
    ]);
  });

  itReadOnly('serves a function from a read-only project folder without changing it', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.json({ ok: true }); }');
    makeTreeReadOnly(workspace);
    const before = snapshotOf(workspace);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/hello');

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    expect(loggedLines).toContain(`Serving cloud functions at http://localhost:${port}`);
    expect(snapshotOf(workspace)).toEqual(before);
  });

  itReadOnly('answers a throwing function with a 500 and the error on the console from a read-only project folder', async () => {
    writeFunctionFile('boom.js', 'export default function boom() { throw new Error("boom"); }');
    makeTreeReadOnly(workspace);
    const before = snapshotOf(workspace);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/boom');

    expect(response.status).toBe(500);
    expect(response.cacheControl).toBe('no-store');
    expect(loggedErrors).toHaveLength(1);
    expect(loggedErrors[0]).toMatchObject({ message: 'boom' });
    expect(snapshotOf(workspace)).toEqual(before);
  });

  it('prints the port the server actually listens on when asked for port zero', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.send("hi"); }');

    const [server] = (await new CloudFunctions(workspace).serve(0)) as Server[];
    const { port } = server.address() as AddressInfo;

    expect(port).not.toBe(0);
    expect(loggedLines).toContain(`Serving cloud functions at http://localhost:${port}`);
  });

  it('colours the serving url cyan when stdout is a terminal', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.end(); }');
    const port = await freePort();
    const descriptor = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });

    try {
      await new CloudFunctions(workspace).serve(port);
    } finally {
      if (descriptor) {
        Object.defineProperty(process.stdout, 'isTTY', descriptor);
      } else {
        delete (process.stdout as { isTTY?: boolean }).isTTY;
      }
    }

    expect(loggedLines).toContain(`Serving cloud functions at \u001b[36mhttp://localhost:${port}\u001b[39m`);
  });

  it('serves a commonjs default export', async () => {
    writeFunctionFile('legacy.js', 'module.exports = function legacy(request, response) { response.send("legacy"); };');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/legacy');

    expect(response.status).toBe(200);
    expect(response.body).toBe('legacy');
  });

  it('serves a commonjs module that exports its handler as a default property', async () => {
    writeFunctionFile('interop.js', 'exports.default = function interop(request, response) { response.send("interop"); };');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/interop');

    expect(response.status).toBe(200);
    expect(response.body).toBe('interop');
  });

  it('serves a nested dynamic route and passes the path parameter through', async () => {
    writeFunctionFile(
      join('api', 'items', '[id].js'),
      'export default function item(request, response) { response.json({ id: request.params.id }); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/api/items/42');

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ id: '42' });
    expect(loggedLines).toContain('  λ /api/items/:id');
  });

  it('adds path parameters to the query, as deployed functions do', async () => {
    writeFunctionFile(
      join('api', 'items', '[id].js'),
      'export default function item(request, response) { response.json({ query: request.query, params: request.params }); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/api/items/abc?x=1');

    expect(JSON.parse(response.body)).toEqual({ query: { x: '1', id: 'abc' }, params: { id: 'abc' } });
  });

  it('lets a path parameter win over a query value of the same name, as deployed functions do', async () => {
    writeFunctionFile(
      join('api', 'items', '[id].js'),
      'export default function item(request, response) { response.json(request.query); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/api/items/abc?id=zzz');

    expect(JSON.parse(response.body)).toEqual({ id: 'abc' });
  });

  it('keeps the query string flat, as deployed functions do', async () => {
    writeFunctionFile('query.js', 'export default function query(request, response) { response.json(request.query); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/query?a[b]=1&list=1&list=2');

    expect(JSON.parse(response.body)).toEqual({ 'a[b]': '1', list: ['1', '2'] });
  });

  it('answers a post request on an exact route', async () => {
    writeFunctionFile('echo.js', 'export default function echo(request, response) { response.json({ method: request.method }); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/echo', { method: 'POST' });

    expect(JSON.parse(response.body)).toEqual({ method: 'POST' });
  });

  it('parses the cookie header into request.cookies', async () => {
    writeFunctionFile('cookies.js', 'export default function cookies(request, response) { response.json(request.cookies); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/cookies', { headers: { cookie: 'sid=abc; theme=dark%20mode' } });

    expect(JSON.parse(response.body)).toEqual({ sid: 'abc', theme: 'dark mode' });
  });

  it('gives request.cookies an empty object when no cookie header is sent', async () => {
    writeFunctionFile('cookies.js', 'export default function cookies(request, response) { response.json(request.cookies); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/cookies');

    expect(JSON.parse(response.body)).toEqual({});
  });

  it.each([
    ['application/json', '{"name":"launch","tags":["a","b"]}'],
    ['application/x-www-form-urlencoded', 'name=launch&tags=a&tags=b'],
  ])('hands a %s body to the handler as a parsed object', async (contentType, body) => {
    writeFunctionFile('body.js', 'export default function body(request, response) { response.json({ body: request.body }); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/body', { method: 'POST', headers: { 'content-type': contentType }, body });

    expect(JSON.parse(response.body)).toEqual({ body: { name: 'launch', tags: ['a', 'b'] } });
  });

  it('keeps an urlencoded form flat, as deployed functions do', async () => {
    writeFunctionFile('body.js', 'export default function body(request, response) { response.json({ body: request.body }); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/body', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'a[b]=1&c=2&list=1&list=2',
    });

    expect(JSON.parse(response.body)).toEqual({ body: { 'a[b]': '1', c: '2', list: ['1', '2'] } });
  });

  it.each(['text/plain', 'application/octet-stream'])(
    'hands a %s body over the 100kb parser default to the handler, as Lambda allows',
    async (contentType) => {
      writeFunctionFile('size.js', 'export default function size(request, response) { response.json({ length: request.body.length }); }');
      const body = 'a'.repeat(200 * 1024);
      const port = await freePort();

      await new CloudFunctions(workspace).serve(port);
      const response = await sendRequest(port, '/size', { method: 'POST', headers: { 'content-type': contentType }, body });

      expect(response.status).toBe(200);
      expect(JSON.parse(response.body)).toEqual({ length: body.length });
    },
  );

  it.each([
    ['application/json', (data: string) => JSON.stringify({ data })],
    ['application/x-www-form-urlencoded', (data: string) => `data=${data}`],
  ])('hands a %s body over the 100kb parser default to the handler parsed, as Lambda allows', async (contentType, encode) => {
    writeFunctionFile('size.js', 'export default function size(request, response) { response.json({ length: request.body.data.length }); }');
    const data = 'a'.repeat(200 * 1024);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/size', {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: encode(data),
    });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ length: data.length });
  });

  it.each([
    ['a GET', { method: 'GET' }],
    ['an empty JSON POST', { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '0' } }],
    ['an empty chunked JSON POST', { method: 'POST', headers: { 'content-type': 'application/json', 'transfer-encoding': 'chunked' } }],
  ])('hands the handler an undefined body for %s with no body, as deployed functions do', async (_label, options) => {
    writeFunctionFile('body.js', 'export default function body(request, response) { response.json({ type: typeof request.body }); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/body', options);

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ type: 'undefined' });
  });

  it('hands the handler an undefined body for a content type deployed functions do not parse', async () => {
    writeFunctionFile('body.js', 'export default function body(request, response) { response.json({ type: typeof request.body }); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/body', { method: 'POST', headers: { 'content-type': 'application/xml' }, body: '<a/>' });

    expect(JSON.parse(response.body)).toEqual({ type: 'undefined' });
  });

  it.each([
    ['application/json', '{"event":"push"}', { event: 'push' }],
    ['text/plain', 'hello', 'hello'],
  ])('keeps a %s body in the request stream as well as in request.body, as deployed functions do', async (contentType, body, parsed) => {
    writeFunctionFile(
      'raw.js',
      [
        'export default async function raw(request, response) {',
        '  const chunks = [];',
        '  for await (const chunk of request) { chunks.push(chunk); }',
        '  response.json({ raw: Buffer.concat(chunks).toString(), body: request.body });',
        '}',
      ].join('\n'),
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/raw', { method: 'POST', headers: { 'content-type': contentType }, body });

    expect(JSON.parse(response.body)).toEqual({ raw: body, body: parsed });
  });

  it('lets a handler that waits for the end event read a text/plain body instead of hanging', async () => {
    writeFunctionFile(
      'events.js',
      [
        'export default async function events(request, response) {',
        '  let bytes = 0;',
        '  await new Promise((resolve, reject) => {',
        '    request.on("data", (chunk) => { bytes += chunk.length; });',
        '    request.on("end", resolve);',
        '    request.on("error", reject);',
        '  });',
        '  response.json({ bytes });',
        '}',
      ].join('\n'),
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/events', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hello' });

    expect(JSON.parse(response.body)).toEqual({ bytes: 5 });
  }, 4000);

  it('hands the handler an undefined body for an empty chunked JSON body whose end arrives after its headers', async () => {
    writeFunctionFile('body.js', 'export default function body(request, response) { response.json({ type: typeof request.body }); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const socket = connect(port, '127.0.0.1');
    const answer = new Promise<string>((resolve) => {
      let raw = '';
      socket.on('data', (chunk) => {
        raw += chunk;
      });
      socket.on('end', () => resolve(raw));
    });
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    socket.write('POST /body HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n');
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.write('0\r\n\r\n');
    const raw = await answer;

    expect(raw.split('\r\n')[0]).toBe('HTTP/1.1 200 OK');
    expect(raw.split('\r\n\r\n')[1]).toBe('{"type":"undefined"}');
  });

  it('lets a handler that waits for the end event answer an empty chunked body of a type serve does not parse', async () => {
    writeFunctionFile(
      'events.js',
      [
        'export default async function events(request, response) {',
        '  let bytes = 0;',
        '  await new Promise((resolve, reject) => {',
        '    request.on("data", (chunk) => { bytes += chunk.length; });',
        '    request.on("end", resolve);',
        '    request.on("error", reject);',
        '  });',
        '  response.json({ bytes, type: typeof request.body });',
        '}',
      ].join('\n'),
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/events', {
      method: 'POST',
      headers: { 'content-type': 'application/xml', 'transfer-encoding': 'chunked' },
    });

    expect(JSON.parse(response.body)).toEqual({ bytes: 0, type: 'undefined' });
  }, 4000);

  it('ends and closes a request whose large body the handler leaves unread once its response is sent on a keep-alive connection, as Node does', async () => {
    writeFunctionFile(
      'unread.js',
      [
        'export default function unread(request, response) {',
        '  request.on("end", () => { globalThis.requestEnded = true; });',
        '  request.on("close", () => { globalThis.requestClosed = true; });',
        '  response.send("ok");',
        '}',
      ].join('\n'),
    );
    const port = await freePort();

    const agent = new Agent({ keepAlive: true, maxSockets: 1 });

    try {
      await new CloudFunctions(workspace).serve(port);
      const body = await new Promise<string>((resolve, reject) => {
        httpRequest(
          { host: '127.0.0.1', port, path: '/unread', method: 'POST', agent, headers: { 'content-type': 'text/plain', 'content-length': String(1024 * 1024) } },
          (response) => {
            let text = '';
            response.setEncoding('utf8');
            response.on('data', (chunk) => {
              text += chunk;
            });
            response.on('end', () => resolve(text));
          },
        )
          .on('error', reject)
          .end(Buffer.alloc(1024 * 1024, 'a'));
      });
      await eventually(() => (globalThis as Record<string, unknown>).requestClosed === true);

      expect(body).toBe('ok');
      expect((globalThis as Record<string, unknown>).requestEnded).toBe(true);
      expect((globalThis as Record<string, unknown>).requestClosed).toBe(true);
    } finally {
      agent.destroy();
    }
  });

  it('answers the next request on a keep-alive connection when the handler leaves the body unread', async () => {
    writeFunctionFile('ignore.js', 'export default function ignore(request, response) { response.send("ignored"); }');
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const send = (path: string, body?: Buffer): Promise<string> =>
      new Promise((resolve, reject) => {
        const headers = body ? { 'content-type': 'text/plain', 'content-length': String(body.length) } : {};
        httpRequest({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET', agent, headers }, (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            text += chunk;
          });
          response.on('end', () => resolve(text));
        })
          .on('error', reject)
          .end(body);
      });

    try {
      await new CloudFunctions(workspace).serve(port);

      expect(await send('/ignore', Buffer.alloc(1024 * 1024, 'a'))).toBe('ignored');
      expect(await Promise.race([send('/next'), new Promise<string>((resolve) => setTimeout(() => resolve('no answer'), 1500))])).toBe('alive');
    } finally {
      agent.destroy();
    }
  });

  it('hands a text/plain body to the handler as the raw string', async () => {
    writeFunctionFile('body.js', 'export default function body(request, response) { response.json({ body: request.body }); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/body', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'raw text',
    });

    expect(JSON.parse(response.body)).toEqual({ body: 'raw text' });
  });

  it('hands an application/octet-stream body to the handler as a buffer', async () => {
    writeFunctionFile(
      'binary.js',
      [
        'export default function binary(request, response) {',
        '  response.json({ isBuffer: Buffer.isBuffer(request.body), text: String(request.body) });',
        '}',
      ].join('\n'),
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/binary', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: 'binary data',
    });

    expect(JSON.parse(response.body)).toEqual({ isBuffer: true, text: 'binary data' });
  });

  it('warns about an import from outside the functions directory and still serves the function', async () => {
    writeProjectFile(join('shared', 'util.js'), 'export const greeting = "shared";');
    writeFunctionFile(
      join('api', 'x.js'),
      'import { greeting } from "../../shared/util.js"; export default function x(request, response) { response.send(greeting); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/api/x');

    expect(response.body).toBe('shared');
    expect(loggedLines).toContain(
      'warn: functions/api/x.js imports shared/util.js, which is outside functions/ and will not be available when deployed.',
    );
  });

  it('warns once, naming the shared helper that imports the outside file rather than each function using it', async () => {
    writeProjectFile('config.js', 'export const region = "na";');
    writeFunctionFile(join('lib', 'db.js'), 'import { region } from "../../config.js"; export const db = `db-${region}`;');
    writeFunctionFile('a.js', 'import { db } from "./lib/db.js"; export default function a(request, response) { response.send(db); }');
    writeFunctionFile('b.js', 'import { db } from "./lib/db.js"; export default function b(request, response) { response.send(db); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect(loggedLines).toEqual([
      'warn: functions/lib/db.js imports config.js, which is outside functions/ and will not be available when deployed.',
      'Cloud functions found:',
      '  λ /a',
      '  λ /b',
      '',
      `Serving cloud functions at http://localhost:${port}`,
    ]);
  });

  it('names the function, not an outside file, for an outside file reached through another outside file', async () => {
    writeProjectFile('config.js', 'export const region = "na";');
    writeProjectFile('other.js', 'import { region } from "./config.js"; export const label = `other-${region}`;');
    writeFunctionFile('a.js', 'import { label } from "../other.js"; export default function a(request, response) { response.send(label); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect(loggedLines).toEqual([
      'warn: functions/a.js imports other.js, which is outside functions/ and will not be available when deployed.',
      'warn: functions/a.js imports config.js, which is outside functions/ and will not be available when deployed.',
      'Cloud functions found:',
      '  λ /a',
      '',
      `Serving cloud functions at http://localhost:${port}`,
    ]);
  });

  it('warns about an outside file reached through a dynamic import', async () => {
    writeProjectFile('config.js', 'export const region = "na";');
    writeFunctionFile(
      'dyn.js',
      'export default async function dyn(request, response) { const { region } = await import("../config.js"); response.send(region); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect(loggedLines).toEqual([
      'warn: functions/dyn.js imports config.js, which is outside functions/ and will not be available when deployed.',
      'Cloud functions found:',
      '  λ /dyn',
      '',
      `Serving cloud functions at http://localhost:${port}`,
    ]);
  });

  it('names the commonjs function, not the bundler proxy, when it requires an outside es module', async () => {
    writeProjectFile('config.js', 'export const region = "na";');
    writeFunctionFile(
      'cjs.js',
      'const { region } = require("../config.js"); module.exports = function cjs(request, response) { response.send(region); };',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect(loggedLines).toEqual([
      'warn: functions/cjs.js imports config.js, which is outside functions/ and will not be available when deployed.',
      'Cloud functions found:',
      '  λ /cjs',
      '',
      `Serving cloud functions at http://localhost:${port}`,
    ]);
  });

  it('does not warn about a file in a functions subfolder whose name starts with two dots', async () => {
    writeFunctionFile(join('..shared', 'util.js'), 'export const greeting = "inside";');
    writeFunctionFile(
      'dots.js',
      'import { greeting } from "./..shared/util.js"; export default function dots(request, response) { response.send(greeting); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/dots');

    expect(response.body).toBe('inside');
    expect(loggedLines).toEqual([
      'Cloud functions found:',
      '  λ /dots',
      '',
      `Serving cloud functions at http://localhost:${port}`,
    ]);
  });

  it('does not warn about a package imported from node_modules', async () => {
    writeProjectFile(join('node_modules', 'fake-pkg', 'package.json'), '{"name":"fake-pkg","main":"index.js"}');
    writeProjectFile(join('node_modules', 'fake-pkg', 'index.js'), 'module.exports = { greeting: "from package" };');
    writeFunctionFile(
      'pkg.js',
      'import pkg from "fake-pkg"; export default function usesPkg(request, response) { response.send(pkg.greeting); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/pkg');

    expect(response.body).toBe('from package');
    expect(loggedLines).toEqual([
      'Cloud functions found:',
      '  λ /pkg',
      '',
      `Serving cloud functions at http://localhost:${port}`,
    ]);
  });

  it('answers an empty 404 for a path no function claims, as deployed functions do', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.send("hi"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/absent');

    expect(response.status).toBe(404);
    expect(response.body).toBe('');
  });

  it('matches a route only in its exact case, as deployed functions do', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.send("hi"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect((await sendRequest(port, '/Hello')).status).toBe(404);
    expect((await sendRequest(port, '/hello')).status).toBe(200);
  });

  it('does not match a route with a trailing slash, as deployed functions do', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.send("hi"); }');
    writeFunctionFile(join('items', '[id].js'), 'export default function item(request, response) { response.send(request.params.id); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect((await sendRequest(port, '/hello/')).status).toBe(404);
    expect((await sendRequest(port, '/items/42/')).status).toBe(404);
    expect((await sendRequest(port, '/items/42')).status).toBe(200);
  });

  it('defaults cache-control to no-store and keeps a header the handler set', async () => {
    writeFunctionFile('plain.js', 'export default function plain(request, response) { response.send("plain"); }');
    writeFunctionFile(
      'cached.js',
      'export default function cached(request, response) { response.setHeader("cache-control", "max-age=60"); response.send("cached"); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect((await sendRequest(port, '/plain')).cacheControl).toBe('no-store');
    expect((await sendRequest(port, '/cached')).cacheControl).toBe('max-age=60');
  });

  it('sends a number given to res.send as JSON with the current status, as deployed functions do', async () => {
    writeFunctionFile('count.js', 'export default function count(request, response) { response.send(42); }');
    writeFunctionFile('zero.js', 'export default function zero(request, response) { response.send(0); }');
    writeFunctionFile('teapot.js', 'export default function teapot(request, response) { response.status(201).send(418); }');
    writeFunctionFile('nan.js', 'export default function nan(request, response) { response.send(Number.NaN); }');
    writeFunctionFile(
      'typed.js',
      'export default function typed(request, response) { response.setHeader("content-type", "text/plain"); response.send(7); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const count = await sendRequest(port, '/count');
    const zero = await sendRequest(port, '/zero');
    const teapot = await sendRequest(port, '/teapot');
    const nan = await sendRequest(port, '/nan');
    const typed = await sendRequest(port, '/typed');

    expect(count).toMatchObject({ status: 200, body: '42', contentType: 'application/json; charset=utf-8' });
    expect(zero).toMatchObject({ status: 200, body: '0', contentType: 'application/json; charset=utf-8' });
    expect(teapot).toMatchObject({ status: 201, body: '418', contentType: 'application/json; charset=utf-8' });
    expect(nan).toMatchObject({ status: 200, body: 'null', contentType: 'application/json; charset=utf-8' });
    expect(typed).toMatchObject({ status: 200, body: '7', contentType: 'text/plain; charset=utf-8' });
    expect(loggedErrors).toEqual([]);
  });

  it('ignores a second argument to res.send, as deployed functions do', async () => {
    writeFunctionFile('missing.js', 'export default function missing(request, response) { response.send(404, "Not here"); }');
    writeFunctionFile('gone.js', 'export default function gone(request, response) { response.send("gone", 410); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const missing = await sendRequest(port, '/missing');
    const gone = await sendRequest(port, '/gone');

    expect(missing).toMatchObject({ status: 200, body: '404', contentType: 'application/json; charset=utf-8' });
    expect(gone).toMatchObject({ status: 200, body: 'gone', contentType: 'text/html; charset=utf-8' });
    expect(loggedErrors).toEqual([]);
  });

  it('ignores a second argument to res.json and keeps the current status, as deployed functions do', async () => {
    writeFunctionFile('missing.js', 'export default function missing(request, response) { response.json(404, { error: "missing" }); }');
    writeFunctionFile('failed.js', 'export default function failed(request, response) { response.json({ ok: false }, 500); }');
    writeFunctionFile(
      'created.js',
      'export default function created(request, response) { response.status(201).json({ id: "a1" }); }',
    );
    writeFunctionFile(
      'plain.js',
      'export default function plain(request, response) { response.type("text/plain").json({ a: 1 }); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const missing = await sendRequest(port, '/missing');
    const failed = await sendRequest(port, '/failed');
    const created = await sendRequest(port, '/created');
    const plain = await sendRequest(port, '/plain');

    expect(missing).toMatchObject({ status: 200, body: '404', contentType: 'application/json; charset=utf-8' });
    expect(failed).toMatchObject({ status: 200, body: '{"ok":false}', contentType: 'application/json; charset=utf-8' });
    expect(created).toMatchObject({ status: 201, body: '{"id":"a1"}', contentType: 'application/json; charset=utf-8' });
    expect(plain).toMatchObject({ status: 200, body: '{"a":1}', contentType: 'text/plain; charset=utf-8' });
    expect(loggedErrors).toEqual([]);
  });

  it('ends a response the handler leaves open as soon as the handler finishes, keeping its status and headers, as deployed functions do', async () => {
    writeFunctionFile(
      'open.js',
      'export default function open(request, response) { response.statusCode = 201; response.setHeader("cache-control", "max-age=5"); }',
    );
    writeFunctionFile('bare.js', 'export default function bare() {}');
    writeFunctionFile(
      'awaited.js',
      'export default async function awaited(request, response) { await new Promise((done) => setTimeout(done, 20)); response.statusCode = 202; }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const open = await sendRequest(port, '/open');
    const bare = await sendRequest(port, '/bare');
    const awaited = await sendRequest(port, '/awaited');

    expect(open).toMatchObject({ status: 201, body: '', cacheControl: 'max-age=5', contentType: undefined });
    expect(bare).toMatchObject({ status: 200, body: '', cacheControl: 'no-store', contentType: undefined });
    expect(awaited).toMatchObject({ status: 202, body: '' });
    expect(loggedErrors).toEqual([]);
  }, 4000);

  it.each([
    ['send', 'response.status(500).send("late")'],
    ['json', 'response.json({ late: true })'],
    ['end', 'response.end("late")'],
    ['write', 'response.write("late")'],
    ['writeHead', 'response.writeHead(500)'],
    ['setHeader', 'response.setHeader("x-late", "yes")'],
    ['redirect', 'response.redirect("/elsewhere")'],
    ['sendStatus', 'response.sendStatus(204)'],
    ['send with a 205 status', 'response.status(205).send()'],
    ['removeHeader', 'response.removeHeader("x-late")'],
    ['appendHeader', 'response.appendHeader("x-late", "yes")'],
    ['setHeaders', 'response.setHeaders(new Map([["x-late", "yes"]]))'],
    ['sendFile', 'response.sendFile(process.env.LAUNCH_TEST_PAGE)'],
    ['download', 'response.download(process.env.LAUNCH_TEST_PAGE)'],
    ['sendfile', 'response.sendfile(process.env.LAUNCH_TEST_PAGE)'],
  ])('ignores a late %s after the handler finished, warns once, and keeps serving, where deployed functions have already answered', async (_method, lateCall) => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'late.js',
      `export default function late(request, response) { setTimeout(() => { ${lateCall}; ${lateCall}; globalThis.lateDone = true; }, 50); }`,
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send(String(globalThis.lateDone)); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const late = await sendRequest(port, '/late?from=table');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    const next = await sendRequest(port, '/next');

    expect(late).toMatchObject({ status: 200, body: '' });
    expect(next).toMatchObject({ status: 200, body: 'true' });
    expect(loggedLines.filter((line) => line.startsWith('warn: /late'))).toEqual([
      'warn: /late?from=table changed its response after it had been ended. The change was ignored; deployed AWS functions end the response when the handler returns.',
    ]);
    expect(loggedErrors).toEqual([]);
  }, 4000);

  it('leaves a response the handler has started streaming open for the handler to end, as deployed functions do', async () => {
    writeFunctionFile(
      'stream.js',
      'export default function stream(request, response) { response.write("part"); globalThis.openStream = response; }',
    );
    writeFunctionFile(
      'finish.js',
      'export default function finish(request, response) { globalThis.openStream.end("ial"); response.send("done"); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const stream = sendRequest(port, '/stream');
    await eventually(() => (globalThis as Record<string, unknown>).openStream !== undefined);
    const finish = await sendRequest(port, '/finish');

    expect(await stream).toMatchObject({ status: 200, body: 'partial' });
    expect(finish).toMatchObject({ status: 200, body: 'done' });
    expect(loggedErrors).toEqual([]);
  }, 4000);

  it.each([
    ['sendFile', 'response.sendFile(process.env.LAUNCH_TEST_PAGE)'],
    ['download', 'response.download(process.env.LAUNCH_TEST_PAGE)'],
    ['sendfile', 'response.sendfile(process.env.LAUNCH_TEST_PAGE)'],
  ])('lets a file the handler starts sending with res.%s finish after the handler returns', async (_method, call) => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile('file.js', `export default function file(request, response) { ${call}; }`);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const file = await sendRequest(port, '/file');

    expect(file).toMatchObject({ status: 200, body: '<p>page</p>' });
    expect(loggedLines.filter((line) => line.startsWith('warn:'))).toEqual([]);
    expect(loggedErrors).toEqual([]);
  }, 4000);

  it('ignores a late change after a file send without a callback has finished, warns once, and keeps serving', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'file.js',
      'export default function file(request, response) { response.sendFile(process.env.LAUNCH_TEST_PAGE); response.on("finish", () => setImmediate(() => { response.setHeader("x-late", "yes"); globalThis.lateDone = true; })); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const file = await sendRequest(port, '/file');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    const next = await sendRequest(port, '/next');

    expect(file).toMatchObject({ status: 200, body: '<p>page</p>' });
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect(loggedLines.filter((line) => line.startsWith('warn: /file'))).toEqual([
      'warn: /file changed its response after it had been ended. The change was ignored; deployed AWS functions end the response when the handler returns.',
    ]);
  }, 4000);

  it('closes a stream piped into a response it ends for the handler, so serve does not keep it open', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'piped.js',
      'import { createReadStream } from "node:fs"; export default function piped(request, response) { globalThis.piped = createReadStream(process.env.LAUNCH_TEST_PAGE); globalThis.piped.pipe(response); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const piped = await sendRequest(port, '/piped');
    const source = (globalThis as Record<string, unknown>).piped as { destroyed: boolean };
    await eventually(() => source.destroyed);

    expect(piped).toMatchObject({ status: 200, body: '' });
    expect(source.destroyed).toBe(true);
  }, 4000);

  it('ignores a change made in the same tick right after the handler ended the response, warns once, and keeps serving', async () => {
    writeFunctionFile(
      'sameTick.js',
      'export default function sameTick(request, response) { response.end("a"); response.write("b"); response.end("c"); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const sameTick = await sendRequest(port, '/sameTick');
    const next = await sendRequest(port, '/next');

    expect(sameTick).toMatchObject({ status: 200, body: 'a' });
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect(loggedLines.filter((line) => line.startsWith('warn: /sameTick'))).toEqual([
      'warn: /sameTick changed its response after it had been ended. The change was ignored; deployed AWS functions end the response when the handler returns.',
    ]);
    expect(loggedErrors).toEqual([]);
  }, 4000);

  it('answers 500 and keeps serving when the response it ends for the handler has an invalid status', async () => {
    writeFunctionFile('invalid.js', 'export default function invalid(request, response) { response.status(Number("abc")); }');
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const invalid = await sendRequest(port, '/invalid');
    const next = await sendRequest(port, '/next');

    expect(invalid).toMatchObject({ status: 500, body: '' });
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect(loggedErrors).toHaveLength(1);
    expect((loggedErrors[0] as NodeJS.ErrnoException).code).toBe('ERR_HTTP_INVALID_STATUS_CODE');
  }, 4000);

  it('logs an error thrown after the handler already answered without a 500 or a late-change warning', async () => {
    writeFunctionFile(
      'answered.js',
      'export default async function answered(request, response) { response.send("ok"); await new Promise((done) => setTimeout(done, 10)); throw new Error("boom"); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const answered = await sendRequest(port, '/answered');
    await eventually(() => loggedErrors.length > 0);

    expect(answered).toMatchObject({ status: 200, body: 'ok' });
    expect(loggedLines.filter((line) => line.startsWith('warn:'))).toEqual([]);
    expect(loggedErrors).toHaveLength(1);
    expect((loggedErrors[0] as Error).message).toBe('boom');
  }, 4000);

  it('releases a file stream piped into a response after it was ended, and leaves a stream that still feeds another destination flowing', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'latePipe.js',
      'import { createReadStream } from "node:fs"; export default function latePipe(request, response) { setTimeout(() => { globalThis.piped = createReadStream(process.env.LAUNCH_TEST_PAGE); globalThis.piped.pipe(response); globalThis.lateDone = true; }, 20); }',
    );
    writeFunctionFile(
      'hub.js',
      'import { PassThrough, Writable } from "node:stream"; globalThis.received = globalThis.received ?? []; globalThis.hub = globalThis.hub ?? new PassThrough(); if (globalThis.hub.listenerCount("data") === 0) { globalThis.hub.pipe(new Writable({ write(chunk, encoding, done) { globalThis.received.push(String(chunk)); done(); } })); } export default function hub(request, response) { setTimeout(() => globalThis.hub.pipe(response), 20); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const latePipe = await sendRequest(port, '/latePipe');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    const source = (globalThis as Record<string, unknown>).piped as { destroyed: boolean };
    await eventually(() => source.destroyed);
    const hub = await sendRequest(port, '/hub');
    await new Promise((done) => setTimeout(done, 50));
    const hubStream = (globalThis as Record<string, unknown>).hub as { destroyed: boolean; write: (chunk: string) => void };
    hubStream.write('after');
    await eventually(() => ((globalThis as Record<string, unknown>).received as string[]).includes('after'));

    expect(latePipe).toMatchObject({ status: 200, body: '' });
    expect(source.destroyed).toBe(true);
    expect(hub).toMatchObject({ status: 200, body: '' });
    expect(hubStream.destroyed).toBe(false);
  }, 4000);

  it('leaves a released stream that nothing reads paused for the function, and spares one that still feeds another destination', async () => {
    writeFunctionFile(
      'proxy.js',
      'import { PassThrough } from "node:stream"; export default function proxy(request, response) { globalThis.piped = new PassThrough(); globalThis.piped.pipe(response); }',
    );
    writeFunctionFile('shared.js', 'import { PassThrough, Writable } from "node:stream"; globalThis.received = globalThis.received ?? []; globalThis.hub = globalThis.hub ?? new PassThrough(); if (globalThis.hub.listenerCount("data") === 0) { globalThis.hub.pipe(new Writable({ write(chunk, encoding, done) { globalThis.received.push(String(chunk)); done(); } })); } export default function shared(request, response) { globalThis.hub.pipe(response); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const proxy = await sendRequest(port, '/proxy');
    const shared = await sendRequest(port, '/shared');
    const upstream = (globalThis as Record<string, unknown>).piped as { destroyed: boolean };
    const hubStream = (globalThis as Record<string, unknown>).hub as { destroyed: boolean; write: (chunk: string) => void };
    hubStream.write('after');
    await eventually(() => ((globalThis as Record<string, unknown>).received as string[]).includes('after'));

    await new Promise((done) => setTimeout(done, 50));
    (upstream as unknown as { write: (chunk: string) => void }).write('kept');

    expect(proxy).toMatchObject({ status: 200, body: '' });
    expect(upstream.destroyed).toBe(false);
    expect((upstream as unknown as { readableFlowing: boolean | null }).readableFlowing).toBe(false);
    expect((upstream as unknown as { readableLength: number }).readableLength).toBe(4);
    expect(shared).toMatchObject({ status: 200, body: '' });
    expect(hubStream.destroyed).toBe(false);
  }, 4000);

  it('keeps serving when the handler pipes a legacy stream, a non-core stream or a stream-like object into its response', async () => {
    writeFunctionFile(
      'legacy.js',
      'import { Stream } from "node:stream"; export default function legacy(request, response) { new Stream().pipe(response); response.end("legacy"); }',
    );
    writeFunctionFile(
      'modernish.js',
      'import { Stream } from "node:stream"; export default function modernish(request, response) { const source = new Stream(); source.unpipe = () => source; source.resume = () => { globalThis.lateResult = "resumed"; }; source.on("data", () => {}); source.pipe(response); response.end("v3"); }',
    );
    writeFunctionFile(
      'foreign.js',
      'export default function foreign(request, response) { response.emit("pipe", { unpipe() {} }); response.emit("pipe", { unpipe() {}, listenerCount(event) { return event === "data" ? 1 : 0; } }); response.end("foreign"); }',
    );
    writeFunctionFile(
      'lateForeign.js',
      'export default function lateForeign(request, response) { response.end("late"); setTimeout(() => { response.emit("pipe", { unpipe() {} }); response.emit("pipe", { unpipe() {}, once(event, listener) { listener(); }, removeListener() {} }); response.emit("pipe", { unpipe() {}, once(event, listener) { listener(); }, removeListener() {}, listenerCount() { return 0; } }); response.emit("pipe", { unpipe() {}, once(event, listener) { listener(); }, removeListener() {}, pause() {} }); response.emit("pipe", { unpipe() {}, pause() {} }); response.emit("pipe", { unpipe() {}, readableFlowing: false, once() {}, pause() {} }); globalThis.fakeSource = { unpipe() {}, readableFlowing: false, pause() {}, once(event, listener) { this.listener = listener; }, removeListener(event, listener) { if (this.listener === listener) { this.listener = undefined; } } }; response.emit("pipe", globalThis.fakeSource); globalThis.lateDone = true; }, 20); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const lateForeign = await sendRequest(port, '/lateForeign');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    const legacy = await sendRequest(port, '/legacy');
    const modernish = await sendRequest(port, '/modernish');
    const foreign = await sendRequest(port, '/foreign');
    await new Promise((done) => setTimeout(done, 20));
    const next = await sendRequest(port, '/next');

    expect(legacy).toMatchObject({ status: 200, body: 'legacy' });
    expect(modernish).toMatchObject({ status: 200, body: 'v3' });
    expect((globalThis as Record<string, unknown>).lateResult).toBeUndefined();
    expect(foreign).toMatchObject({ status: 200, body: 'foreign' });
    expect(lateForeign).toMatchObject({ status: 200, body: 'late' });
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect(loggedErrors).toEqual([]);
  }, 4000);

  it('lets a file stream piped late into an ended response keep feeding another destination or reader', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'tee.js',
      'import { createReadStream } from "node:fs"; import { Writable } from "node:stream"; export default function tee(request, response) { setTimeout(() => { globalThis.received = []; const file = createReadStream(process.env.LAUNCH_TEST_PAGE); file.pipe(response); file.pipe(new Writable({ write(chunk, encoding, done) { globalThis.received.push(String(chunk)); done(); } })); }, 20); }',
    );
    writeFunctionFile(
      'reader.js',
      'import { createReadStream } from "node:fs"; export default function reader(request, response) { setTimeout(() => { globalThis.lateResult = []; const file = createReadStream(process.env.LAUNCH_TEST_PAGE); file.on("data", (chunk) => globalThis.lateResult.push(String(chunk))); file.pipe(response); }, 20); }',
    );
    writeFunctionFile(
      'iterator.js',
      'import { createReadStream } from "node:fs"; export default function iterator(request, response) { setTimeout(async () => { globalThis.iterated = []; const file = createReadStream(process.env.LAUNCH_TEST_PAGE); file.pipe(response); try { for await (const chunk of file) { globalThis.iterated.push(String(chunk)); } } catch { globalThis.iterated.push("destroyed"); } globalThis.lateDone = true; }, 20); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    await sendRequest(port, '/tee');
    await eventually(() => ((globalThis as Record<string, unknown>).received as string[] | undefined)?.join('') === '<p>page</p>');
    await sendRequest(port, '/reader');
    await eventually(() => ((globalThis as Record<string, unknown>).lateResult as string[] | undefined)?.join('') === '<p>page</p>');

    await sendRequest(port, '/iterator');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);

    expect(((globalThis as Record<string, unknown>).received as string[]).join('')).toBe('<p>page</p>');
    expect(((globalThis as Record<string, unknown>).lateResult as string[]).join('')).toBe('<p>page</p>');
    expect(((globalThis as Record<string, unknown>).iterated as string[]).join('')).toBe('<p>page</p>');
  }, 4000);

  it('lets a file stream with a side reader finish and close once its response closes', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'sideReader.js',
      'import { createReadStream } from "node:fs"; export default function sideReader(request, response) { globalThis.lateResult = []; globalThis.piped = createReadStream(process.env.LAUNCH_TEST_PAGE); globalThis.piped.on("data", (chunk) => globalThis.lateResult.push(String(chunk))); globalThis.piped.pipe(response); response.end("done"); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const sideReader = await sendRequest(port, '/sideReader');
    const source = (globalThis as Record<string, unknown>).piped as { destroyed: boolean };
    await eventually(() => source.destroyed);

    expect(sideReader).toMatchObject({ status: 200, body: 'done' });
    expect(((globalThis as Record<string, unknown>).lateResult as string[]).join('')).toBe('<p>page</p>');
    expect(source.destroyed).toBe(true);
  }, 4000);

  it('leaves a stream piped into an already-ended response paused, as on close', async () => {
    writeFunctionFile(
      'lateQueue.js',
      'import { PassThrough } from "node:stream"; export default function lateQueue(request, response) { response.end("done"); setTimeout(() => { globalThis.piped = new PassThrough(); globalThis.piped.pipe(response); globalThis.lateDone = true; }, 20); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const lateQueue = await sendRequest(port, '/lateQueue');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    await new Promise((done) => setTimeout(done, 20));
    const queue = (globalThis as Record<string, unknown>).piped as { readableFlowing: boolean | null; readableLength: number; write: (chunk: string) => void };
    queue.write('kept');

    expect(lateQueue).toMatchObject({ status: 200, body: 'done' });
    expect(queue.readableFlowing).toBe(false);
    expect(queue.readableLength).toBe(4);
  }, 4000);

  it('releases a stream piped into an already-ended response at once, so a shared hub writes nothing to it, and re-pauses an endless one', async () => {
    writeFunctionFile(
      'lateHub.js',
      'import { PassThrough, Writable } from "node:stream"; export default function lateHub(request, response) { response.end("done"); setTimeout(() => { globalThis.received = []; globalThis.hub = new PassThrough(); globalThis.hub.pipe(new Writable({ write(chunk, encoding, done) { globalThis.received.push(String(chunk)); done(); } })); globalThis.hub.pipe(response); globalThis.hub.write("x"); globalThis.lateDone = true; }, 20); }',
    );
    writeFunctionFile(
      'lateEndless.js',
      'import { Readable } from "node:stream"; export default function lateEndless(request, response) { response.end("done"); setTimeout(() => { globalThis.lateResult = 0; globalThis.piped = new Readable({ read() { globalThis.lateResult += 1; this.push(globalThis.lateResult > 10000 ? null : Buffer.alloc(1024)); } }); globalThis.piped.pipe(response); }, 20); }',
    );
    writeFunctionFile(
      'lateFlowing.js',
      'import { PassThrough, Writable } from "node:stream"; export default function lateFlowing(request, response) { response.end("done"); const sink = new Writable({ write(chunk, encoding, done) { done(); } }); globalThis.openStream = new PassThrough(); globalThis.openStream.pipe(sink); setTimeout(() => { globalThis.openStream.pipe(response); setTimeout(() => { globalThis.openStream.unpipe(sink); globalThis.openStream.resume(); globalThis.lateDone = true; }, 30); }, 20); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    await sendRequest(port, '/lateFlowing');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    await new Promise((done) => setTimeout(done, 10));
    const ownResume = ((globalThis as Record<string, unknown>).openStream as { readableFlowing: boolean | null }).readableFlowing;
    await sendRequest(port, '/lateHub');
    await eventually(() => ((globalThis as Record<string, unknown>).received as string[] | undefined)?.includes('x') === true);
    await new Promise((done) => setTimeout(done, 20));
    ((globalThis as Record<string, unknown>).hub as { write: (chunk: string) => void }).write('y');
    await eventually(() => ((globalThis as Record<string, unknown>).received as string[]).includes('y'));
    await sendRequest(port, '/lateEndless');
    await new Promise((done) => setTimeout(done, 80));
    const next = await sendRequest(port, '/next');

    expect(ownResume).toBe(true);
    expect((globalThis as Record<string, unknown>).received).toEqual(['x', 'y']);
    expect(loggedLines.filter((line) => line.startsWith('warn: /lateHub'))).toEqual([]);
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect((globalThis as Record<string, unknown>).piped as { readableFlowing: boolean | null }).toMatchObject({ readableFlowing: false });
    expect((globalThis as Record<string, unknown>).lateResult).toBeLessThan(100);
  }, 4000);

  it('leaves the function its own resume of a stream that was already flowing into another destination when piped late', async () => {
    writeFunctionFile(
      'lateReroute.js',
      'import { PassThrough, Writable } from "node:stream"; export default function lateReroute(request, response) { response.end("done"); setTimeout(() => { const other = new Writable({ write(chunk, encoding, done) { done(); } }); globalThis.hub = new PassThrough(); globalThis.hub.pipe(other); setImmediate(() => { globalThis.hub.pipe(response); Promise.resolve().then(() => { globalThis.hub.unpipe(other); globalThis.hub.resume(); globalThis.lateDone = true; }); }); }, 20); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const lateReroute = await sendRequest(port, '/lateReroute');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    await new Promise((done) => setTimeout(done, 20));

    expect(lateReroute).toMatchObject({ status: 200, body: 'done' });
    expect((globalThis as Record<string, unknown>).hub as { readableFlowing: boolean | null }).toMatchObject({ readableFlowing: true });
  }, 4000);

  it('drains only the request of the exchange, and leaves an upstream body piped into the response paused', async () => {
    const upstream = createServer((_request, upstreamResponse) => {
      upstreamResponse.write('a');
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
    process.env.LAUNCH_TEST_UPSTREAM = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/`;
    writeFunctionFile(
      'relay.js',
      'import http from "node:http"; export default function relay(request, response) { response.end("done"); http.get(process.env.LAUNCH_TEST_UPSTREAM, (upstreamBody) => { globalThis.piped = upstreamBody; upstreamBody.pipe(response); globalThis.lateDone = true; }); }',
    );
    const port = await freePort();

    try {
      await new CloudFunctions(workspace).serve(port);
      const relay = await sendRequest(port, '/relay');
      await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
      await new Promise((done) => setTimeout(done, 50));

      expect(relay).toMatchObject({ status: 200, body: 'done' });
      expect((globalThis as Record<string, unknown>).piped as { readableFlowing: boolean | null }).toMatchObject({ readableFlowing: false });
    } finally {
      ((globalThis as Record<string, unknown>).piped as { destroy?: () => void } | undefined)?.destroy?.();
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  }, 4000);

  it('drains a request body piped into a response it ends, so the keep-alive connection answers the next request', async () => {
    writeFunctionFile('echoLate.js', 'export default function echoLate(request, response) { request.pipe(response); }');
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });

    try {
      await new CloudFunctions(workspace).serve(port);
      const echoLate = new Promise<number>((resolve, reject) => {
        const clientRequest = httpRequest(
          { host: '127.0.0.1', port, path: '/echoLate', method: 'POST', agent, headers: { 'content-type': 'image/png', 'content-length': String(1024 * 1024) } },
          (response) => {
            response.resume();
            response.on('end', () => resolve(response.statusCode as number));
          },
        );
        clientRequest.on('error', reject);
        clientRequest.flushHeaders();
        setTimeout(() => clientRequest.end(Buffer.alloc(1024 * 1024)), 100);
      });
      const next = new Promise<string>((resolve, reject) => {
        httpRequest({ host: '127.0.0.1', port, path: '/next', agent }, (response) => {
          let body = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            body += chunk;
          });
          response.on('end', () => resolve(body));
        })
          .on('error', reject)
          .end();
      });
      const answered = await Promise.race([next, new Promise<string>((resolve) => setTimeout(() => resolve('no answer'), 1500))]);

      expect(await echoLate).toBe(200);
      expect(answered).toBe('alive');
    } finally {
      agent.destroy();
    }
  }, 4000);

  it('keeps serving after it releases an endless stream that nothing reads', async () => {
    writeFunctionFile(
      'endless.js',
      'import { Readable } from "node:stream"; export default function endless(request, response) { globalThis.lateResult = 0; globalThis.piped = new Readable({ read() { globalThis.lateResult += 1; this.push(globalThis.lateResult > 10000 ? null : Buffer.alloc(1024)); } }); globalThis.piped.pipe(response); response.end("done"); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const endless = await sendRequest(port, '/endless');
    await new Promise((done) => setTimeout(done, 50));
    const next = await sendRequest(port, '/next');

    expect(endless).toMatchObject({ status: 200, body: 'done' });
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect((globalThis as Record<string, unknown>).piped as { destroyed: boolean }).toMatchObject({ destroyed: false, readableFlowing: false });
    expect((globalThis as Record<string, unknown>).lateResult).toBeLessThan(100);
  }, 4000);

  it('releases a file stream piped after the client disconnected', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'gone.js',
      'import { createReadStream } from "node:fs"; export default async function gone(request, response) { await new Promise((done) => setTimeout(done, 100)); globalThis.piped = createReadStream(process.env.LAUNCH_TEST_PAGE); globalThis.piped.pipe(response); globalThis.lateDone = true; }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    await new Promise<void>((resolve) => {
      const clientRequest = httpRequest({ host: '127.0.0.1', port, path: '/gone' });
      clientRequest.on('error', () => resolve());
      clientRequest.end();
      setTimeout(() => clientRequest.destroy(), 30);
    });
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    const source = (globalThis as Record<string, unknown>).piped as { destroyed: boolean };
    await eventually(() => source.destroyed);

    expect(source.destroyed).toBe(true);
  }, 4000);

  it('answers its 500 without the headers the failed handler had set', async () => {
    writeFunctionFile(
      'stale.js',
      'export default function stale(request, response) { response.setHeader("content-length", "5"); response.setHeader("set-cookie", "a=1"); throw new Error("boom"); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const stale = await new Promise<{ status: number; headers: Record<string, unknown>; body: string }>((resolve, reject) => {
      httpRequest({ host: '127.0.0.1', port, path: '/stale' }, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => resolve({ status: response.statusCode as number, headers: response.headers, body }));
      })
        .on('error', reject)
        .end();
    });

    expect(stale.status).toBe(500);
    expect(stale.body).toBe('');
    expect(stale.headers['set-cookie']).toBeUndefined();
    expect(stale.headers['content-length']).not.toBe('5');
    expect(stale.headers['cache-control']).toBe('no-store');
  }, 4000);

  it('releases a file stream the handler piped when the handler ended the response itself', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'pipeThenEnd.js',
      'import { createReadStream } from "node:fs"; export default function pipeThenEnd(request, response) { globalThis.piped = createReadStream(process.env.LAUNCH_TEST_PAGE); globalThis.piped.pipe(response); response.end("done"); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const pipeThenEnd = await sendRequest(port, '/pipeThenEnd');
    const source = (globalThis as Record<string, unknown>).piped as { destroyed: boolean };
    await eventually(() => source.destroyed);

    expect(pipeThenEnd).toMatchObject({ status: 200, body: 'done' });
    expect(source.destroyed).toBe(true);
  }, 4000);

  it('detaches a file stream piped into a response as soon as serve ends it, while a pipelined request delays its close', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'slow.js',
      'export default function slow(request, response) { response.write("slow"); setTimeout(() => response.end(), 150); }',
    );
    writeFunctionFile(
      'filed.js',
      'import { createReadStream } from "node:fs"; export default function filed(request, response) { globalThis.filed = createReadStream(process.env.LAUNCH_TEST_PAGE); globalThis.filed.pipe(response); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => {
        socket.write('GET /slow HTTP/1.1\r\nHost: x\r\n\r\nGET /filed HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
      });
      let answered = '';
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        answered += chunk;
      });
      socket.on('end', () => resolve(answered));
      socket.on('error', reject);
    });
    await eventually(() => ((globalThis as Record<string, unknown>).filed as fs.ReadStream).destroyed);

    expect(raw.match(/HTTP\/1\.1 200/g)).toHaveLength(2);
    expect(raw).not.toContain('<p>page</p>');
    expect(loggedLines.filter((line) => line.startsWith('warn: /filed'))).toEqual([]);
  }, 4000);

  it('leaves a synchronous producer with a side reader paused once its response ends, so serve does not run it', async () => {
    writeFunctionFile(
      'counter.js',
      'import { Readable } from "node:stream"; export default function counter(request, response) { globalThis.counted = 0; let pushed = 0; globalThis.producer = new Readable({ read() { pushed += 1; this.push(pushed > 10000 ? null : Buffer.alloc(1024)); } }); globalThis.producer.on("data", (chunk) => { globalThis.counted += chunk.length; }); globalThis.producer.pipe(response); response.end("done"); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const counter = await sendRequest(port, '/counter');
    await new Promise((done) => setTimeout(done, 50));
    const next = await sendRequest(port, '/next');

    expect(counter).toMatchObject({ status: 200, body: 'done' });
    expect(((globalThis as Record<string, unknown>).producer as Readable).readableFlowing).toBe(false);
    expect((globalThis as Record<string, unknown>).counted).toBe(0);
    expect(next).toMatchObject({ status: 200, body: 'alive' });
  }, 4000);

  it('keeps a stream the function paused before piping it into an already-ended response paused for its reader', async () => {
    writeFunctionFile(
      'lateHeld.js',
      'import { PassThrough } from "node:stream"; export default function lateHeld(request, response) { response.end("done"); setTimeout(() => { globalThis.held = new PassThrough(); globalThis.held.on("data", () => { globalThis.heldRead = true; }); globalThis.held.pause(); globalThis.held.write("a"); globalThis.held.pipe(response); globalThis.lateDone = true; }, 20); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const lateHeld = await sendRequest(port, '/lateHeld');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    await new Promise((done) => setTimeout(done, 20));

    expect(lateHeld).toMatchObject({ status: 200, body: 'done' });
    expect(((globalThis as Record<string, unknown>).held as Readable).readableFlowing).toBe(false);
    expect((globalThis as Record<string, unknown>).heldRead).toBeUndefined();
    expect(loggedLines.filter((line) => line.startsWith('warn: /lateHeld'))).toEqual([]);
  }, 4000);

  it('keeps a pause the function holds on its own file reader when the response ends', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'saver.js',
      'import { createReadStream } from "node:fs"; export default function saver(request, response) { globalThis.overlap = false; globalThis.saved = 0; let saving = false; const file = createReadStream(process.env.LAUNCH_TEST_PAGE, { highWaterMark: 4 }); file.pipe(response); file.on("data", () => { if (saving) { globalThis.overlap = true; return; } saving = true; file.pause(); response.end(); setTimeout(() => { saving = false; globalThis.saved += 1; file.resume(); }, 40); }); return new Promise((done) => setTimeout(done, 300)); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const saver = await sendRequest(port, '/saver');
    await eventually(() => (globalThis as Record<string, unknown>).saved === 3);

    expect(saver).toMatchObject({ status: 200, body: '<p>p' });
    expect((globalThis as Record<string, unknown>).overlap).toBe(false);
  }, 4000);

  it('answers with the request body when the handler pipes the request into its response', async () => {
    writeFunctionFile('echo.js', 'export default function echo(request, response) { request.pipe(response); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const echo = await sendRequest(port, '/echo', { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'pixels' });

    expect(echo).toMatchObject({ status: 200, body: 'pixels' });
  }, 4000);

  it('passes a no-op end on an ended response through without a late-change warning', async () => {
    writeFunctionFile(
      'noopEnd.js',
      'export default function noopEnd(request, response) { response.status(200).json({ ok: true }).end(); response.end(); response.end(() => { globalThis.lateDone = true; }); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const noopEnd = await sendRequest(port, '/noopEnd');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);

    expect(noopEnd).toMatchObject({ status: 200, body: '{"ok":true}' });
    expect(loggedLines.filter((line) => line.startsWith('warn:'))).toEqual([]);
    expect(loggedErrors).toEqual([]);
  }, 4000);

  it('answers 500 and keeps serving when a handler that set an invalid status message throws', async () => {
    writeFunctionFile(
      'badThrow.js',
      'export default function badThrow(request, response) { response.statusMessage = "Done \u2713"; throw new Error("boom"); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const badThrow = await sendRequest(port, '/badThrow');
    const next = await sendRequest(port, '/next');

    expect(badThrow).toMatchObject({ status: 500, body: '' });
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect((loggedErrors[0] as Error).message).toBe('boom');
  }, 4000);

  it('drops the connection and keeps serving when ending the response for the handler fails twice', async () => {
    writeFunctionFile(
      'mismatch.js',
      'export default function mismatch(request, response) { response.strictContentLength = true; response.setHeader("content-length", "5"); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const mismatch = await sendRequest(port, '/mismatch').catch((error: NodeJS.ErrnoException) => error.code);
    const next = await sendRequest(port, '/next');

    expect(mismatch).toBe('ECONNRESET');
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect(loggedErrors.map((error) => (error as NodeJS.ErrnoException).code)).toEqual([
      'ERR_HTTP_CONTENT_LENGTH_MISMATCH',
      'ERR_HTTP_CONTENT_LENGTH_MISMATCH',
    ]);
  }, 4000);

  it('serves and ends responses on an Express without res.sendfile, as Express 5 ships', async () => {
    const expressResponse = express.response as unknown as Record<string, unknown>;
    const sendfile = expressResponse.sendfile;
    delete expressResponse.sendfile;
    writeFunctionFile(
      'modern.js',
      'export default function modern(request, response) { response.statusCode = 202; }',
    );
    const port = await freePort();

    try {
      await new CloudFunctions(workspace).serve(port);
      const modern = await sendRequest(port, '/modern');

      expect(modern).toMatchObject({ status: 202, body: '' });
    } finally {
      expressResponse.sendfile = sendfile;
    }
  }, 4000);

  it('ends a response like deployed functions when a file send throws or its callback leaves the response open', async () => {
    writeProjectFile('page.html', '<p>page</p>');
    process.env.LAUNCH_TEST_PAGE = join(workspace, 'page.html');
    writeFunctionFile(
      'relative.js',
      'export default function relative(request, response) { try { response.sendFile("page.html"); } catch { response.status(400); } }',
    );
    writeFunctionFile(
      'missing.js',
      'export default function missing(request, response) { response.sendFile(`${process.env.LAUNCH_TEST_PAGE}.missing`, (error) => { if (error) { response.status(404); } }); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const relative = await sendRequest(port, '/relative');
    const missing = await sendRequest(port, '/missing');

    expect(relative).toMatchObject({ status: 400, body: '' });
    expect(missing).toMatchObject({ status: 404, body: '' });
    expect(loggedErrors).toEqual([]);
  }, 4000);

  it('calls the callback of a late end or write with an error, as Node does, and a late write returns false', async () => {
    writeFunctionFile(
      'late.js',
      'export default function late(request, response) { setTimeout(() => { const wrote = response.write("x", (error) => { globalThis.lateResult = { ...globalThis.lateResult, wrote, writeError: error.code }; }); response.end("y", (error) => { globalThis.lateResult = { ...globalThis.lateResult, endError: error.code }; globalThis.lateDone = true; }); }, 20); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.json(globalThis.lateResult); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    await sendRequest(port, '/late');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    const next = await sendRequest(port, '/next');

    expect(JSON.parse(next.body)).toEqual({
      wrote: false,
      writeError: 'ERR_STREAM_WRITE_AFTER_END',
      endError: 'ERR_STREAM_WRITE_AFTER_END',
    });
  }, 4000);

  it.each([
    ['threw after starting a late answer', 'setTimeout(() => { response.send("again"); globalThis.lateDone = true; }, 20); throw new Error("boom");', 500],
    ['ended the response and answered again later', 'response.send("ok"); setTimeout(() => { response.send("again"); globalThis.lateDone = true; }, 20);', 200],
  ])('keeps serving and warns once when a handler that %s', async (_case, body, status) => {
    writeFunctionFile('twice.js', `export default async function twice(request, response) { ${body} }`);
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const twice = await sendRequest(port, '/twice');
    await eventually(() => (globalThis as Record<string, unknown>).lateDone === true);
    const next = await sendRequest(port, '/next');

    expect(twice.status).toBe(status);
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect(loggedLines.filter((line) => line.startsWith('warn: /twice'))).toEqual([
      'warn: /twice changed its response after it had been ended. The change was ignored; deployed AWS functions end the response when the handler returns.',
    ]);
  }, 4000);

  it('ends a response the handler started writing and then threw on, logs the error, and keeps serving', async () => {
    writeFunctionFile(
      'broken.js',
      'export default async function broken(request, response) { response.write("part"); throw new Error("boom"); }',
    );
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const broken = await sendRequest(port, '/broken');
    const next = await sendRequest(port, '/next');

    expect(broken).toMatchObject({ status: 200, body: 'part' });
    expect(next).toMatchObject({ status: 200, body: 'alive' });
    expect(loggedErrors).toHaveLength(1);
    expect((loggedErrors[0] as Error).message).toBe('boom');
  }, 4000);

  it('answers res.redirect(url) with a bare 307 and the location exactly as given, as deployed functions do', async () => {
    writeFunctionFile('go.js', 'export default function go(request, response) { response.redirect("/target?from=a b"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/go');

    expect(response.status).toBe(307);
    expect(response.location).toBe('/target?from=a b');
    expect(response.body).toBe('');
    expect(response.contentType).toBeUndefined();
    expect(response.cacheControl).toBe('no-store');
  });

  it('answers res.redirect(status, url) with that status and no body', async () => {
    writeFunctionFile('moved.js', 'export default function moved(request, response) { response.redirect(301, "/new-home"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/moved');

    expect(response.status).toBe(301);
    expect(response.location).toBe('/new-home');
    expect(response.body).toBe('');
    expect(response.contentType).toBeUndefined();
  });

  it('keeps 307 when a status follows the url, as deployed functions ignore it', async () => {
    writeFunctionFile('late.js', 'export default function late(request, response) { response.redirect("/after", 301); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/late');

    expect(response.status).toBe(307);
    expect(response.location).toBe('/after');
    expect(response.body).toBe('');
  });

  it('answers 500 and logs the deployed error message when res.redirect has no url', async () => {
    writeFunctionFile('nowhere.js', 'export default function nowhere(request, response) { response.redirect(301); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/nowhere');

    expect(response.status).toBe(500);
    expect(response.location).toBeUndefined();
    expect(loggedErrors).toHaveLength(1);
    expect((loggedErrors[0] as Error).message).toBe(
      "Invalid redirect arguments. Please use a single argument URL, e.g. res.redirect('/destination') or use a status code and URL, e.g. res.redirect(307, '/destination').",
    );
  });

  it('answers a malformed json body with a bare 400, no error page, and logs the rejection without the body', async () => {
    writeFunctionFile('body.js', 'export default function body(request, response) { response.json({ body: request.body }); }');
    const port = await freePort();
    const requestBody = `not-json-${randomUUID()}`;

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/body', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: requestBody,
    });

    expect(response.status).toBe(400);
    expect(response.body).toBe('');
    expect(response.contentType).toBeUndefined();
    expect(response.cacheControl).toBe('no-store');
    expect(loggedErrors).toEqual(['Request rejected before the function ran: 400 entity.parse.failed']);
    expect(String(loggedErrors)).not.toContain(requestBody);
  });

  it('answers a body over the deployed payload limit with a bare 413 and no error page', async () => {
    writeFunctionFile('body.js', 'export default function body(request, response) { response.json({ body: request.body }); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/body', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: 'x'.repeat(6 * 1024 * 1024 + 1),
    });

    expect(response.status).toBe(413);
    expect(response.body).toBe('');
    expect(response.contentType).toBeUndefined();
    expect(response.cacheControl).toBe('no-store');
    expect(loggedErrors).toEqual(['Request rejected before the function ran: 413 entity.too.large']);
  });

  it('keeps serving after a client drops its connection in the middle of sending a body', async () => {
    writeFunctionFile('body.js', 'export default function body(request, response) { globalThis.bodyRan = true; response.json({ body: request.body }); }');
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const socket = connect(port, '127.0.0.1');
    await new Promise<void>((resolve) => socket.once('connect', () => resolve()));
    socket.write('POST /body HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: text/plain\r\nContent-Length: 100\r\n\r\nonly ten b');
    await new Promise((resolve) => setTimeout(resolve, 100));
    socket.destroy();
    await eventually(() => loggedErrors.length > 0);

    expect((await sendRequest(port, '/next')).body).toBe('alive');
    expect((globalThis as Record<string, unknown>).bodyRan).toBeUndefined();
    expect(loggedErrors).toEqual(['Request rejected before the function ran: 400 request.aborted']);
  });

  it('answers the next request on a keep-alive connection after refusing a body over the payload limit', async () => {
    writeFunctionFile('body.js', 'export default function body(request, response) { response.json({ body: request.body }); }');
    writeFunctionFile('next.js', 'export default function next(request, response) { response.send("alive"); }');
    const port = await freePort();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const send = (path: string, body?: Buffer): Promise<string> =>
      new Promise((resolve, reject) => {
        const headers = body ? { 'content-type': 'text/plain', 'content-length': String(body.length) } : {};
        httpRequest({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET', agent, headers }, (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => {
            text += chunk;
          });
          response.on('end', () => resolve(`${response.statusCode} ${text}`));
        })
          .on('error', reject)
          .end(body);
      });

    try {
      await new CloudFunctions(workspace).serve(port);

      expect(await send('/body', Buffer.alloc(7 * 1024 * 1024, 'x'))).toBe('413 ');
      expect(await Promise.race([send('/next'), new Promise<string>((resolve) => setTimeout(() => resolve('no answer'), 2000))])).toBe('200 alive');
    } finally {
      agent.destroy();
    }
  });

  it('answers a request error that carries no status with a bare 500', () => {
    const end = jest.fn();
    const status = jest.fn(() => ({ end }));
    const next = jest.fn();
    const error = new Error('no status');

    answerRequestError(error, {} as never, { headersSent: false, status } as never, next);

    expect(status).toHaveBeenCalledWith(500);
    expect(end).toHaveBeenCalledWith();
    expect(next).not.toHaveBeenCalled();
    expect(loggedErrors).toEqual(['Request rejected before the function ran: 500 Error']);
  });

  it('hands a request error to express once the response has started', () => {
    const status = jest.fn();
    const next = jest.fn();
    const error = Object.assign(new Error('late'), { status: 400 });

    answerRequestError(error, {} as never, { headersSent: true, status } as never, next);

    expect(next).toHaveBeenCalledWith(error);
    expect(status).not.toHaveBeenCalled();
    expect(loggedErrors).toEqual([]);
  });

  it('removes its temporary bundles once the functions are loaded, whether loading succeeds or fails', async () => {
    const mkdtemp = jest.spyOn(fs, 'mkdtempSync');
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.send("hi"); }');
    await new CloudFunctions(workspace).serve(await freePort());
    writeFunctionFile('zzz-boom.js', 'throw new Error("init"); export default function boom() {}');
    await new CloudFunctions(workspace).serve(await freePort()).catch(() => undefined);

    const bundleDirectories = mkdtemp.mock.results.map((result) => String(result.value));
    expect(bundleDirectories).toHaveLength(2);
    expect(bundleDirectories.filter((directory) => existsSync(directory))).toEqual([]);
  });

  it('imports bundles from the real path of a symlinked temp directory, so mapped stack paths exist', async () => {
    const realTemp = realpathSync(mkdtempSync(join(tmpdir(), 'launch-real-temp-')));
    const linkedTemp = join(workspace, 'linked-temp');
    symlinkSync(realTemp, linkedTemp);
    jest.spyOn(os, 'tmpdir').mockReturnValue(linkedTemp);
    const load = jest.spyOn(loader, 'loadDataURL');
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.send("hi"); }');

    await new CloudFunctions(workspace).serve(await freePort());
    rmSync(realTemp, { recursive: true, force: true });

    const loadedFrom = String(load.mock.calls[0][0]);
    expect(loadedFrom.startsWith(pathToFileURL(realTemp).href)).toBe(true);
  });

  it('logs a handler error with a stack pointing at the function source file and line', async () => {
    const sourceMaps = jest.spyOn(process, 'setSourceMapsEnabled');
    writeFunctionFile('broken.js', ['export default function broken() {', '  throw new Error("handler blew up");', '}'].join('\n'));
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    await sendRequest(port, '/broken');

    const stack = String((loggedErrors[0] as Error).stack);
    expect(stack).toContain(`${join('functions', 'broken.js')}:2:`);
    expect(stack).not.toContain('data:text/javascript');
    expect(sourceMaps).toHaveBeenCalledWith(true);
  });

  it('answers 500 and logs when a handler throws', async () => {
    writeFunctionFile('broken.js', 'export default function broken() { throw new Error("handler blew up"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/broken');

    expect(response.status).toBe(500);
    expect(loggedErrors).toHaveLength(1);
    expect((loggedErrors[0] as Error).message).toBe('handler blew up');
  });

  it('loads the env file beside the functions directory before the functions load', async () => {
    const envValue = randomUUID();
    writeFileSync(join(workspace, '.env'), `${keyEqualsValue('LAUNCH_TEST_VALUE', envValue)}\n`);
    writeFunctionFile(
      'env.js',
      [
        'const atLoad = process.env.LAUNCH_TEST_VALUE;',
        'export default function env(request, response) {',
        '  response.json({ atRequest: process.env.LAUNCH_TEST_VALUE, atLoad });',
        '}',
      ].join('\n'),
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/env');

    expect(JSON.parse(response.body)).toEqual({ atRequest: envValue, atLoad: envValue });
    delete process.env.LAUNCH_TEST_VALUE;
  });
});

describe('CloudFunctions serve module globals', () => {
  const answerOf = async (route: string): Promise<Record<string, unknown>> => {
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    return JSON.parse((await sendRequest(port, route)).body) as Record<string, unknown>;
  };

  it('gives an es module function require, __dirname and __filename, as deployed functions have them, pointing at its own file', async () => {
    writeFunctionFile(
      join('api', 'globals.js'),
      [
        'export default function globals(request, response) {',
        '  response.json({ require: typeof require, dirname: __dirname, filename: __filename });',
        '}',
      ].join('\n'),
    );

    expect(await answerOf('/api/globals')).toEqual({
      require: 'function',
      dirname: join(realpathSync(workspace), 'functions', 'api'),
      filename: join(realpathSync(workspace), 'functions', 'api', 'globals.js'),
    });
  });

  it('gives __filename as the real path of a function in a project reached through a symlink, as Node does', async () => {
    const linkParent = realpathSync(mkdtempSync(join(tmpdir(), 'launch-linked-project-')));
    const linkedProject = join(linkParent, 'project');
    symlinkSync(workspace, linkedProject);
    writeFunctionFile('where.js', 'export default function where(request, response) { response.json({ filename: __filename }); }');
    const port = await freePort();

    try {
      await new CloudFunctions(linkedProject).serve(port);

      expect(JSON.parse((await sendRequest(port, '/where')).body)).toEqual({
        filename: join(realpathSync(workspace), 'functions', 'where.js'),
      });
    } finally {
      rmSync(linkParent, { recursive: true, force: true });
    }
  });

  it('lets an es module function require a module by a computed name', async () => {
    writeFunctionFile(
      'computed.js',
      [
        'export default function computed(request, response) {',
        '  const name = ["node", "path"].join(":");',
        '  response.json({ join: typeof require(name).join });',
        '}',
      ].join('\n'),
    );

    expect(await answerOf('/computed')).toEqual({ join: 'function' });
  });

  it('gives a commonjs function __dirname and __filename and lets it require by a computed name', async () => {
    writeFunctionFile(
      'legacy.js',
      [
        'module.exports = function legacy(request, response) {',
        '  const name = ["node", "path"].join(":");',
        '  response.json({ dirname: __dirname, filename: __filename, join: typeof require(name).join });',
        '};',
      ].join('\n'),
    );

    expect(await answerOf('/legacy')).toEqual({
      dirname: join(realpathSync(workspace), 'functions'),
      filename: join(realpathSync(workspace), 'functions', 'legacy.js'),
      join: 'function',
    });
  });

  it('gives a module the function imports the function\'s own __dirname, as one deployed bundle has one', async () => {
    writeFunctionFile(join('lib', 'where.js'), 'export const where = () => __dirname;');
    writeFunctionFile(
      'uses-helper.js',
      'import { where } from "./lib/where.js"; export default function usesHelper(request, response) { response.json({ where: where() }); }',
    );

    expect(await answerOf('/uses-helper')).toEqual({ where: join(realpathSync(workspace), 'functions') });
  });

  it('bundles a require of a literal path inside an es module relative to the file that requires it, as deployed functions do', async () => {
    writeFunctionFile(join('lib', 'data.json'), '{ "greeting": "hi" }');
    writeFunctionFile(join('lib', 'reads.js'), 'export const greeting = () => require("./data.json").greeting;');
    writeFunctionFile(
      'reads-data.js',
      'import { greeting } from "./lib/reads.js"; export default function readsData(request, response) { response.json({ greeting: greeting() }); }',
    );

    expect(await answerOf('/reads-data')).toEqual({ greeting: 'hi' });
  });

  it('leaves the require, __dirname and __filename a function declares for itself alone', async () => {
    writeFunctionFile(
      'own.js',
      [
        'const __dirname = "my dirname";',
        'const __filename = "my filename";',
        'const require = () => "my require";',
        'export default function own(request, response) {',
        '  response.json({ dirname: __dirname, filename: __filename, required: require("anything") });',
        '}',
      ].join('\n'),
    );

    expect(await answerOf('/own')).toEqual({ dirname: 'my dirname', filename: 'my filename', required: 'my require' });
  });

  it('keeps top-level await working in a function that uses require and __dirname', async () => {
    writeFunctionFile(
      'awaits.js',
      [
        'const early = await Promise.resolve(typeof require);',
        'export default function awaits(request, response) { response.json({ early, dirname: typeof __dirname }); }',
      ].join('\n'),
    );

    expect(await answerOf('/awaits')).toEqual({ early: 'function', dirname: 'string' });
  });

  it('lets an es module function guard a require of a package that is not installed with try/catch', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    writeFunctionFile(
      'optional.js',
      [
        'let peer = null;',
        'try { peer = require("optional-peer-not-installed"); } catch { peer = null; }',
        'export default function optional(request, response) { response.json({ hasPeer: peer !== null }); }',
      ].join('\n'),
    );

    expect(await answerOf('/optional')).toEqual({ hasPeer: false });
  });

  it('names the es module function file when it requires a package that is not installed', async () => {
    const needs = join('functions', 'needs.js');
    writeFunctionFile(
      'needs.js',
      'const pkg = require("not-installed-esm-require"); export default function needs(request, response) { response.send(typeof pkg); }',
    );

    await expect(new CloudFunctions(workspace).serve(await freePort())).rejects.toMatchObject({
      message: `${needs} imports "not-installed-esm-require", which is not installed. Run npm install in the project.`,
    });
  });
});

describe('functionFilesImporting', () => {
  it('follows virtual importers to function files and stops on a cycle between virtual modules', () => {
    const importersById = new Map<string, readonly string[]>([
      ['/project/config.js', ['\0config.js?proxy-a']],
      ['\0config.js?proxy-a', ['\0config.js?proxy-b', '/project/functions/a.js']],
      ['\0config.js?proxy-b', ['\0config.js?proxy-a']],
    ]);

    expect(functionFilesImporting('/project/config.js', importersById, '/project/functions')).toEqual([
      '/project/functions/a.js',
    ]);
  });
});

describe('isOutsideDirectory', () => {
  it('treats a file on another Windows drive as outside the directory', () => {
    expect(isOutsideDirectory('C:\\app\\functions', 'D:\\lib\\a.js', win32)).toBe(true);
  });
});

describe('CloudFunctions serve failures', () => {
  const serveWithLoadFailure = async (file: string, source: string, route: string): Promise<{ status: number; logged: string }> => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    writeFunctionFile(file, source);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const { status } = await sendRequest(port, route);

    return { status, logged: errorSpy.mock.calls.map(([message]) => String(message)).join('\n') };
  };

  it('rejects with the validation error the validator raised', async () => {
    writeFunctionFile('[id].js', 'export default function top(request, response) { response.send("top"); }');

    await expect(new CloudFunctions(workspace).serve(await freePort())).rejects.toMatchObject({
      name: 'TopLevelDynamicRouteError',
    });
    expect(startedServers).toHaveLength(0);
  });

  it('serves the other functions when one throws while loading, and answers its route with a bare 502, as each deployed function is its own Lambda', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    writeFunctionFile('ok.js', 'export default function ok(request, response) { response.send("ok"); }');
    writeFunctionFile('broken.js', 'throw new Error("not configured"); export default function broken(request, response) { response.send("never"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const ok = await sendRequest(port, '/ok');
    const broken = await sendRequest(port, '/broken');

    expect([ok.status, ok.body]).toEqual([200, 'ok']);
    expect([broken.status, broken.body]).toEqual([502, '']);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`Could not load ${join('functions', 'broken.js')}: not configured`));
  });

  it('logs why a route answers 502 when serve starts and again on each request to it', async () => {
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const reason = `Could not load ${join('functions', 'broken.js')}: not configured`;
    writeFunctionFile('broken.js', 'throw new Error("not configured"); export default function broken() {}');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const atStart = errorSpy.mock.calls.filter(([message]) => String(message).startsWith(reason)).length;
    await sendRequest(port, '/broken');
    await sendRequest(port, '/broken');
    const afterTwoRequests = errorSpy.mock.calls.filter(([message]) => String(message).startsWith(reason)).length;

    expect([atStart, afterTwoRequests]).toEqual([1, 3]);
  });

  it('answers a 502 on a dynamic route whose function fails to load, keeping its path parameter', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    writeFunctionFile(join('items', '[id].js'), 'throw new Error("not configured"); export default function item() {}');
    writeFunctionFile(join('items', 'list.js'), 'export default function list(request, response) { response.send("list"); }');
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect((await sendRequest(port, '/items/abc')).status).toBe(502);
    expect((await sendRequest(port, '/items/list')).body).toBe('list');
  });

  it('logs the file, line and column of a syntax error and answers that route with a 502', async () => {
    const failure = await serveWithLoadFailure('syn.js', ['export default function syn() {', '  const = 1;', '}'].join('\n'), '/syn');

    expect(failure.status).toBe(502);
    expect(failure.logged).toContain(`(${join('functions', 'syn.js')}:2:`);
  });

  it('logs the file, line and column where a function throws while loading', async () => {
    const failure = await serveWithLoadFailure(
      'te.js',
      ['const cfg = undefined;', 'const value = cfg.value;', 'export default function te() {}'].join('\n'),
      '/te',
    );

    expect(failure.logged).toContain(`(${join('functions', 'te.js')}:2:`);
  });

  it('gives no location rather than a realpath error when the bundler reports a virtual module', () => {
    const virtualModuleError = Object.assign(new Error('boom'), { loc: { file: '\0virtual-module', line: 1, column: 1 } });

    expect(new CloudFunctions(workspace)['sourceLocation'](virtualModuleError)).toBeUndefined();
  });

  it('keeps a thrown non-error value in the load failure message', async () => {
    const failure = await serveWithLoadFailure('str.js', 'throw "plain string"; export default function str() {}', '/str');

    expect(failure.logged).toContain(`Could not load ${join('functions', 'str.js')}: plain string`);
  });

  it('names the function file when it cannot be bundled and answers its route with a 502', async () => {
    const failure = await serveWithLoadFailure('syntax-error.js', 'export default function ( {', '/syntax-error');

    expect(failure.status).toBe(502);
    expect(failure.logged).toContain(`Could not load ${join('functions', 'syntax-error.js')}: `);
  });

  it('names the function file when it throws while loading and answers its nested route with a 502', async () => {
    const failure = await serveWithLoadFailure(join('api', 'boom.js'), 'throw new Error("init"); export default function boom() {}', '/api/boom');

    expect(failure.status).toBe(502);
    expect(failure.logged).toContain(`Could not load ${join('functions', 'api', 'boom.js')}: init`);
  });

  it('names the package and the file importing it when a package is not installed, without a bundler warning', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const needs = join('functions', 'api', 'needs.js');
    writeFunctionFile(
      join('api', 'needs.js'),
      'import pkg from "not-installed-pkg"; export default function needs(request, response) { response.send(pkg); }',
    );

    await expect(new CloudFunctions(workspace).serve(await freePort())).rejects.toMatchObject({
      message: `${needs} imports "not-installed-pkg", which is not installed. Run npm install in the project.`,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('names the commonjs function file when it requires a package that is not installed', async () => {
    const cjs = join('functions', 'cjs.js');
    writeFunctionFile(
      'cjs.js',
      'const x = require("not-installed-cjs"); module.exports = function cjs(request, response) { response.send(x); };',
    );

    await expect(new CloudFunctions(workspace).serve(await freePort())).rejects.toMatchObject({
      message: `${cjs} imports "not-installed-cjs", which is not installed. Run npm install in the project.`,
    });
  });

  it('serves a function importing a node: builtin missing from builtinModules, such as node:sqlite', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    writeFunctionFile(
      'sq.js',
      'import { DatabaseSync } from "node:sqlite"; export default function sq(request, response) { response.send(typeof DatabaseSync); }',
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect((await sendRequest(port, '/sq')).body).toBe('function');
  });

  it('still serves a function that guards a dynamic import of a package that is not installed', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    writeFunctionFile(
      'opt.js',
      [
        'export default async function opt(request, response) {',
        '  let peer = null;',
        '  try { peer = await import("optional-peer"); } catch { peer = null; }',
        '  response.json({ hasPeer: peer !== null });',
        '}',
      ].join('\n'),
    );
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/opt');

    expect(JSON.parse(response.body)).toEqual({ hasPeer: false });
  });

  it('answers a 502 on the route of a function file that imports a module that cannot be resolved', async () => {
    const failure = await serveWithLoadFailure(
      'missing-import.js',
      'import missing from "../util/cloud-function/not-here.js"; export default missing;',
      '/missing-import',
    );

    expect(failure.status).toBe(502);
    expect(failure.logged).toContain(`Could not load ${join('functions', 'missing-import.js')}: `);
  });

  it('refuses with a port-in-use error rather than an unhandled error event', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.send("hi"); }');
    const port = await freePort();
    const blocker = createServer();
    await new Promise<void>((resolve) => blocker.listen(port, () => resolve()));

    const failure = await new CloudFunctions(workspace).serve(port).catch((error: Error) => error);

    await new Promise<void>((resolve) => blocker.close(() => resolve()));

    expect(failure).toBeInstanceOf(PortInUseError);
    expect((failure as Error).message).toContain(String(port));
    expect((failure as Error).message).toContain('--port');
  });

  it('maps a port clash to a port-in-use error naming the port', () => {
    const clash = Object.assign(new Error('listen EADDRINUSE'), { code: 'EADDRINUSE' });

    const mapped = listenFailure(clash, 4321);

    expect(mapped).toBeInstanceOf(PortInUseError);
    expect(mapped.message).toContain('4321');
  });

  it('passes a listen failure that is not a port clash through untouched', () => {
    const other = Object.assign(new Error('listen EACCES'), { code: 'EACCES' });

    const mapped = listenFailure(other, 4321);

    expect(mapped).toBe(other);
    expect(mapped).not.toBeInstanceOf(PortInUseError);
  });

  it('leaves an error raised after the server is listening unhandled, exactly as V1 did, so the process exits 1', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.send("hi"); }');
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const [server] = (await new CloudFunctions(workspace).serve(await freePort())) as Server[];
    const late = new Error('late failure');

    expect(server.listenerCount('error')).toBe(0);
    expect(() => server.emit('error', late)).toThrow(/late failure/);
    expect(errorSpy).not.toHaveBeenCalled();

    errorSpy.mockRestore();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('propagates a listen failure that is not a port clash', async () => {
    writeFunctionFile('hello.js', 'export default function hello(request, response) { response.send("hi"); }');

    const failure = await new CloudFunctions(workspace).serve(-1).catch((error: Error) => error);

    expect((failure as Error).name).toBe('RangeError');
    expect(failure).not.toBeInstanceOf(PortInUseError);
  });
});

const HELLO_FUNCTION = 'export default function hello(request, response) { response.json({ ok: true }); }';

function listenError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`listen ${code}`), { code });
}

function listenersOf(servers: Server[]): string[] {
  return servers.map((server) => {
    const { address, port } = server.address() as AddressInfo;
    return `${address}:${port}`;
  });
}

function loopbackListenersOn(port: number): string[] {
  return loopbackAddresses.map((address) => `${address}:${port}`);
}

function occupy(port: number, host: string): Promise<Server> {
  return new Promise((resolve) => {
    const blocker = createServer();
    blocker.listen(port, host, () => resolve(blocker));
  });
}

function release(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function appListenHosts(created: NetServer[], calls: { host: unknown }[]): unknown[] {
  return calls.filter((_call, index) => created[index] instanceof HttpServer).map(({ host }) => host);
}

function servingLinesOf(lines: string[]): string[] {
  return lines.filter((line) => line.startsWith('Serving cloud functions at'));
}

describe('CloudFunctions serve listening addresses', () => {
  it('listens on the loopback addresses only and answers on 127.0.0.1 and localhost', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    const servers = (await new CloudFunctions(workspace).serve(port)) as Server[];
    const viaLoopback = await sendRequest(port, '/hello');
    const viaName = await sendRequest(port, '/hello', { host: 'localhost' });

    expect(listenersOf(servers)).toEqual(loopbackListenersOn(port));
    expect(viaLoopback.status).toBe(200);
    expect(JSON.parse(viaLoopback.body)).toEqual({ ok: true });
    expect(viaName.status).toBe(200);
    expect(JSON.parse(viaName.body)).toEqual({ ok: true });
    expect(loggedLines).toEqual([
      'Cloud functions found:',
      '  λ /hello',
      '',
      `Serving cloud functions at http://localhost:${port}`,
    ]);
  });

  itWithIPv6('answers on ::1 by default', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);
    const response = await sendRequest(port, '/hello', { host: '::1' });

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
  });

  itWithExternalIPv4('refuses a connection to the machine non-loopback IPv4 address by default', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port);

    expect(await connectionOutcome(externalIPv4 as string, port)).toBe('ECONNREFUSED');
    expect(await connectionOutcome('127.0.0.1', port)).toBe('connected');
  });

  it.each(['EAFNOSUPPORT', 'EADDRNOTAVAIL'])(
    'serves on 127.0.0.1 alone, silently, when binding ::1 fails with %s',
    async (code) => {
      writeFunctionFile('hello.js', HELLO_FUNCTION);
      const port = await freePort();
      const { calls } = spyOnListen({ '::1': listenError(code) });

      const servers = (await new CloudFunctions(workspace).serve(port)) as Server[];
      const response = await sendRequest(port, '/hello');

      expect(calls.filter(({ host }) => host === '::1')).toHaveLength(1);
      expect(listenersOf(servers)).toEqual([`127.0.0.1:${port}`]);
      expect(response.status).toBe(200);
      expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://localhost:${port}`]);
      expect(loggedErrors).toEqual([]);
    },
  );

  it('keeps both listeners, one startup line and no error handlers when the second loopback address binds', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const { created, calls } = spyOnListen({}, { '::1': '127.0.0.1' });

    const servers = (await new CloudFunctions(workspace).serve(port)) as Server[];

    expect(servers).toEqual(created.filter((server) => server.listening));
    expect(servers).toHaveLength(2);
    expect(calls.map(({ host }) => host).filter((host) => host === '127.0.0.1' || host === '::1')).toEqual([
      '127.0.0.1',
      '::1',
    ]);
    expect(servers.map((server) => server.listening)).toEqual([true, true]);
    expect(servers.map((server) => server.listenerCount('error'))).toEqual([0, 0]);
    expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://localhost:${port}`]);
  });

  it('on macOS, rejects with a port-in-use error, binding nothing on loopback, when the wildcard probe reports the port taken', async () => {
    pretendPlatform('darwin');
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const { created, calls } = spyOnListen({ '::': listenError('EADDRINUSE') });
    const closed = jest.spyOn(NetServer.prototype, 'close');

    const failure = await new CloudFunctions(workspace).serve(port).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect(created[0]).not.toBeInstanceOf(HttpServer);
    expect(closed.mock.instances).toEqual([created[0]]);
    expect((failure as Error).message).toContain(`Port ${port} is already in use`);
    expect(calls.map(({ host }) => host)).toEqual(['::']);
    expect(created.filter((server) => server.listening)).toEqual([]);
    expect(await connectionOutcome('127.0.0.1', port)).toBe('ECONNREFUSED');
    expect(loggedLines).toEqual([]);
  });

  it('on macOS, probes the IPv4 wildcard when the IPv6 wildcard is unavailable, and rejects with a port-in-use error when that is taken', async () => {
    pretendPlatform('darwin');
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const { created, calls } = spyOnListen({ '::': listenError('EAFNOSUPPORT'), '0.0.0.0': listenError('EADDRINUSE') });
    const closed = jest.spyOn(NetServer.prototype, 'close');

    const failure = await new CloudFunctions(workspace).serve(port).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect(created.map((server) => server instanceof HttpServer)).toEqual([false, false]);
    expect(closed.mock.instances).toEqual(created);
    expect(calls.map(({ host }) => host)).toEqual(['::', '0.0.0.0']);
    expect(created.filter((server) => server.listening)).toEqual([]);
    expect(loggedLines).toEqual([]);
  });

  it('on macOS, serves after the wildcard probe falls back to the IPv4 wildcard and leaves no probe listening', async () => {
    pretendPlatform('darwin');
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const { created, calls } = spyOnListen({ '::': listenError('EADDRNOTAVAIL') });

    const servers = (await new CloudFunctions(workspace).serve(port)) as Server[];

    expect(calls.slice(0, 3).map(({ host }) => host)).toEqual(['::', '0.0.0.0', '127.0.0.1']);
    expect(created.filter((server) => server.listening)).toEqual(servers);
    expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://localhost:${port}`]);
  });

  it('on macOS, probes the wildcard with a bare listener that is not the app and closes it before the loopback listeners', async () => {
    pretendPlatform('darwin');
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const { created, calls } = spyOnListen();
    const closed = jest.spyOn(NetServer.prototype, 'close');

    const servers = (await new CloudFunctions(workspace).serve(port)) as Server[];

    expect(calls.map(({ port: boundPort }) => boundPort).slice(0, 1)).toEqual([port]);
    expect(['::', '0.0.0.0']).toContain(calls[0].host);
    expect(created[0]).not.toBeInstanceOf(HttpServer);
    expect(created[0].listenerCount('connection')).toBe(0);
    expect(created[0].listenerCount('request')).toBe(0);
    expect(closed.mock.instances[0]).toBe(created[0]);
    expect(servers).not.toContain(created[0]);
    expect(created[0].listening).toBe(false);
    expect(created.filter((server) => server.listening)).toEqual(servers);
    expect(appListenHosts(created, calls)).toEqual(['127.0.0.1', '::1']);
  });

  it.each(['linux', 'win32', 'freebsd'] as const)('runs no wildcard probe on %s', async (platform) => {
    pretendPlatform(platform);
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const { created, calls } = spyOnListen({ '::1': listenError('EAFNOSUPPORT') });

    const servers = (await new CloudFunctions(workspace).serve(port)) as Server[];

    expect(calls).toEqual([
      { port, host: '127.0.0.1' },
      { port, host: '::1' },
    ]);
    expect(created.every((server) => server instanceof HttpServer)).toBe(true);
    expect(listenersOf(servers)).toEqual([`127.0.0.1:${port}`]);
  });

  itWithIPv6('rejects with a port-in-use error, serving nothing, when another listener holds the wildcard address on the port', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const blocker = await occupy(port, '::');
    const { created, calls } = spyOnListen();

    const failure = await new CloudFunctions(workspace).serve(port).catch((error: Error) => error);
    await release(blocker);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect((failure as Error).message).toContain(`Port ${port} is already in use`);
    expect(created.filter((server) => server.listening)).toEqual([]);
    expect(appListenHosts(created, calls).filter((host) => host === '::' || host === '0.0.0.0')).toEqual([]);
    expect(loggedLines).toEqual([]);
  });

  it('on macOS, rejects with the very same error when the wildcard probe fails for any other reason', async () => {
    pretendPlatform('darwin');
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const denied = listenError('EACCES');
    const { created, calls } = spyOnListen({ '::': denied });

    const failure = await new CloudFunctions(workspace).serve(port).catch((error: Error) => error);

    expect(failure).toBe(denied);
    expect(calls.map(({ host }) => host)).toEqual(['::']);
    expect(created.filter((server) => server.listening)).toEqual([]);
    expect(loggedLines).toEqual([]);
  });

  it('on macOS, runs no wildcard probe when given a host', async () => {
    pretendPlatform('darwin');
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const { calls } = spyOnListen();

    await new CloudFunctions(workspace).serve(port, '127.0.0.1');

    expect(calls).toEqual([{ port, host: '127.0.0.1' }]);
  });

  it('rejects with the very same error and closes the 127.0.0.1 listener when binding ::1 fails with anything else', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const denied = listenError('EACCES');
    const { created } = spyOnListen({ '::1': denied });

    const failure = await new CloudFunctions(workspace).serve(port).catch((error: Error) => error);

    expect(failure).toBe(denied);
    expect(created.filter((server) => server.listening)).toEqual([]);
    expect(await connectionOutcome('127.0.0.1', port)).toBe('ECONNREFUSED');
    expect(loggedLines).toEqual([]);
  });

  it('rejects with a port-in-use error when 127.0.0.1 is taken, leaving nothing of its own listening', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const blocker = await occupy(port, '127.0.0.1');
    const { created } = spyOnListen();

    const failure = await new CloudFunctions(workspace).serve(port).catch((error: Error) => error);
    await release(blocker);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect((failure as Error).message).toContain(String(port));
    expect((failure as Error).message).toContain('--port');
    expect(created.filter((server) => server.listening)).toEqual([]);
    expect(loggedLines).toEqual([]);
  });

  it('rejects with a port-in-use error naming the port and closes the 127.0.0.1 listener when ::1 reports the port taken', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const { created } = spyOnListen({ '::1': listenError('EADDRINUSE') });

    const failure = await new CloudFunctions(workspace).serve(port).catch((error: Error) => error);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect((failure as Error).message).toContain(`Port ${port} is already in use`);
    expect(created.filter((server) => server.listening)).toEqual([]);
    expect(await connectionOutcome('127.0.0.1', port)).toBe('ECONNREFUSED');
    expect(loggedLines).toEqual([]);
  });

  itWithIPv6('rejects with a port-in-use error and closes the 127.0.0.1 listener when something holds ::1 on the port', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const blocker = await occupy(port, '::1');
    const { created } = spyOnListen();

    const failure = await new CloudFunctions(workspace).serve(port).catch((error: Error) => error);
    await release(blocker);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect((failure as Error).message).toContain(String(port));
    expect(created.filter((server) => server.listening)).toEqual([]);
    expect(await connectionOutcome('127.0.0.1', port)).toBe('ECONNREFUSED');
    expect(loggedLines).toEqual([]);
  });

  it('binds ::1 on the port 127.0.0.1 was given and prints that port when asked for port zero', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const { calls } = spyOnListen({ '::1': listenError('EAFNOSUPPORT') });

    const servers = (await new CloudFunctions(workspace).serve(0)) as Server[];
    const { port } = servers[0].address() as AddressInfo;

    expect(port).not.toBe(0);
    expect(calls).toEqual([
      { port: 0, host: '127.0.0.1' },
      { port, host: '::1' },
    ]);
    expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://localhost:${port}`]);
  });

  it('shares one port between the loopback addresses when asked for port zero', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);

    const servers = (await new CloudFunctions(workspace).serve(0)) as Server[];
    const { port } = servers[0].address() as AddressInfo;

    expect(port).not.toBe(0);
    expect(listenersOf(servers)).toEqual(loopbackListenersOn(port));
    expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://localhost:${port}`]);
  });

  it('prints the port the server actually listens on when given a host and asked for port zero', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);

    const servers = (await new CloudFunctions(workspace).serve(0, '127.0.0.1')) as Server[];
    const { port } = servers[0].address() as AddressInfo;

    expect(port).not.toBe(0);
    expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://127.0.0.1:${port}`]);
  });

  it('listens on exactly 0.0.0.0 and answers on 127.0.0.1 when given host 0.0.0.0', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    const servers = (await new CloudFunctions(workspace).serve(port, '0.0.0.0')) as Server[];
    const response = await sendRequest(port, '/hello');

    expect(servers.map((server) => server.address())).toEqual([{ address: '0.0.0.0', family: 'IPv4', port }]);
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
    expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://0.0.0.0:${port}`]);
    expect(servers.map((server) => server.listenerCount('error'))).toEqual([0]);
  });

  itWithExternalIPv4('answers on the machine non-loopback IPv4 address when given host 0.0.0.0', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port, '0.0.0.0');
    const response = await httpGet(externalIPv4 as string, port, '/hello');

    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true });
  });

  it('listens on exactly 127.0.0.1 when given host 127.0.0.1', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    const servers = (await new CloudFunctions(workspace).serve(port, '127.0.0.1')) as Server[];
    const response = await sendRequest(port, '/hello');

    expect(listenersOf(servers)).toEqual([`127.0.0.1:${port}`]);
    expect(response.status).toBe(200);
    expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://127.0.0.1:${port}`]);
  });

  itWithExternalIPv4('refuses the machine non-loopback IPv4 address when given host 127.0.0.1', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port, '127.0.0.1');

    expect(await connectionOutcome(externalIPv4 as string, port)).toBe('ECONNREFUSED');
  });

  itWithIPv6('refuses ::1 when given host 127.0.0.1', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    await new CloudFunctions(workspace).serve(port, '127.0.0.1');

    expect(await connectionOutcome('::1', port)).toBe('ECONNREFUSED');
  });

  itWithIPv6('listens on exactly ::1 and refuses 127.0.0.1 when given host ::1', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    const servers = (await new CloudFunctions(workspace).serve(port, '::1')) as Server[];
    const response = await sendRequest(port, '/hello', { host: '::1' });

    expect(servers.map((server) => server.address())).toEqual([{ address: '::1', family: 'IPv6', port }]);
    expect(response.status).toBe(200);
    expect(await connectionOutcome('127.0.0.1', port)).toBe('ECONNREFUSED');
    expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://[::1]:${port}`]);
  });

  it('rejects with the listen error rather than falling back when an explicit ::1 is unavailable', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const unsupported = listenError('EAFNOSUPPORT');
    const { created } = spyOnListen({ '::1': unsupported });

    const failure = await new CloudFunctions(workspace).serve(port, '::1').catch((error: Error) => error);

    expect(failure).toBe(unsupported);
    expect(created).toHaveLength(1);
    expect(created.map((server) => server.listening)).toEqual([false]);
    expect(loggedLines).toEqual([]);
  });

  it('listens on one loopback address and answers when given host localhost', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();

    const servers = (await new CloudFunctions(workspace).serve(port, 'localhost')) as Server[];
    const response = await sendRequest(port, '/hello', { host: 'localhost' });

    expect(servers).toHaveLength(1);
    expect(['127.0.0.1', '::1']).toContain((servers[0].address() as AddressInfo).address);
    expect(response.status).toBe(200);
    expect(servingLinesOf(loggedLines)).toEqual([`Serving cloud functions at http://localhost:${port}`]);
  });

  it.each(['203.0.113.7', 'no-such-host.invalid'])(
    'rejects with the raw listen error, not a port-in-use error, when %s cannot be bound',
    async (host) => {
      writeFunctionFile('hello.js', HELLO_FUNCTION);
      const port = await freePort();
      const { created } = spyOnListen();

      const failure = await new CloudFunctions(workspace).serve(port, host).catch((error: Error) => error);

      expect(failure).not.toBeInstanceOf(PortInUseError);
      expect(failure).toMatchObject({ code: expect.any(String), message: expect.stringContaining(host) });
      expect((failure as NodeJS.ErrnoException).code).not.toBe('EADDRINUSE');
      expect(created.map((server) => server.listening)).toEqual([false]);
      expect(loggedLines).toEqual([]);
    },
  );

  it('rejects with a port-in-use error naming the port and the --port flag when 0.0.0.0 is taken', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);
    const port = await freePort();
    const blocker = await occupy(port, '0.0.0.0');
    const { created } = spyOnListen();

    const failure = await new CloudFunctions(workspace).serve(port, '0.0.0.0').catch((error: Error) => error);
    await release(blocker);

    expect(failure).toBeInstanceOf(PortInUseError);
    expect((failure as Error).message).toContain(String(port));
    expect((failure as Error).message).toContain('--port');
    expect(created.map((server) => server.listening)).toEqual([false]);
    expect(loggedLines).toEqual([]);
  });

  it.each(['', '   ', '0', '127.1', '0x0', 'http://localhost', 'localhost:3000', null, false, 0])(
    'rejects the invalid host %p before anything binds',
    async (host) => {
      writeFunctionFile('hello.js', HELLO_FUNCTION);
      const port = await freePort();
      const { created } = spyOnListen();

      const failure = await new CloudFunctions(workspace).serve(port, host as never).catch((error: Error) => error);

      expect(failure).toBeInstanceOf(InvalidHostError);
      expect((failure as Error).message).toBe(`Invalid host "${String(host)}". Use an IP address or a hostname.`);
      expect(created).toEqual([]);
      expect(await connectionOutcome('127.0.0.1', port)).toBe('ECONNREFUSED');
      expect(loggedLines).toEqual([]);
    },
  );

  it('leaves no error handler on any listener once serving, so a late error stays unhandled', async () => {
    writeFunctionFile('hello.js', HELLO_FUNCTION);

    const servers = (await new CloudFunctions(workspace).serve(await freePort())) as Server[];

    expect(servers.map((server) => server.listenerCount('error'))).toEqual(servers.map(() => 0));
  });
});

describe('servingUrlOf', () => {
  it.each([
    [undefined, 'http://localhost:4000'],
    ['0.0.0.0', 'http://0.0.0.0:4000'],
    ['127.0.0.1', 'http://127.0.0.1:4000'],
    ['::1', 'http://[::1]:4000'],
    ['::', 'http://[::]:4000'],
    ['localhost', 'http://localhost:4000'],
    ['my-laptop.local', 'http://my-laptop.local:4000'],
  ])('prints host %p as %s', (host, expected) => {
    expect(servingUrlOf(4000, host)).toBe(expected);
  });
});
