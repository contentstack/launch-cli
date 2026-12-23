import type { HttpPayloadTransform } from './launch-json';

export interface RouteRule {
  source: string;
  destination: string;
  statusCode?: number;
  request?: HttpPayloadTransform;
  response?: HttpPayloadTransform;
}

export interface PathToRegexpLibrary {
  match(path: string): (input: string) => false | { params: object };
  pathToRegexp(path: string): RegExp;
}

export type HandleRules = (request: Request, rules: RouteRule[], isRedirect: boolean) => Promise<Response | null>;

export function createRouteRules(library: PathToRegexpLibrary): HandleRules {
  const REGEX_CHARACTERS = /[*?()]/;
  const PARAM_PLACEHOLDER = 'launch-param-placeholder';
  const AUTHORITY = /^([^/?#]*:)?\/\/[^/?#]*/;
  const NO_ORIGIN_MESSAGE = 'No origin. Run with --origin <url> or without --type to reach your app.';

  function fillParams(destination: string, params: Record<string, string>, valueOf: (value: string) => string): string {
    let filled = destination;
    for (const [name, value] of Object.entries(params)) {
      filled = filled.split(`:${name}`).join(valueOf(value));
    }

    return filled;
  }

  function leavesTheVisitorSite(
    destination: string,
    params: Record<string, string>,
    requestUrl: URL,
    newUrl: URL,
  ): boolean {
    if (newUrl.origin === requestUrl.origin) {
      return false;
    }

    try {
      return (
        new URL(
          fillParams(destination, params, () => PARAM_PLACEHOLDER),
          requestUrl,
        ).origin === requestUrl.origin
      );
    } catch {
      return false;
    }
  }

  function authorityOf(destination: string): string {
    const found = AUTHORITY.exec(destination);

    return found ? found[0] : '';
  }

  function refusalOf(destination: string, params: Record<string, string>, requestUrl: URL, newUrl: URL): string | null {
    const authority = authorityOf(destination);
    if (authority !== '' && fillParams(authority, params, () => PARAM_PLACEHOLDER) !== authority) {
      return 'takes its scheme or host from the request';
    }

    const protocol = authority === '' ? newUrl.protocol : new URL(authority, requestUrl).protocol;
    if (protocol !== 'http:' && protocol !== 'https:') {
      return 'is not an http or https url';
    }

    if (authority === '' && newUrl.origin !== requestUrl.origin) {
      return 'takes its scheme or host from the request';
    }

    return null;
  }

  function targetOf(destination: string, params: Record<string, string>, requestUrl: URL, newUrl: URL): URL {
    const authority = authorityOf(destination);
    if (authority === '') {
      return newUrl;
    }

    return new URL(
      new URL(authority, requestUrl).origin + fillParams(destination.slice(authority.length), params, (value) => value),
    );
  }

  function pathNameOf(source: string): string {
    if (source.startsWith('http://') || source.startsWith('https://')) {
      return new URL(source).pathname;
    }

    return source;
  }

  function fullPathOf(requestUrl: URL): string {
    return requestUrl.pathname + requestUrl.search + requestUrl.hash;
  }

  function setHeaders(headers: Headers, transform: HttpPayloadTransform | undefined): void {
    const values = transform && transform.headers;
    for (const name in values) {
      headers.set(name, String(values[name]));
    }
  }

  return async (request, rules, isRedirect) => {
    const requestUrl = new URL(request.url);
    const fullPath = fullPathOf(requestUrl);

    for (const rule of rules) {
      const destination = rule.destination.replace(/\\/g, '');
      if (REGEX_CHARACTERS.test(rule.source) && !library.pathToRegexp(rule.source).test(fullPath)) {
        continue;
      }

      const matched = library.match(pathNameOf(rule.source))(fullPath);
      if (!matched) {
        continue;
      }

      const params = matched.params as Record<string, string>;
      const newUrl = new URL(
        fillParams(destination, params, (value) => value),
        requestUrl,
      );
      if (leavesTheVisitorSite(destination, params, requestUrl, newUrl)) {
        console.warn(
          `Route rules: refused ${isRedirect ? 'redirect' : 'rewrite'} "${rule.source}": ` +
            `its destination left the site for ${newUrl.host}`,
        );

        return null;
      }

      if (isRedirect) {
        if (newUrl.href === requestUrl.href) {
          return null;
        }

        const headers = new Headers({ Location: newUrl.href });
        setHeaders(headers, rule.response);

        return new Response(null, { status: rule.statusCode, headers });
      }

      const reason = refusalOf(destination, params, requestUrl, newUrl);
      if (reason !== null) {
        console.warn(`Route rules: refused rewrite "${rule.source}": its destination ${reason}`);

        return null;
      }

      const target = targetOf(destination, params, requestUrl, newUrl);
      if (target.origin === requestUrl.origin) {
        return new Response(NO_ORIGIN_MESSAGE, { status: 502 });
      }

      const rewritten = new Request(request);
      setHeaders(rewritten.headers, rule.request);
      const fetched = await fetch(target.href, rewritten);
      const answer = new Response(fetched.body, fetched);
      setHeaders(answer.headers, rule.response);

      return answer;
    }

    return null;
  };
}
