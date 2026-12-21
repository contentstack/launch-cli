import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { createEdgeLauncher, edgeLauncherSource } from './edge-launcher';
import type { EdgeContext, EdgeHandler } from './edge-launcher';

interface Call {
  request: Request;
  context: EdgeContext;
}

interface WaitUntilCall {
  self: unknown;
  promise: Promise<unknown>;
}

function recordingHandler(respond: (call: Call) => Response | Promise<Response>): {
  handler: EdgeHandler;
  calls: Call[];
} {
  const calls: Call[] = [];
  const handler: EdgeHandler = async (request, context) => {
    const call = { request, context };
    calls.push(call);
    return respond(call);
  };

  return { handler, calls };
}

interface RecordingExecutionContext {
  ctx: { waitUntil(promise: Promise<unknown>): void };
  waitUntilCalls: WaitUntilCall[];
}

function recordingExecutionContext(): RecordingExecutionContext {
  const waitUntilCalls: WaitUntilCall[] = [];
  const ctx = {
    waitUntil(this: unknown, promise: Promise<unknown>): void {
      waitUntilCalls.push({ self: this, promise });
    },
  };

  return { ctx, waitUntilCalls };
}

function eventStream(chunks: string[], headers: Record<string, string> = {}): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    },
  });

  return new Response(body, { headers: { 'Content-Type': 'text/event-stream', ...headers } });
}

async function readChunks(response: Response): Promise<string[]> {
  const chunks: string[] = [];
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    chunks.push(part.value);
  }

  return chunks;
}

async function launch(env: Record<string, unknown>, response: Response): Promise<Response> {
  const { handler } = recordingHandler(() => response);
  const { ctx } = recordingExecutionContext();

  return createEdgeLauncher(handler).fetch(new Request('http://localhost:3000/events'), env, ctx);
}

describe('createEdgeLauncher', () => {
  it('runs the handler with a request and a context and returns its response unchanged', async () => {
    const pending = Promise.resolve('background');
    const { handler, calls } = recordingHandler(({ context }) => {
      context.waitUntil(pending);
      return new Response('ok', { status: 202, statusText: 'Accepted', headers: { 'x-test': '1' } });
    });
    const env = { HTTPStreamingEnabled: 'false', FOO: 'bar' };
    const { ctx, waitUntilCalls } = recordingExecutionContext();
    const request = new Request('http://localhost:3000/hello');

    const response = await createEdgeLauncher(handler).fetch(request, env, ctx);

    expect(calls).toHaveLength(1);
    expect(calls[0].request).toBeInstanceOf(Request);
    expect(calls[0].request.url).toBe('http://localhost:3000/hello');
    expect(calls[0].context.env).toBe(env);
    expect(waitUntilCalls).toHaveLength(1);
    expect(waitUntilCalls[0].promise).toBe(pending);
    expect(waitUntilCalls[0].self).toBe(ctx);
    expect(response.status).toBe(202);
    expect(response.statusText).toBe('Accepted');
    expect(response.headers.get('x-test')).toBe('1');
    expect(await response.text()).toBe('ok');
  });

  it('marks a streamed response as identity encoded and drops accept-encoding from vary when streaming is enabled', async () => {
    const upstream = eventStream(['data: one\n\n', 'data: two\n\n'], { Vary: 'Accept-Encoding, Origin' });

    const response = await launch({ HTTPStreamingEnabled: 'true' }, upstream);

    expect(response.headers.get('Content-Encoding')).toBe('identity');
    expect(response.headers.get('Vary')).toBe('Origin');
    expect(response.headers.get('Content-Type')).toBe('text/event-stream');
    expect(await readChunks(response)).toEqual(['data: one\n\n', 'data: two\n\n']);
  });

  it('adds no vary header to an event stream that had none when streaming is enabled', async () => {
    const upstream = eventStream(['data: one\n\n']);

    const response = await launch({ HTTPStreamingEnabled: 'true' }, upstream);

    expect(response.headers.has('Vary')).toBe(false);
    expect(response.headers.get('Content-Encoding')).toBe('identity');
    expect(await readChunks(response)).toEqual(['data: one\n\n']);
  });

  it('removes vary altogether when accept-encoding was its only value', async () => {
    const upstream = eventStream(['data: one\n\n'], { Vary: 'accept-encoding' });

    const response = await launch({ HTTPStreamingEnabled: 'true' }, upstream);

    expect(response.headers.has('Vary')).toBe(false);
    expect(response.headers.get('Content-Encoding')).toBe('identity');
  });

  it('keeps an existing content encoding and leaves vary untouched', async () => {
    const upstream = eventStream(['data: one\n\n'], { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding, Origin' });

    const response = await launch({ HTTPStreamingEnabled: 'true' }, upstream);

    expect(response.headers.get('Content-Encoding')).toBe('gzip');
    expect(response.headers.get('Vary')).toBe('Accept-Encoding, Origin');
  });

  it('adds no content encoding to a response that is not an event stream', async () => {
    const upstream = new Response('<p>hi</p>', { headers: { 'Content-Type': 'text/html', Vary: 'Accept-Encoding' } });

    const response = await launch({ HTTPStreamingEnabled: 'true' }, upstream);

    expect(response.headers.has('Content-Encoding')).toBe(false);
    expect(response.headers.get('Vary')).toBe('Accept-Encoding');
    expect(await response.text()).toBe('<p>hi</p>');
  });

  it('leaves vary untouched on a non-streamed response that is already identity encoded', async () => {
    const upstream = new Response('{}', {
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'identity', Vary: 'Accept-Encoding, Origin' },
    });

    const response = await launch({ HTTPStreamingEnabled: 'true' }, upstream);

    expect(response.headers.get('Content-Encoding')).toBe('identity');
    expect(response.headers.get('Vary')).toBe('Accept-Encoding, Origin');
  });

  it('keeps a response without a body bodiless when streaming is enabled', async () => {
    const upstream = new Response(null, { status: 204, statusText: 'No Content', headers: { 'x-test': '1' } });

    const response = await launch({ HTTPStreamingEnabled: 'true' }, upstream);

    expect(response.status).toBe(204);
    expect(response.statusText).toBe('No Content');
    expect(response.headers.get('x-test')).toBe('1');
    expect(response.body).toBeNull();
  });

  it('keeps a response without a body bodiless when streaming is not enabled', async () => {
    const upstream = new Response(null, { status: 204, statusText: 'No Content', headers: { 'x-test': '1' } });

    const response = await launch({ FOO: 'bar' }, upstream);

    expect(response.status).toBe(204);
    expect(response.statusText).toBe('No Content');
    expect(response.headers.get('x-test')).toBe('1');
    expect(response.body).toBeNull();
  });

  it('leaves an event stream untouched when the environment does not enable streaming', async () => {
    const upstream = eventStream(['data: one\n\n', 'data: two\n\n'], { Vary: 'Accept-Encoding, Origin' });

    const response = await launch({ FOO: 'bar' }, upstream);

    expect(response.headers.has('Content-Encoding')).toBe(false);
    expect(response.headers.get('Vary')).toBe('Accept-Encoding, Origin');
    expect(response.status).toBe(200);
    expect(response.statusText).toBe('');
    expect(await readChunks(response)).toEqual(['data: one\n\n', 'data: two\n\n']);
  });

  it.each(['TRUE', true, ''])(
    'leaves an event stream untouched when HTTPStreamingEnabled is %p and not the string true',
    async (enabled) => {
      const upstream = eventStream(['data: one\n\n'], { Vary: 'Accept-Encoding, Origin' });

      const response = await launch({ HTTPStreamingEnabled: enabled }, upstream);

      expect(response.headers.has('Content-Encoding')).toBe(false);
      expect(response.headers.get('Vary')).toBe('Accept-Encoding, Origin');
      expect(response.status).toBe(200);
      expect(await readChunks(response)).toEqual(['data: one\n\n']);
    },
  );

  it('rejects with the error the handler throws and calls the handler once', async () => {
    const failure = new Error('handler failed');
    const { handler, calls } = recordingHandler(() => {
      throw failure;
    });
    const { ctx, waitUntilCalls } = recordingExecutionContext();

    const result = createEdgeLauncher(handler).fetch(new Request('http://localhost:3000/boom'), {}, ctx);

    await expect(result).rejects.toBe(failure);
    expect(calls).toHaveLength(1);
    expect(calls[0].request.url).toBe('http://localhost:3000/boom');
    expect(waitUntilCalls).toEqual([]);
  });

  it('appends the connecting address to x-forwarded-for and removes cf from the request', async () => {
    const { handler, calls } = recordingHandler(() => new Response('ok'));
    const { ctx } = recordingExecutionContext();
    const request = new Request('http://localhost:3000/hello', {
      headers: { 'CF-Connecting-IP': '127.0.0.1', 'x-forwarded-for': '203.0.113.7' },
    });
    Object.defineProperty(request, 'cf', { value: { country: 'IN' }, configurable: true, enumerable: true });

    await createEdgeLauncher(handler).fetch(request, {}, ctx);

    expect(calls).toHaveLength(1);
    expect(calls[0].request.headers.get('x-forwarded-for')).toBe('203.0.113.7, 127.0.0.1');
    expect(calls[0].request.headers.get('CF-Connecting-IP')).toBe('127.0.0.1');
    expect('cf' in request).toBe(false);
    expect('cf' in calls[0].request).toBe(false);
  });

  it('hides a cf that the runtime serves from the request prototype', async () => {
    const seen: unknown[] = [];
    const { handler } = recordingHandler(({ request }) => {
      seen.push((request as Request & { cf?: unknown }).cf);
      return new Response('ok');
    });
    const { ctx } = recordingExecutionContext();
    const request = new Request('http://localhost:3000/hello', { headers: { 'CF-Connecting-IP': '127.0.0.1' } });
    Object.defineProperty(Request.prototype, 'cf', { get: () => ({ country: 'IN' }), configurable: true });

    try {
      await createEdgeLauncher(handler).fetch(request, {}, ctx);
    } finally {
      Reflect.deleteProperty(Request.prototype, 'cf');
    }

    expect(seen).toEqual([undefined]);
  });

  it('sets x-forwarded-for to the connecting address when the request had none', async () => {
    const { handler, calls } = recordingHandler(() => new Response('ok'));
    const { ctx } = recordingExecutionContext();
    const request = new Request('http://localhost:3000/hello', { headers: { 'CF-Connecting-IP': '127.0.0.1' } });

    await createEdgeLauncher(handler).fetch(request, {}, ctx);

    expect(calls).toHaveLength(1);
    expect(calls[0].request.headers.get('x-forwarded-for')).toBe('127.0.0.1');
  });

  it('adds no x-forwarded-for when the request has no connecting address', async () => {
    const { handler, calls } = recordingHandler(() => new Response('ok'));
    const { ctx } = recordingExecutionContext();
    const request = new Request('http://localhost:3000/hello');

    await createEdgeLauncher(handler).fetch(request, {}, ctx);

    expect(calls).toHaveLength(1);
    expect(calls[0].request.headers.has('x-forwarded-for')).toBe(false);
  });

  it('keeps the x-forwarded-for it was given when the request has no connecting address', async () => {
    const { handler, calls } = recordingHandler(() => new Response('ok'));
    const { ctx } = recordingExecutionContext();
    const request = new Request('http://localhost:3000/hello', { headers: { 'x-forwarded-for': '203.0.113.7' } });

    await createEdgeLauncher(handler).fetch(request, {}, ctx);

    expect(calls).toHaveLength(1);
    expect(calls[0].request.headers.get('x-forwarded-for')).toBe('203.0.113.7');
  });

  it('returns what the handler returned when it is not a response', async () => {
    const notAResponse = { status: 200 } as unknown as Response;
    const { handler } = recordingHandler(() => notAResponse);
    const { ctx } = recordingExecutionContext();

    const result = await createEdgeLauncher(handler).fetch(new Request('http://localhost:3000/'), {}, ctx);

    expect(result).toBe(notAResponse);
  });

  it('reads the content type and content encoding names without regard to case', async () => {
    const upstream = eventStream(['data: one\n\n'], {
      'Content-Type': 'Text/Event-Stream; charset=utf-8',
      'Content-Encoding': 'Identity',
      Vary: 'Accept-Encoding, Origin',
    });

    const response = await launch({ HTTPStreamingEnabled: 'true' }, upstream);

    expect(response.headers.get('Content-Encoding')).toBe('Identity');
    expect(response.headers.get('Vary')).toBe('Origin');
  });

  it('errors the client stream with the cause when the handler stream fails while streaming is enabled', async () => {
    const failure = new Error('upstream failed');
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(failure);
      },
    });
    const upstream = new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): number => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    const response = await launch({ HTTPStreamingEnabled: 'true' }, upstream);

    await expect(response.text()).rejects.toBe(failure);
    await new Promise((done) => setTimeout(done, 20));
    process.off('unhandledRejection', onUnhandled);
    expect(unhandled).toEqual([]);
  });
});

describe('edgeLauncherSource', () => {
  let workspace: string;

  beforeEach(() => {
    workspace = mkdtempSync(join(tmpdir(), 'launch-edge-launcher-'));
  });

  afterEach(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  it('builds a module that runs the default export of the bundle it imports', () => {
    writeFileSync(
      join(workspace, 'bundle.mjs'),
      'export default async function (request, context) {' +
        ' context.waitUntil(Promise.resolve());' +
        ' return new Response(`${new URL(request.url).pathname} ${context.env.FOO}`, { status: 201 }); }',
    );
    writeFileSync(join(workspace, 'launcher.mjs'), edgeLauncherSource('./bundle.mjs'));
    writeFileSync(
      join(workspace, 'run.mjs'),
      "import worker from './launcher.mjs';\n" +
        'const ctx = { waitUntil() { this.called = true; } };\n' +
        "const response = await worker.fetch(new Request('http://localhost:3000/hello'), { FOO: 'bar' }, ctx);\n" +
        'console.log(JSON.stringify({ status: response.status, body: await response.text(), waited: ctx.called }));\n',
    );

    const output = execFileSync(process.execPath, [join(workspace, 'run.mjs')], { encoding: 'utf8' });

    expect(JSON.parse(output)).toEqual({ status: 201, body: '/hello bar', waited: true });
  });
});
