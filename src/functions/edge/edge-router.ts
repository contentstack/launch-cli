import { readFileSync } from 'fs';

import { createRouteRules } from './route-rules';
import type { HandleRules, RouteRule } from './route-rules';

export const NO_ORIGIN_MESSAGE = 'No origin. Run with --origin <url> or without --type to reach your app.';
export const EDGE_ERROR_MESSAGE = 'Internal server error CFL-0001';

const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];
const DEFAULT_PORTS: Record<string, number> = { 'http:': 80, 'https:': 443 };

export type Network = (request: Request, init?: RequestInit) => Promise<Response>;

export interface EdgeRules {
  redirects: RouteRule[];
  rewrites: RouteRule[];
}

export interface EdgeRouterEnv {
  USER_WORKER?: { fetch(request: Request): Promise<Response> };
  LAUNCH_RULES?: EdgeRules;
}

export interface EdgeRouter {
  fetch(request: Request, env: EdgeRouterEnv): Promise<Response>;
}

export function createEdgeRouter(handleRules: HandleRules): EdgeRouter {
  return {
    async fetch(request, env) {
      try {
        const rules = env.LAUNCH_RULES;
        const ruled =
          rules === undefined
            ? null
            : (await handleRules(request, rules.redirects, true)) ||
              (await handleRules(request, rules.rewrites, false));
        if (ruled) {
          return ruled;
        }

        if (!env.USER_WORKER) {
          return new Response('No origin. Run with --origin <url> or without --type to reach your app.', {
            status: 502,
          });
        }

        const headers = new Headers(request.headers);
        headers.set('CF-Connecting-IP', '127.0.0.1');
        const response = await env.USER_WORKER.fetch(new Request(request, { headers }));
        if (response instanceof Response) {
          return response;
        }

        throw new TypeError('The edge function did not return a Response.');
      } catch (error) {
        console.error(error);

        return new Response('Internal server error CFL-0001', { status: 500 });
      }
    },
  };
}

function pathToRegexpSource(): string {
  const library = readFileSync(require.resolve('path-to-regexp'), 'utf8');

  return `const pathToRegexpLibrary = (function (exports) {\n${library}\nreturn exports;\n})({});`;
}

export function edgeRouterSource(): string {
  return [
    pathToRegexpSource(),
    createRouteRules.toString(),
    createEdgeRouter.toString(),
    'export default createEdgeRouter(createRouteRules(pathToRegexpLibrary));',
    '',
  ].join('\n');
}

function noOrigin(): Response {
  return new Response(NO_ORIGIN_MESSAGE, { status: 502 });
}

export function createOutboundHandler(servingPort: () => number, network: Network): Network {
  return async (request) => {
    const url = new URL(request.url);
    const port = url.port === '' ? DEFAULT_PORTS[url.protocol] : Number(url.port);

    if (LOCAL_HOSTNAMES.includes(url.hostname) && port === servingPort()) {
      return noOrigin();
    }

    return network(request, { redirect: 'manual' });
  };
}
