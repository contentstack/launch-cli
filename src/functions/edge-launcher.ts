export interface EdgeContext {
  env: Record<string, unknown>;
  waitUntil(promise: Promise<unknown>): void;
}

export type EdgeHandler = (request: Request, context: EdgeContext) => Response | Promise<Response>;

export interface EdgeExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface EdgeWorker {
  fetch(request: Request, env: Record<string, unknown>, ctx: EdgeExecutionContext): Promise<Response>;
}

export function createEdgeLauncher(handler: EdgeHandler): EdgeWorker {
  function removeAcceptEncodingFromVary(headers: Headers): void {
    const vary = headers.get('Vary');
    if (!vary) {
      return;
    }

    const remaining = vary
      .split(',')
      .map((value) => value.trim())
      .filter((value) => value.toLowerCase() !== 'accept-encoding');

    if (remaining.length === 0) {
      headers.delete('Vary');
    } else {
      headers.set('Vary', remaining.join(', '));
    }
  }

  function withForwardedAddress(request: Request & { cf?: unknown }): Request {
    delete request.cf;
    const forwarded: Request & { cf?: unknown } = new Request(request);
    if (forwarded.cf !== undefined) {
      Object.defineProperty(forwarded, 'cf', { value: undefined, configurable: true });
    }

    const connectingAddress = forwarded.headers.get('CF-Connecting-IP');
    if (!connectingAddress) {
      return forwarded;
    }

    const existing = forwarded.headers.get('x-forwarded-for');
    forwarded.headers.set('x-forwarded-for', existing ? `${existing}, ${connectingAddress}` : connectingAddress);

    return forwarded;
  }

  function markEventStreamIdentityEncoded(headers: Headers): void {
    const contentType = (headers.get('Content-Type') ?? '').toLowerCase();
    if (!contentType.includes('text/event-stream')) {
      return;
    }

    const encoding = headers.get('Content-Encoding') ?? 'identity';
    headers.set('Content-Encoding', encoding);
    if (encoding.toLowerCase() === 'identity') {
      removeAcceptEncodingFromVary(headers);
    }
  }

  function relay(body: ReadableStream): ReadableStream {
    const { readable, writable } = new TransformStream();
    body.pipeTo(writable).catch(() => undefined);

    return readable;
  }

  return {
    async fetch(request, env, ctx) {
      const context = { env, waitUntil: ctx.waitUntil.bind(ctx) };
      const response = await handler(withForwardedAddress(request), context);
      if (!(response instanceof Response)) {
        return response;
      }

      const headers = new Headers(response.headers);
      let body = response.body;
      if (env.HTTPStreamingEnabled === 'true') {
        markEventStreamIdentityEncoded(headers);
        body = body && relay(body);
      }

      return new Response(body, { status: response.status, statusText: response.statusText, headers });
    },
  };
}

export function edgeLauncherSource(bundleSpecifier: string): string {
  return [
    `import handler from ${JSON.stringify(bundleSpecifier)};`,
    createEdgeLauncher.toString(),
    'export default createEdgeLauncher(handler);',
    '',
  ].join('\n');
}
