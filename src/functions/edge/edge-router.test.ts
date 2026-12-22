import {
  createEdgeRouter,
  createOutboundHandler,
  EDGE_ERROR_MESSAGE,
  edgeRouterSource,
  NO_ORIGIN_MESSAGE,
} from './edge-router';
import type { Network } from './edge-router';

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

describe('edge router source', () => {
  it('is a module whose router needs nothing from the surrounding file', async () => {
    const source = edgeRouterSource();
    const router = new Function(source.replace('export default createEdgeRouter();', 'return createEdgeRouter();'))();
    const { binding } = recordingUserWorker(async () => {
      throw new Error('boom');
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    const noOrigin = await router.fetch(new Request('http://localhost:3000/'), {});
    const failed = await router.fetch(new Request('http://localhost:3000/'), { USER_WORKER: binding });

    expect(source).toContain('export default createEdgeRouter();');
    expect([noOrigin.status, await noOrigin.text()]).toEqual([502, NO_ORIGIN_MESSAGE]);
    expect([failed.status, await failed.text()]).toEqual([500, EDGE_ERROR_MESSAGE]);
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
