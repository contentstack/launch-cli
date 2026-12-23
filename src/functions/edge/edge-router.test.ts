import { match, pathToRegexp } from 'path-to-regexp';

import {
  createEdgeRouter as createRouterWith,
  createOutboundHandler,
  EDGE_ERROR_MESSAGE,
  edgeRouterSource,
  NO_ORIGIN_MESSAGE,
} from './edge-router';
import type { Network } from './edge-router';
import { createRouteRules } from './route-rules';
import type { RouteRule } from './route-rules';

function createEdgeRouter(): ReturnType<typeof createRouterWith> {
  return createRouterWith(createRouteRules({ match, pathToRegexp }));
}

interface RecordedFetch {
  url: string;
  method: string;
  init: RequestInit | undefined;
}

function recordingUserWorker(respond: () => Promise<Response>): { binding: { fetch: jest.Mock }; calls: Request[] } {
  const calls: Request[] = [];
  const binding = {
    fetch: jest.fn(async (request: Request) => {
      calls.push(request);
      return respond();
    }),
  };

  return { binding, calls };
}

function recordingNetwork(response: Response): { network: Network; calls: RecordedFetch[] } {
  const calls: RecordedFetch[] = [];
  const network: Network = async (request, init) => {
    calls.push({ url: request.url, method: request.method, init });
    return response;
  };

  return { network, calls };
}

describe('edge router', () => {
  it('hands the request to the user worker and returns its response unchanged', async () => {
    const reply = new Response('ok', { status: 200, headers: { 'x-test': '1' } });
    const { binding, calls } = recordingUserWorker(async () => reply);
    const request = new Request('http://localhost:3000/some/path?x=1', { method: 'POST', body: 'ping' });

    const response = await createEdgeRouter().fetch(request, { USER_WORKER: binding });

    expect(response).toBe(reply);
    expect(binding.fetch).toHaveBeenCalledTimes(1);
    expect(calls[0].url).toBe('http://localhost:3000/some/path?x=1');
    expect(calls[0].method).toBe('POST');
  });

  it('answers 500 CFL-0001 and logs the error when the user worker rejects', async () => {
    const failure = new Error('boom');
    const { binding } = recordingUserWorker(async () => {
      throw failure;
    });
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await createEdgeRouter().fetch(new Request('http://localhost:3000/'), { USER_WORKER: binding });

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Internal server error CFL-0001');
    expect(logged.mock.calls).toEqual([[failure]]);
  });

  it('answers 500 CFL-0001 when the user worker resolves to something that is not a response', async () => {
    const { binding } = recordingUserWorker(async () => undefined as unknown as Response);
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const response = await createEdgeRouter().fetch(new Request('http://localhost:3000/'), { USER_WORKER: binding });

    expect(response.status).toBe(500);
    expect(await response.text()).toBe('Internal server error CFL-0001');
  });

  it('overwrites a client supplied CF-Connecting-IP with 127.0.0.1 and keeps the other headers', async () => {
    const { binding, calls } = recordingUserWorker(async () => new Response('ok'));
    const request = new Request('http://localhost:3000/', {
      headers: { 'CF-Connecting-IP': '198.51.100.1', 'x-forwarded-for': '203.0.113.7' },
    });

    await createEdgeRouter().fetch(request, { USER_WORKER: binding });

    expect(calls[0].headers.get('cf-connecting-ip')).toBe('127.0.0.1');
    expect(calls[0].headers.get('x-forwarded-for')).toBe('203.0.113.7');
  });

  it('answers 502 with the no origin message when no user worker is bound', async () => {
    const response = await createEdgeRouter().fetch(new Request('http://localhost:3000/'), {});

    expect(response.status).toBe(502);
    expect(await response.text()).toBe(NO_ORIGIN_MESSAGE);
  });

  it('words both messages as the product does', () => {
    expect(NO_ORIGIN_MESSAGE).toBe('No origin. Run with --origin <url> or without --type to reach your app.');
    expect(EDGE_ERROR_MESSAGE).toBe('Internal server error CFL-0001');
  });
});

function rulesEnv(
  binding: { fetch: jest.Mock } | undefined,
  rules: { redirects?: RouteRule[]; rewrites?: RouteRule[] },
): { USER_WORKER?: { fetch: jest.Mock }; LAUNCH_RULES: { redirects: RouteRule[]; rewrites: RouteRule[] } } {
  return { USER_WORKER: binding, LAUNCH_RULES: { redirects: [], rewrites: [], ...rules } };
}

function stubOrigin(): jest.SpyInstance {
  return jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => new Response('from origin', { status: 203, headers: { 'x-origin': 'yes' } }));
}

describe('edge router rules', () => {
  it('answers a matching redirect with its status, Location and headers without running the user worker', async () => {
    const { binding } = recordingUserWorker(async () => new Response('user'));
    const redirects: RouteRule[] = [
      { source: '/old/:slug', destination: '/new/:slug', statusCode: 301, response: { headers: { 'x-moved': '1' } } },
    ];

    const response = await createEdgeRouter().fetch(
      new Request('http://localhost:3000/old/page'),
      rulesEnv(binding, { redirects }),
    );

    expect(response.status).toBe(301);
    expect(response.headers.get('Location')).toBe('http://localhost:3000/new/page');
    expect(response.headers.get('x-moved')).toBe('1');
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it('answers a matching redirect when the project has no edge function', async () => {
    const redirects: RouteRule[] = [{ source: '/old', destination: '/new', statusCode: 308 }];

    const response = await createEdgeRouter().fetch(
      new Request('http://localhost:3000/old'),
      rulesEnv(undefined, { redirects }),
    );

    expect(response.status).toBe(308);
    expect(response.headers.get('Location')).toBe('http://localhost:3000/new');
  });

  it('answers a matching rewrite from the fetched destination with the rule headers and without running the user worker', async () => {
    const { binding } = recordingUserWorker(async () => new Response('user'));
    const origin = stubOrigin();
    const rewrites: RouteRule[] = [
      {
        source: '/proxy/:path(.*)',
        destination: 'https://api.example.test/:path',
        request: { headers: { 'x-rule-header': 'from-rule' } },
        response: { headers: { 'x-rewritten': 'yes' } },
      },
    ];

    const response = await createEdgeRouter().fetch(
      new Request('http://localhost:3000/proxy/v1/items'),
      rulesEnv(binding, { rewrites }),
    );

    const sent = origin.mock.calls[0][1] as Request;
    expect(origin.mock.calls[0][0]).toBe('https://api.example.test/v1/items');
    expect(sent.headers.get('x-rule-header')).toBe('from-rule');
    expect(response.status).toBe(203);
    expect(await response.text()).toBe('from origin');
    expect(response.headers.get('x-rewritten')).toBe('yes');
    expect(response.headers.get('x-origin')).toBe('yes');
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it('runs the rewrites when a redirect leads to the request url, and skips them when a redirect answers', async () => {
    const { binding } = recordingUserWorker(async () => new Response('user'));
    const origin = stubOrigin();
    const redirects: RouteRule[] = [{ source: '/same', destination: '/same', statusCode: 308 }];
    const rewrites: RouteRule[] = [{ source: '/same', destination: 'https://api.example.test/target' }];

    const rewritten = await createEdgeRouter().fetch(
      new Request('http://localhost:3000/same'),
      rulesEnv(binding, { redirects, rewrites }),
    );
    const redirected = await createEdgeRouter().fetch(
      new Request('http://localhost:3000/other'),
      rulesEnv(binding, {
        redirects: [{ source: '/other', destination: '/moved', statusCode: 302 }],
        rewrites: [{ source: '/other', destination: 'https://api.example.test/target' }],
      }),
    );

    expect(rewritten.status).toBe(203);
    expect(redirected.status).toBe(302);
    expect(origin.mock.calls.map(([target]) => target)).toEqual(['https://api.example.test/target']);
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it('hands a request that matches no rule to the user worker', async () => {
    const reply = new Response('user');
    const { binding, calls } = recordingUserWorker(async () => reply);
    const origin = stubOrigin();
    const env = rulesEnv(binding, {
      redirects: [{ source: '/a', destination: '/b', statusCode: 308 }],
      rewrites: [{ source: '/c', destination: '/d' }],
    });

    const response = await createEdgeRouter().fetch(new Request('http://localhost:3000/elsewhere'), env);

    expect(response).toBe(reply);
    expect(calls[0].headers.get('cf-connecting-ip')).toBe('127.0.0.1');
    expect(origin).not.toHaveBeenCalled();
  });

  it('answers 502 with the no origin message when no rule matches and no user worker is bound', async () => {
    const env = rulesEnv(undefined, { redirects: [{ source: '/a', destination: '/b', statusCode: 308 }] });

    const response = await createEdgeRouter().fetch(new Request('http://localhost:3000/elsewhere'), env);

    expect(response.status).toBe(502);
    expect(await response.text()).toBe(NO_ORIGIN_MESSAGE);
  });

  it('answers 502 with the no origin message for a rewrite to the serving origin, without a fetch or the user worker', async () => {
    const { binding } = recordingUserWorker(async () => new Response('user'));
    const origin = stubOrigin();
    const rewrites: RouteRule[] = [{ source: '/local', destination: 'http://app.localhost:3000/elsewhere' }];

    const response = await createEdgeRouter().fetch(
      new Request('http://app.localhost:3000/local'),
      rulesEnv(binding, { rewrites }),
    );

    expect(response.status).toBe(502);
    expect(await response.text()).toBe(NO_ORIGIN_MESSAGE);
    expect(origin).not.toHaveBeenCalled();
    expect(binding.fetch).not.toHaveBeenCalled();
  });

  it('answers 500 CFL-0001 and logs the error when the rewrite fetch rejects', async () => {
    const failure = new Error('network down');
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(failure);
    const logged = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const { binding } = recordingUserWorker(async () => new Response('user'));
    const env = rulesEnv(binding, { rewrites: [{ source: '/a', destination: 'https://api.example.test/b' }] });

    const response = await createEdgeRouter().fetch(new Request('http://localhost:3000/a'), env);

    expect(response.status).toBe(500);
    expect(await response.text()).toBe(EDGE_ERROR_MESSAGE);
    expect(logged.mock.calls).toEqual([[failure]]);
    expect(binding.fetch).not.toHaveBeenCalled();
  });
});

describe('edge router source', () => {
  it('is a module whose router needs nothing from the surrounding file', async () => {
    const source = edgeRouterSource();
    const tail = 'export default createEdgeRouter(createRouteRules(pathToRegexpLibrary));';
    const router = new Function(
      source.replace(tail, 'return createEdgeRouter(createRouteRules(pathToRegexpLibrary));'),
    )();
    const { binding } = recordingUserWorker(async () => {
      throw new Error('boom');
    });
    const origin = stubOrigin();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const rules = {
      redirects: [{ source: '/old/:slug', destination: '/new/:slug', statusCode: 301 }],
      rewrites: [{ source: '/api/:path(.*)', destination: 'https://api.example.test/:path' }],
    };

    const noOrigin = await router.fetch(new Request('http://localhost:3000/'), {});
    const local = await router.fetch(new Request('http://localhost:3000/local'), {
      LAUNCH_RULES: { redirects: [], rewrites: [{ source: '/local', destination: '/elsewhere' }] },
    });
    const failed = await router.fetch(new Request('http://localhost:3000/'), { USER_WORKER: binding });
    const redirected = await router.fetch(new Request('http://localhost:3000/old/page'), { LAUNCH_RULES: rules });
    const rewritten = await router.fetch(new Request('http://localhost:3000/api/v1/items'), { LAUNCH_RULES: rules });

    expect(source).toContain(tail);
    expect([noOrigin.status, await noOrigin.text()]).toEqual([502, NO_ORIGIN_MESSAGE]);
    expect([local.status, await local.text()]).toEqual([502, NO_ORIGIN_MESSAGE]);
    expect([failed.status, await failed.text()]).toEqual([500, EDGE_ERROR_MESSAGE]);
    expect([redirected.status, redirected.headers.get('Location')]).toEqual([301, 'http://localhost:3000/new/page']);
    expect([rewritten.status, await rewritten.text()]).toEqual([203, 'from origin']);
    expect(origin.mock.calls.map(([target]) => target)).toEqual(['https://api.example.test/v1/items']);
  });
});

describe('edge outbound handler', () => {
  it.each(['http://localhost:4310/a?b=1', 'http://127.0.0.1:4310/a', 'http://[::1]:4310/a'])(
    'answers 502 with the no origin message for the request to the serve host and port %s without reaching the network',
    async (url) => {
      const { network, calls } = recordingNetwork(new Response('from network'));

      const response = await createOutboundHandler(() => 4310, network)(new Request(url));

      expect(response.status).toBe(502);
      expect(await response.text()).toBe(NO_ORIGIN_MESSAGE);
      expect(calls).toEqual([]);
    },
  );

  it.each([
    ['POST', 'https://api.example.test/v1?q=1'],
    ['GET', 'http://127.0.0.1:4311/x'],
    ['GET', 'http://example.test:4310/x'],
  ])('sends %s %s to the network and returns its response', async (method, url) => {
    const reply = new Response('from network', { status: 203 });
    const { network, calls } = recordingNetwork(reply);
    const init = method === 'POST' ? { method, body: 'payload' } : { method };

    const response = await createOutboundHandler(() => 4310, network)(new Request(url, init));

    expect(response).toBe(reply);
    expect(calls).toEqual([{ url, method, init: { redirect: 'manual' } }]);
  });

  it('judges the port when the request is made, so a port chosen after start is honoured', async () => {
    let servingPort = 0;
    const { network, calls } = recordingNetwork(new Response('from network'));
    const handler = createOutboundHandler(() => servingPort, network);
    servingPort = 54123;

    const local = await handler(new Request('http://localhost:54123/'));

    expect(local.status).toBe(502);
    expect(calls).toEqual([]);
  });

  it('treats a url with no port as port 80 and 443 for https', async () => {
    const { network, calls } = recordingNetwork(new Response('from network'));
    const handler = createOutboundHandler(() => 80, network);

    const plain = await handler(new Request('http://localhost/'));
    const secure = await handler(new Request('https://localhost/'));

    expect(plain.status).toBe(502);
    expect(secure.status).toBe(200);
    expect(calls).toEqual([{ url: 'https://localhost/', method: 'GET', init: { redirect: 'manual' } }]);
  });
});
