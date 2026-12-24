import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

export interface LauncherScenarios {
  hello: { status: number; body: string; waited: boolean };
  stream: { contentEncoding: string | null; vary: string | null; body: string };
  streamVaryOnlyAcceptEncoding: { contentEncoding: string | null; vary: string | null };
  forwarded: { forwardedFor: string | null; cfSeen: boolean };
  notAResponse: unknown;
}

export interface RouterScenarios {
  redirect: { status: number; location: string | null; moved: string | null };
  rewrite: { status: number; body: string; rewritten: string | null; fetched: string; sent: string | null };
  unmatched: { body: string; connectingIp: string | null };
}

const BUNDLE_SOURCE = `
export default async function (request, context) {
  const pathname = new URL(request.url).pathname;
  const encoder = new TextEncoder();
  if (pathname === '/stream' || pathname === '/stream-vary-only') {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: one\\n\\n'));
        controller.enqueue(encoder.encode('data: two\\n\\n'));
        controller.close();
      },
    });
    const vary = pathname === '/stream' ? 'Accept-Encoding, Origin' : 'accept-encoding';
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream', Vary: vary } });
  }
  if (pathname === '/forwarded') {
    return new Response(JSON.stringify({ forwardedFor: request.headers.get('x-forwarded-for'), cfSeen: request.cf !== undefined }));
  }
  if (pathname === '/not-a-response') {
    return { not: 'a response' };
  }
  context.waitUntil(Promise.resolve());
  return new Response(pathname + ' ' + context.env.FOO, { status: 201 });
}
`;

const RUN_SOURCE = `
import worker from './launcher.mjs';

const ctx = { waitUntil() { this.called = true; } };
const origin = 'http://localhost:3000';

const hello = await worker.fetch(new Request(origin + '/hello'), { FOO: 'bar' }, ctx);
const helloResult = { status: hello.status, body: await hello.text(), waited: ctx.called === true };

const streaming = { HTTPStreamingEnabled: 'true' };
const stream = await worker.fetch(new Request(origin + '/stream'), streaming, ctx);
const streamResult = {
  contentEncoding: stream.headers.get('content-encoding'),
  vary: stream.headers.get('vary'),
  body: await stream.text(),
};
const varyOnly = await worker.fetch(new Request(origin + '/stream-vary-only'), streaming, ctx);
const varyOnlyResult = { contentEncoding: varyOnly.headers.get('content-encoding'), vary: varyOnly.headers.get('vary') };
await varyOnly.text();

Object.defineProperty(Request.prototype, 'cf', { get: () => ({ country: 'IN' }), configurable: true });
const forwardedRequest = new Request(origin + '/forwarded', {
  headers: { 'CF-Connecting-IP': '127.0.0.1', 'x-forwarded-for': '203.0.113.7' },
});
const forwarded = await (await worker.fetch(forwardedRequest, {}, ctx)).json();

const raw = await worker.fetch(new Request(origin + '/not-a-response'), {}, ctx);

console.log(JSON.stringify({
  hello: helloResult,
  stream: streamResult,
  streamVaryOnlyAcceptEncoding: varyOnlyResult,
  forwarded,
  notAResponse: raw,
}));
`;

export function runGeneratedLauncher(launcherSource: string): LauncherScenarios {
  const workspace = mkdtempSync(join(tmpdir(), 'launch-edge-launcher-'));
  try {
    writeFileSync(join(workspace, 'bundle.mjs'), BUNDLE_SOURCE);
    writeFileSync(join(workspace, 'launcher.mjs'), launcherSource);
    writeFileSync(join(workspace, 'run.mjs'), RUN_SOURCE);

    return JSON.parse(execFileSync(process.execPath, [join(workspace, 'run.mjs')], { encoding: 'utf8' }));
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

export const EXPECTED_LAUNCHER_SCENARIOS: LauncherScenarios = {
  hello: { status: 201, body: '/hello bar', waited: true },
  stream: { contentEncoding: 'identity', vary: 'Origin', body: 'data: one\n\ndata: two\n\n' },
  streamVaryOnlyAcceptEncoding: { contentEncoding: 'identity', vary: null },
  forwarded: { forwardedFor: '203.0.113.7, 127.0.0.1', cfSeen: false },
  notAResponse: { not: 'a response' },
};

const ROUTER_RUN_SOURCE = `
import router from './router.mjs';

const fetched = [];
globalThis.fetch = async (url, request) => {
  fetched.push({ url, value: request.headers.get('x-rule-header') });
  return new Response('from origin', { status: 203 });
};

const env = {
  LAUNCH_RULES: {
    redirects: [{ source: '/old/:slug', destination: '/new/:slug', statusCode: 301, response: { headers: { 'x-moved': '1' } } }],
    rewrites: [
      {
        source: '/api/:path(.*)',
        destination: 'https://api.example.test/:path',
        request: { headers: { 'x-rule-header': 'from-rule' } },
        response: { headers: { 'x-rewritten': 'yes' } },
      },
    ],
  },
  USER_WORKER: { fetch: async (request) => new Response('user ' + request.headers.get('cf-connecting-ip')) },
};
const origin = 'http://localhost:3000';

const redirect = await router.fetch(new Request(origin + '/old/page'), env);
const rewrite = await router.fetch(new Request(origin + '/api/v1/items'), env);
const unmatched = await router.fetch(new Request(origin + '/elsewhere'), env);

console.log(JSON.stringify({
  redirect: { status: redirect.status, location: redirect.headers.get('Location'), moved: redirect.headers.get('x-moved') },
  rewrite: {
    status: rewrite.status,
    body: await rewrite.text(),
    rewritten: rewrite.headers.get('x-rewritten'),
    fetched: fetched[0].url,
    sent: fetched[0].value,
  },
  unmatched: { body: await unmatched.text(), connectingIp: unmatched.headers.get('cf-connecting-ip') },
}));
`;

export function runGeneratedRouter(routerSource: string): RouterScenarios {
  const workspace = mkdtempSync(join(tmpdir(), 'launch-edge-router-'));
  try {
    writeFileSync(join(workspace, 'router.mjs'), routerSource);
    writeFileSync(join(workspace, 'run.mjs'), ROUTER_RUN_SOURCE);

    return JSON.parse(execFileSync(process.execPath, [join(workspace, 'run.mjs')], { encoding: 'utf8' }));
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
}

export const EXPECTED_ROUTER_SCENARIOS: RouterScenarios = {
  redirect: { status: 301, location: 'http://localhost:3000/new/page', moved: '1' },
  rewrite: {
    status: 203,
    body: 'from origin',
    rewritten: 'yes',
    fetched: 'https://api.example.test/v1/items',
    sent: 'from-rule',
  },
  unmatched: { body: 'user 127.0.0.1', connectingIp: null },
};
