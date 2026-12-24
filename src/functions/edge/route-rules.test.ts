import { match, pathToRegexp } from 'path-to-regexp';

import { NO_ORIGIN_MESSAGE } from './edge-router';
import { createRouteRules } from './route-rules';
import type { RouteRule } from './route-rules';

const handleRules = createRouteRules({ match, pathToRegexp });

interface RedirectCase {
  name: string;
  rules: RouteRule[];
  url: string;
  status: number | undefined;
  location: string | undefined;
}

const SPECIAL_CHARACTER_REDIRECTS: RouteRule[] = [
  { source: '/old-blog/:slug', destination: '/news/:slug', statusCode: 301 },
  { source: '/test/path/#hash', destination: '/search/?q=path/#hash', statusCode: 301 },
  { source: '/medications/doxycycline/#s5', destination: '/search\\?q=doxycycline/#s5', statusCode: 301 },
  { source: '/blogs/#hash/path\\?q=test', destination: '/blogs/#hash', statusCode: 301 },
  { source: '/blogs/path/path\\?q=test#hash', destination: '/blogs/#hash', statusCode: 301 },
  { source: '/news/index.html\\?pageindex=1', destination: '/newsroom/index/', statusCode: 301 },
  { source: '/news/index-.html\\?pageindex=1', destination: '/newsroom/index/', statusCode: 301 },
];

const REDIRECT_CASES: RedirectCase[] = [
  {
    name: 'a named parameter into the destination',
    rules: SPECIAL_CHARACTER_REDIRECTS,
    url: 'http://example.com/old-blog/hello',
    status: 301,
    location: 'http://example.com/news/hello',
  },
  {
    name: 'a source with a hash',
    rules: SPECIAL_CHARACTER_REDIRECTS,
    url: 'http://example.com/test/path/#hash',
    status: 301,
    location: 'http://example.com/search/?q=path/#hash',
  },
  {
    name: 'an escaped question mark in the destination',
    rules: SPECIAL_CHARACTER_REDIRECTS,
    url: 'http://example.com/medications/doxycycline/#s5',
    status: 301,
    location: 'http://example.com/search?q=doxycycline/#s5',
  },
  {
    name: 'a hash before an escaped query in the source',
    rules: SPECIAL_CHARACTER_REDIRECTS,
    url: 'http://example.com/blogs/#hash/path?q=test',
    status: 301,
    location: 'http://example.com/blogs/#hash',
  },
  {
    name: 'a query before a hash in the source',
    rules: SPECIAL_CHARACTER_REDIRECTS,
    url: 'http://example.com/blogs/path/path?q=test#hash',
    status: 301,
    location: 'http://example.com/blogs/#hash',
  },
  {
    name: 'a dotted path with an escaped query',
    rules: SPECIAL_CHARACTER_REDIRECTS,
    url: 'http://example.com/news/index.html?pageindex=1',
    status: 301,
    location: 'http://example.com/newsroom/index/',
  },
  {
    name: 'a hyphenated dotted path with an escaped query',
    rules: SPECIAL_CHARACTER_REDIRECTS,
    url: 'http://example.com/news/index-.html?pageindex=1',
    status: 301,
    location: 'http://example.com/newsroom/index/',
  },
  {
    name: 'a temporary 302 to another host',
    rules: [{ source: '/old-contact', destination: 'http://another-site.com/new-contact', statusCode: 302 }],
    url: 'http://example.com/old-contact',
    status: 302,
    location: 'http://another-site.com/new-contact',
  },
  {
    name: 'a temporary 307',
    rules: [{ source: '/old-products', destination: '/new-products', statusCode: 307 }],
    url: 'http://example.com/old-products',
    status: 307,
    location: 'http://example.com/new-products',
  },
  {
    name: 'a path with special characters kept by a custom group',
    rules: [{ source: '/:path((?!.*\\?).*[^/]$)', destination: '/:path/', statusCode: 308 }],
    url: 'https://example.com/some-uri/containing/special-chars',
    status: 308,
    location: 'https://example.com/some-uri/containing/special-chars/',
  },
  {
    name: 'search parameters in the source',
    rules: [
      { source: '/:path((?!excluded-uri).+)\\?posts=:search(.+)', destination: '/:path/:search', statusCode: 301 },
    ],
    url: 'https://example.com/blogs?posts=blah',
    status: 301,
    location: 'https://example.com/blogs/blah',
  },
  {
    name: 'a source holding a complete url, matched on its path',
    rules: [{ source: 'https://example2.com/old-contact-us', destination: '/new-contact-us', statusCode: 308 }],
    url: 'https://example.com/old-contact-us',
    status: 308,
    location: 'https://example.com/new-contact-us',
  },
  {
    name: 'a catch-all parameter',
    rules: [{ source: '/:path(.*)', destination: '/new/:path', statusCode: 308 }],
    url: 'https://example.com/a/b',
    status: 308,
    location: 'https://example.com/new/a/b',
  },
  {
    name: 'the first of two matching rules',
    rules: [
      { source: '/same', destination: '/first', statusCode: 301 },
      { source: '/same', destination: '/second', statusCode: 302 },
    ],
    url: 'https://example.com/same',
    status: 301,
    location: 'https://example.com/first',
  },
  {
    name: 'a later rule when an earlier one does not match',
    rules: [
      { source: '/other', destination: '/first', statusCode: 301 },
      { source: '/same', destination: '/second', statusCode: 302 },
    ],
    url: 'https://example.com/same',
    status: 302,
    location: 'https://example.com/second',
  },
  {
    name: 'no source matching the request',
    rules: [{ source: '/old-contact-us', destination: '/new-contact-us', statusCode: 308 }],
    url: 'http://example.com/some-route',
    status: undefined,
    location: undefined,
  },
  {
    name: 'a destination equal to the request url',
    rules: [{ source: '/old-contact-us', destination: '/old-contact-us', statusCode: 308 }],
    url: 'http://example.com/old-contact-us',
    status: undefined,
    location: undefined,
  },
  {
    name: 'a negative lookahead excluding the request',
    rules: [{ source: '/((?!platform-overview|pricing|_next).+)', destination: '/new-contact', statusCode: 302 }],
    url: 'http://example.com/platform-overview',
    status: undefined,
    location: undefined,
  },
];

describe('redirect rules', () => {
  it.each(REDIRECT_CASES)('answers $status with location $location for $name', async (rule) => {
    const request = new Request(rule.url);

    const response = await handleRules(request, rule.rules, true);

    expect(response?.status).toBe(rule.status);
    expect(response?.headers.get('Location') ?? undefined).toBe(rule.location);
  });
});

describe('redirect response headers', () => {
  it('adds the rule response headers next to Location and lets a rule header replace Location', async () => {
    const rules: RouteRule[] = [
      {
        source: '/hello',
        destination: '/world',
        statusCode: 301,
        response: { headers: { 'x-server': 'contentfly', 'x-robots-tag': 'index, follow' } },
      },
      {
        source: '/own-location',
        destination: '/world',
        statusCode: 301,
        response: { headers: { location: 'https://elsewhere.test/' } },
      },
    ];

    const plain = await handleRules(new Request('https://example.com/hello'), rules, true);
    const replaced = await handleRules(new Request('https://example.com/own-location'), rules, true);

    expect(plain?.status).toBe(301);
    expect(plain?.headers.get('Location')).toBe('https://example.com/world');
    expect(plain?.headers.get('x-server')).toBe('contentfly');
    expect(plain?.headers.get('x-robots-tag')).toBe('index, follow');
    expect(replaced?.headers.get('Location')).toBe('https://elsewhere.test/');
  });
});

interface RewriteCase {
  name: string;
  rule: RouteRule;
  url: string;
  fetched: string | undefined;
}

const REWRITE_CASES: RewriteCase[] = [
  {
    name: 'a dynamic rewrite',
    rule: { source: '/old-page/:slug', destination: 'https://backend.test/new-page/:slug' },
    url: 'http://example.com/old-page/about-us',
    fetched: 'https://backend.test/new-page/about-us',
  },
  {
    name: 'a parameter value holding replacement patterns',
    rule: { source: '/old-page/:slug', destination: 'https://backend.test/new-page/:slug' },
    url: 'http://example.com/old-page/a.b+c(d)$&e',
    fetched: 'https://backend.test/new-page/a.b+c(d)$&e',
  },
  {
    name: 'a static rewrite',
    rule: { source: '/old-page', destination: 'https://backend.test/new-page' },
    url: 'http://example.com/old-page',
    fetched: 'https://backend.test/new-page',
  },
  {
    name: 'a regex source',
    rule: { source: '/((?!platform-overview|pricing|_next).+)', destination: 'https://backend.test/new-page' },
    url: 'http://example.com/old-page',
    fetched: 'https://backend.test/new-page',
  },
  {
    name: 'a negative lookahead excluding the request',
    rule: { source: '/((?!platform-overview|pricing|_next).+)', destination: 'https://backend.test/new-contact' },
    url: 'http://example.com/platform-overview',
    fetched: undefined,
  },
  {
    name: 'no source matching the request',
    rule: { source: '/old-category/:category', destination: '/new-category/:category' },
    url: 'http://example.com/some-route',
    fetched: undefined,
  },
  {
    name: 'a path with special characters sent to an external host',
    rule: {
      source: '/:path((?!platform-overview|pricing|_next).+)',
      destination: 'https://some-reverse-proxy-host.com/:path',
    },
    url: 'https://example.com/increase-revenue',
    fetched: 'https://some-reverse-proxy-host.com/increase-revenue',
  },
  {
    name: 'search parameters in the source',
    rule: {
      source: '/:path((?!platform-overview|pricing|_next|forms2).+)\\?id=:search(.+)',
      destination: 'https://backend.test/api/:path/:search',
    },
    url: 'https://example.com/resource?id=blah',
    fetched: 'https://backend.test/api/resource/blah',
  },
  {
    name: 'a source holding a complete url, matched on its path',
    rule: { source: 'https://example2.com/old-page', destination: 'https://backend.test/new-page' },
    url: 'https://example.com/old-page',
    fetched: 'https://backend.test/new-page',
  },
  {
    name: 'a catch-all parameter',
    rule: { source: '/:url(.*)', destination: 'https://backend.test/:url' },
    url: 'http://example.com/old-page/about-us',
    fetched: 'https://backend.test/old-page/about-us',
  },
];

function stubOrigin(): jest.SpyInstance {
  return jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => new Response('origin body', { status: 200, headers: { 'x-origin': 'yes' } }));
}

describe('rewrite rules', () => {
  it.each(REWRITE_CASES)('fetches $fetched for $name', async ({ rule, url, fetched }) => {
    const origin = stubOrigin();

    const response = await handleRules(new Request(url), [rule], false);

    expect(origin.mock.calls.map(([target]) => target)).toEqual(fetched === undefined ? [] : [fetched]);
    expect(response === null).toBe(fetched === undefined);
  });

  it('returns the fetched response with the rule response headers and the request method and body', async () => {
    const origin = stubOrigin();
    const rule: RouteRule = {
      source: '/old-page',
      destination: 'https://backend.test/new-page',
      response: { headers: { 'x-server': 'contentfly', 'x-origin': 'overridden' } },
    };
    const request = new Request('https://example.com/old-page', {
      method: 'POST',
      body: 'payload',
      headers: { 'content-type': 'text/plain' },
    });

    const response = await handleRules(request, [rule], false);

    const sent = origin.mock.calls[0][1] as Request;
    expect(response?.status).toBe(200);
    expect(await response?.text()).toBe('origin body');
    expect(response?.headers.get('x-server')).toBe('contentfly');
    expect(response?.headers.get('x-origin')).toBe('overridden');
    expect(sent.method).toBe('POST');
    expect(await sent.text()).toBe('payload');
    expect(sent.headers.get('content-type')).toBe('text/plain');
  });

  it('sends the rule request headers and keeps the visitor ones', async () => {
    const origin = stubOrigin();
    const rule: RouteRule = {
      source: '/old-page',
      destination: 'https://backend.test/new-page',
      request: { headers: { 'x-added': 'from rule header', 'x-visitor': 'from rule' } },
    };
    const request = new Request('https://example.com/old-page', {
      headers: { 'x-visitor': 'from visitor', accept: '*/*' },
    });

    await handleRules(request, [rule], false);

    const sent = origin.mock.calls[0][1] as Request;
    expect(sent.headers.get('x-added')).toBe('from rule header');
    expect(sent.headers.get('x-visitor')).toBe('from rule');
    expect(sent.headers.get('accept')).toBe('*/*');
  });

  it('fetches only for the first matching rule', async () => {
    const origin = stubOrigin();
    const rules: RouteRule[] = [
      { source: '/other', destination: '/skipped' },
      { source: '/same', destination: 'https://backend.test/first' },
      { source: '/same', destination: 'https://backend.test/second' },
    ];

    await handleRules(new Request('https://example.com/same'), rules, false);

    expect(origin.mock.calls.map(([target]) => target)).toEqual(['https://backend.test/first']);
  });
});

const CATCH_ALL: RouteRule = { source: '/:path(.*)', destination: '/:path' };

const REFUSED_REWRITE_CASES: [string, RouteRule, string][] = [
  ['a captured value starting with a slash', CATCH_ALL, 'https://example.com//attacker.example/collect'],
  [
    'a prefixed wildcard',
    { source: '/r/:path(.*)', destination: '/:path' },
    'https://example.com/r//attacker.example/collect',
  ],
  [
    'a path after the captured value',
    { source: '/:path(.*)', destination: '/:path/index.html' },
    'https://example.com//attacker.example',
  ],
  [
    'a second captured value',
    { source: '/:a(.*)/:b', destination: '/:a/:b' },
    'https://example.com//attacker.example/collect',
  ],
  [
    'a captured scheme',
    { source: '/r/:path(.*)', destination: ':path' },
    'https://example.com/r/http:/attacker.example/collect',
  ],
];

const HOST_CASES: [string, RouteRule, string, string][] = [
  [
    'a captured value holding a double slash inside the path',
    { source: '/f/:path(.*)', destination: 'https://api.partner.com/files/:path' },
    'https://example.com/f//attacker.example/collect',
    'https://api.partner.com/files//attacker.example/collect',
  ],
  [
    'a captured value starting with an at sign inside the path',
    { source: '/f/:path(.*)', destination: 'https://api.partner.com/files/:path' },
    'https://example.com/f/@attacker.example',
    'https://api.partner.com/files/@attacker.example',
  ],
  [
    'a scheme-relative destination on a plain http request',
    { source: '/old', destination: '//backend.test:8080/new?a=1#top' },
    'http://example.com/old',
    'http://backend.test:8080/new?a=1#top',
  ],
  [
    'a captured value with an at sign after a static host',
    { source: '/api/:path(.*)', destination: 'https://api.partner.com/:path' },
    'https://example.com/api/x@attacker.example',
    'https://api.partner.com/x@attacker.example',
  ],
  [
    'a captured value starting with a slash after a static host',
    { source: '/api/external/:path(.*)', destination: 'https://api.partner.com/:path' },
    'https://example.com/api/external//attacker.example/collect',
    'https://api.partner.com//attacker.example/collect',
  ],
  [
    'a captured value starting with a slash after a static scheme-relative host',
    { source: '/api/external/:path(.*)', destination: '//api.partner.com/:path' },
    'https://example.com/api/external//attacker.example/collect',
    'https://api.partner.com//attacker.example/collect',
  ],
  [
    'a captured value with an at sign at the start of the path',
    { source: '/api/:path(.*)', destination: 'https://api.partner.com/:path' },
    'https://example.com/api/@evil.test/x',
    'https://api.partner.com/@evil.test/x',
  ],
  [
    'a captured query',
    { source: '/search:query(\\?.*)', destination: 'https://backend.test/find:query' },
    'https://example.com/search?a=1&b=2',
    'https://backend.test/find?a=1&b=2',
  ],
  [
    'a destination with no path',
    { source: '/old', destination: 'https://backend.test' },
    'https://example.com/old',
    'https://backend.test/',
  ],
  [
    'a captured value in the query',
    { source: '/find/:term', destination: 'https://backend.test/search?term=:term' },
    'https://example.com/find/shoes',
    'https://backend.test/search?term=shoes',
  ],
  [
    'a captured value in the hash',
    { source: '/find/:term', destination: 'https://backend.test/page#:term' },
    'https://example.com/find/shoes',
    'https://backend.test/page#shoes',
  ],
  [
    'a static port in the destination',
    { source: '/svc/:path(.*)', destination: 'https://backend.test:8443/:path' },
    'https://example.com/svc/logo.png',
    'https://backend.test:8443/logo.png',
  ],
  [
    'an upper case scheme in the destination',
    { source: '/old', destination: 'HTTPS://backend.test/new' },
    'https://example.com/old',
    'https://backend.test/new',
  ],
  [
    'a destination without a scheme, written with two slashes',
    { source: '/old', destination: '//backend.test/new' },
    'https://example.com/old',
    'https://backend.test/new',
  ],
];

const REQUEST_HOST_REFUSALS: [string, RouteRule, string][] = [
  [
    'a captured value in the host',
    { source: '/assets/:region/:file(.*)', destination: 'https://:region.cdn.example.com/:file' },
    'https://example.com/assets/eu/logo.png',
  ],
  [
    'a captured subdomain whatever the visitor subdomain is',
    { source: '/t/:tenant/:p(.*)', destination: 'https://:tenant.customer.com/:p' },
    'https://x.customer.com/t/eu/a',
  ],
  [
    'a whole host taken from the request',
    { source: '/proxy/:host/:path(.*)', destination: 'https://:host/:path' },
    'https://example.com/proxy/cdn.example.com/logo.png',
  ],
  [
    'a host and a port taken from the request',
    { source: '/svc/:host/:port/:path(.*)', destination: 'https://:host::port/:path' },
    'https://example.com/svc/cdn.example.com/8443/logo.png',
  ],
  [
    'a port taken from the request',
    { source: '/svc/:port/:path(.*)', destination: 'https://cdn.example.com::port/:path' },
    'https://example.com/svc/8443/logo.png',
  ],
  [
    'a host taken from the request after a scheme-relative start',
    { source: '/proxy/:host/:path(.*)', destination: '//:host/:path' },
    'https://example.com/proxy/cdn.example.com/logo.png',
  ],
  [
    'a scheme taken from the request',
    { source: '/go/:scheme/:path(.*)', destination: ':scheme://backend.test/:path' },
    'https://example.com/go/https/logo.png',
  ],
  [
    'a host taken from the request behind a scheme written without slashes',
    { source: '/go/:host', destination: 'http:/:host/index.html' },
    'https://example.com/go/cdn.example.com',
  ],
];

const USERINFO_REFUSALS: [string, string][] = [
  ['a user before an absolute host', 'https://user@backend.test/x'],
  ['a user before a scheme-relative host', '//user@backend.test/x'],
  ['a second host hidden behind a user', 'https://api.partner.com@attacker.example/x'],
  ['an empty user', 'https://@backend.test/x'],
];

const NOT_WEB_REFUSALS: [string, string][] = [
  ['ftp', 'ftp://files.example.com/pub'],
  ['file', 'file:///etc/passwd'],
  ['ws', 'ws://backend.test/socket'],
  ['mailto', 'mailto:someone@example.test'],
  ['javascript', 'javascript:alert(1)'],
  ['data', 'data:text/plain,hello'],
];

describe('rules that would leave the visitor site', () => {
  it.each(REFUSED_REWRITE_CASES)('refuses a rewrite with %s', async (_name, rule, url) => {
    const origin = stubOrigin();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await handleRules(new Request(url), [rule], false);

    expect(response).toBeNull();
    expect(origin).not.toHaveBeenCalled();
  });

  it.each([
    ['/:path', 'https://example.com//attacker.example/collect'],
    ['/:path/', 'https://example.com//attacker.example'],
  ])('refuses a redirect to %s whose captured value would point at another site', async (destination, url) => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const rule: RouteRule = { source: '/:path(.*)', destination, statusCode: 308 };

    const response = await handleRules(new Request(url), [rule], true);

    expect(response).toBeNull();
  });

  it('warns with the rule source and the host it would have reached, never the rest of the url', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    stubOrigin();

    await handleRules(new Request('https://example.com//attacker.example/collect?q=private'), [CATCH_ALL], false);
    await handleRules(
      new Request('https://example.com//attacker.example/collect?q=private'),
      [{ ...CATCH_ALL, statusCode: 308 }],
      true,
    );

    expect(warn.mock.calls).toEqual([
      ['Route rules: refused rewrite "/:path(.*)": its destination left the site for attacker.example'],
      ['Route rules: refused redirect "/:path(.*)": its destination left the site for attacker.example'],
    ]);
  });

  it('does not hand a refused request to a later rule', async () => {
    const origin = stubOrigin();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const toPartner: RouteRule = { source: '/:rest(.*)', destination: 'https://api.partner.com/:rest' };

    const response = await handleRules(
      new Request('https://example.com//attacker.example/collect'),
      [CATCH_ALL, toPartner],
      false,
    );

    expect(response).toBeNull();
    expect(origin).not.toHaveBeenCalled();
  });

  it('sends a rewrite to the visitor site to the origin without a fetch or a warning', async () => {
    const origin = stubOrigin();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await handleRules(new Request('https://example.com/blog/post'), [CATCH_ALL], false);

    expect(response?.status).toBe(502);
    expect(await response?.text()).toBe(NO_ORIGIN_MESSAGE);
    expect(origin).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['a loopback alias', 'http://app.localhost:3000/old', 'http://app.localhost:3000/new'],
    ['a host from /etc/hosts', 'http://dev.example.test:8080/old', 'http://dev.example.test:8080/new'],
    ['a relative destination', 'http://localhost:3000/old', '/new'],
  ])('sends a rewrite to %s to the origin without a fetch', async (_name, url, destination) => {
    const origin = stubOrigin();

    const response = await handleRules(new Request(url), [{ source: '/old', destination }], false);

    expect(response?.status).toBe(502);
    expect(await response?.text()).toBe(NO_ORIGIN_MESSAGE);
    expect(origin).not.toHaveBeenCalled();
  });

  it('still fetches a rewrite to the same host on another port', async () => {
    const origin = stubOrigin();

    await handleRules(
      new Request('http://app.localhost:3000/old'),
      [{ source: '/old', destination: 'http://app.localhost:4000/new' }],
      false,
    );

    expect(origin.mock.calls.map(([target]) => target)).toEqual(['http://app.localhost:4000/new']);
  });

  it.each(HOST_CASES)('keeps proxying %s', async (_name, rule, url, fetched) => {
    const origin = stubOrigin();

    await handleRules(new Request(url), [rule], false);

    expect(origin.mock.calls.map(([target]) => target)).toEqual([fetched]);
  });

  it.each(REQUEST_HOST_REFUSALS)('refuses a rewrite with %s', async (_name, rule, url) => {
    const origin = stubOrigin();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await handleRules(new Request(url), [rule], false);

    expect(response).toBeNull();
    expect(origin).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([
      [`Route rules: refused rewrite "${rule.source}": its destination takes its scheme or host from the request`],
    ]);
  });

  it.each(NOT_WEB_REFUSALS)('refuses a rewrite to a %s destination', async (_name, destination) => {
    const origin = stubOrigin();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await handleRules(
      new Request('https://example.com/old'),
      [{ source: '/old', destination }],
      false,
    );

    expect(response).toBeNull();
    expect(origin).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([
      ['Route rules: refused rewrite "/old": its destination is not an http or https url'],
    ]);
  });

  it.each(USERINFO_REFUSALS)('refuses a rewrite with %s', async (_name, destination) => {
    const origin = stubOrigin();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await handleRules(
      new Request('https://example.com/old'),
      [{ source: '/old', destination }],
      false,
    );

    expect(response).toBeNull();
    expect(origin).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([
      ['Route rules: refused rewrite "/old": its destination names a user in its host'],
    ]);
  });

  it('refuses a scheme-relative destination when the request is not on http or https', async () => {
    const origin = stubOrigin();
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    const response = await handleRules(
      new Request('ftp://example.com/old'),
      [{ source: '/old', destination: '//backend.test/new' }],
      false,
    );

    expect(response).toBeNull();
    expect(origin).not.toHaveBeenCalled();
    expect(warn.mock.calls).toEqual([
      ['Route rules: refused rewrite "/old": its destination is not an http or https url'],
    ]);
  });

  it('fetches the href built from the origin written in the rule, never a captured value in front of it', async () => {
    const origin = stubOrigin();
    const rule: RouteRule = { source: '/go/:path(.*)', destination: 'https://backend.test:8443/base/:path' };

    await handleRules(new Request('https://example.com/go/a@evil.test/b//evil.test?x=@evil.test'), [rule], false);

    expect(origin.mock.calls.map(([target]) => target)).toEqual([
      'https://backend.test:8443/base/a@evil.test/b//evil.test?x=@evil.test',
    ]);
  });

  it('does not hand a request refused for its host to a later rule', async () => {
    const origin = stubOrigin();
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const rules: RouteRule[] = [
      { source: '/proxy/:host/:path(.*)', destination: 'https://:host/:path' },
      { source: '/proxy/:rest(.*)', destination: 'https://api.partner.com/:rest' },
    ];

    const response = await handleRules(new Request('https://example.com/proxy/cdn.example.com/a'), rules, false);

    expect(response).toBeNull();
    expect(origin).not.toHaveBeenCalled();
  });

  it('keeps redirecting to a destination whose host is captured', async () => {
    const rule: RouteRule = {
      source: '/t/:tenant/:p(.*)',
      destination: 'https://:tenant.customer.com/:p',
      statusCode: 302,
    };

    const response = await handleRules(new Request('https://example.com/t/eu/a'), [rule], true);

    expect(response?.status).toBe(302);
    expect(response?.headers.get('Location')).toBe('https://eu.customer.com/a');
  });

  it('keeps redirecting to another host whatever the captured value', async () => {
    const rule: RouteRule = { source: '/old/:path(.*)', destination: 'https://new.example.com/:path', statusCode: 301 };

    const response = await handleRules(new Request('https://example.com/old//attacker.example'), [rule], true);

    expect(response?.headers.get('Location')).toBe('https://new.example.com//attacker.example');
  });
});

describe('source compilation', () => {
  it('compiles a complete url source holding regex characters whole, so it cannot reach the path matcher', async () => {
    const rule: RouteRule = { source: 'https://example.com/:path(.*)', destination: '/new/:path', statusCode: 308 };

    await expect(handleRules(new Request('https://example.com/a'), [rule], true)).rejects.toThrow(
      'Missing parameter name at 5',
    );
  });
});
