import fs, { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { LaunchJsonError } from '../function.errors';
import { loadLaunchJson } from './launch-json';

const FIXTURES = join(__dirname, '..', '..', '..', 'test', 'fixtures', 'launch-json');
const MAX_BYTES = 5 * 1024 * 1024;
const ANSI_ESCAPE = String.fromCharCode(27);

let workspaces: string[] = [];

function newDataDir(): string {
  const dataDir = mkdtempSync(join(tmpdir(), 'launch-json-'));
  workspaces.push(dataDir);
  return dataDir;
}

function dataDirWith(content: string | Buffer): string {
  const dataDir = newDataDir();
  writeFileSync(join(dataDir, 'launch.json'), content);
  return dataDir;
}

function dataDirWithFixture(name: string): string {
  const dataDir = newDataDir();
  copyFileSync(join(FIXTURES, `${name}.json`), join(dataDir, 'launch.json'));
  return dataDir;
}

function paddedTo(size: number, prefix = '{}'): Buffer {
  return Buffer.concat([Buffer.from(prefix), Buffer.alloc(size - Buffer.byteLength(prefix), ' ')]);
}

function expectFailure(dataDir: string, message: string): void {
  let thrown: unknown;
  try {
    loadLaunchJson(dataDir);
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(LaunchJsonError);
  expect((thrown as LaunchJsonError).name).toBe('LaunchJsonError');
  expect((thrown as LaunchJsonError).message).toBe(`launch.json error: ${message}`);
  expect((thrown as LaunchJsonError).message).not.toContain(ANSI_ESCAPE);
}

afterEach(() => {
  for (const workspace of workspaces) {
    rmSync(workspace, { recursive: true, force: true });
  }
  workspaces = [];
});

const NO_RULES = { redirects: [], rewrites: [] };

describe('loadLaunchJson', () => {
  it('returns no rules when the data dir has no launch.json', () => {
    const dataDir = newDataDir();

    const rules = loadLaunchJson(dataDir);

    expect(rules).toEqual(NO_RULES);
  });

  it('returns no rules for an empty file and for a whitespace-only file', () => {
    const empty = dataDirWith('');
    const blank = dataDirWith(' \n\t\r ');

    const emptyRules = loadLaunchJson(empty);
    const blankRules = loadLaunchJson(blank);

    expect(emptyRules).toEqual(NO_RULES);
    expect(blankRules).toEqual(NO_RULES);
  });

  it('returns no rules when the data dir path does not exist', () => {
    const dataDir = join(newDataDir(), 'absent');

    const rules = loadLaunchJson(dataDir);

    expect(rules).toEqual(NO_RULES);
  });

  it('returns no rules for a schema-valid file that declares none', () => {
    const inputs = ['{}', '{"redirects":[],"rewrites":[]}', '{"additionalProperty":true}'];

    const results = inputs.map((input) => loadLaunchJson(dataDirWith(input)));

    expect(results).toEqual([NO_RULES, NO_RULES, NO_RULES]);
  });

  it('accepts a file of exactly 5242880 bytes', () => {
    const dataDir = dataDirWith(paddedTo(MAX_BYTES));

    const rules = loadLaunchJson(dataDir);

    expect(MAX_BYTES).toBe(5242880);
    expect(rules).toEqual(NO_RULES);
  });

  it('refuses a file of 5242881 bytes with the size message', () => {
    const dataDir = dataDirWith(paddedTo(MAX_BYTES + 1));

    expectFailure(dataDir, 'file size exceeds 5MB');
  });

  it('checks the size before reading, for whitespace-only and non-JSON content', () => {
    const blank = dataDirWith(Buffer.alloc(MAX_BYTES + 1, ' '));
    const garbage = dataDirWith(paddedTo(MAX_BYTES + 1, 'invalid-json'));

    expectFailure(blank, 'file size exceeds 5MB');
    expectFailure(garbage, 'file size exceeds 5MB');
  });

  it('counts bytes rather than characters for multibyte content', () => {
    const content = `{${'\u00e9'.repeat(MAX_BYTES / 2)}`;
    const dataDir = dataDirWith(content);

    expect(content.length).toBeLessThan(MAX_BYTES);
    expect(Buffer.byteLength(content)).toBe(MAX_BYTES + 1);
    expectFailure(dataDir, 'file size exceeds 5MB');
  });

  it('reports invalid JSON and truncated JSON as a parse error', () => {
    const invalid = dataDirWith('invalid-json');
    const truncated = dataDirWith('{"redirects":[{"source":"/old","destination":"/new"');

    expectFailure(invalid, 'Error while parsing launch.json data');
    expectFailure(truncated, 'Error while parsing launch.json data');
  });

  it('does not strip a byte order mark before parsing', () => {
    const dataDir = dataDirWith('\uFEFF{}');

    expectFailure(dataDir, 'Error while parsing launch.json data');
  });

  it('trims the whitespace Go trims, so a no-break space alone is empty', () => {
    const dataDir = dataDirWith('\u00A0\u2003\u3000');

    const rules = loadLaunchJson(dataDir);

    expect(rules).toEqual(NO_RULES);
  });

  it('reports a launch.json that is a directory as a read error', () => {
    const dataDir = newDataDir();
    mkdirSync(join(dataDir, 'launch.json'));

    expectFailure(dataDir, 'Error while opening and reading launch.json');
  });

  it('reports a data dir that is a file as a read error', () => {
    const dataDir = dataDirWith('{}');

    expectFailure(join(dataDir, 'launch.json'), 'Error while opening and reading launch.json');
  });

  it('reports a top-level value that is not an object as a parse error and null as a root type error', () => {
    const notObjects = ['[]', '"text"', '42', 'true'].map((input) => dataDirWith(input));
    const nullFile = dataDirWith('null');

    for (const dataDir of notObjects) {
      expectFailure(dataDir, 'Error while parsing launch.json data');
    }
    expectFailure(nullFile, 'expected object, but got null at ');
  });

  it('reports a value of the wrong type for a known field as a parse error, as a deployment does', () => {
    const inputs = [
      '{"redirects":[{"source":"/a","destination":"/b","statusCode":"301"}]}',
      '{"redirects":[{"source":123,"destination":"/b"}]}',
      '{"redirects":[{"source":"/a","destination":true}]}',
      '{"redirects":{}}',
      '{"redirects":["/a"]}',
      '{"redirects":[{"source":"/a","destination":"/b","response":"x"}]}',
      '{"rewrites":"x"}',
      '{"rewrites":[{"source":"/a","destination":"/b","request":[]}]}',
      '{"rewrites":[{"source":"/a","destination":"/b","response":{"headers":[]}}]}',
      '{"cache":[]}',
      '{"cache":{"cachePriming":"x"}}',
      '{"cache":{"cachePriming":{"urls":"/a"}}}',
      '{"cache":{"cachePriming":{"urls":[1]}}}',
      '{"rewrites":[{"source":"/a","destination":"/b","request":{"headers":{"x":{"y":[1e400]}}}}]}',
    ].map((input) => dataDirWith(input));

    for (const dataDir of inputs) {
      expectFailure(dataDir, 'Error while parsing launch.json data');
    }
  });

  it('reports a status code that is not a whole number as a parse error', () => {
    const fraction = dataDirWith('{"redirects":[{"source":"/a","destination":"/b","statusCode":301.5}]}');
    const outOfRange = dataDirWith('{"redirects":[{"source":"/a","destination":"/b","statusCode":1e400}]}');

    expectFailure(fraction, 'Error while parsing launch.json data');
    expectFailure(outOfRange, 'Error while parsing launch.json data');
  });

  it('reads the last spelling of a field written several ways under an unchecked case-variant key, as a deployment does', () => {
    const dataDir = dataDirWith('{"Redirects":[{"Source":"/a","SOURCE":"/b","destination":"/c"}]}');

    const rules = loadLaunchJson(dataDir);

    expect(rules.redirects).toStrictEqual([{ source: '/b', destination: '/c', statusCode: 308 }]);
  });

  it('looks for out-of-range numbers outside strings only', () => {
    const dataDir = dataDirWith('{"a":"1e400","b":"\\"1e400","c":1e308,"d":1e-400}');

    const rules = loadLaunchJson(dataDir);

    expect(rules).toStrictEqual(NO_RULES);
  });

  it('leaves a null field to the schema, as a deployment does', () => {
    const statusCode = dataDirWith('{"redirects":[{"source":"/a","destination":"/b","statusCode":null}]}');
    const source = dataDirWith('{"redirects":[{"source":null,"destination":"/b"}]}');
    const redirects = dataDirWith('{"redirects":null}');
    const url = dataDirWith('{"cache":{"cachePriming":{"urls":[null]}}}');

    expectFailure(statusCode, 'expected number, but got null at /redirects/0/statusCode');
    expectFailure(source, 'expected string, but got null at /redirects/0/source');
    expectFailure(redirects, 'expected array, but got null at /redirects');
    expectFailure(url, 'expected string, but got null at /cache/cachePriming/urls/0');
  });

  it('matches field names without regard to case when checking types, as a deployment does', () => {
    const upperCase = dataDirWith('{"Redirects":5}');
    const longS = dataDirWith('{"redirect\u017F":5}');
    const nested = dataDirWith('{"redirects":[{"source":"/a","destination":"/b","STATUSCODE":"301"}]}');
    const unknown = dataDirWith('{"redirectsx":5,"count":1,"limit":2}');

    const rules = loadLaunchJson(unknown);

    expectFailure(upperCase, 'Error while parsing launch.json data');
    expectFailure(longS, 'Error while parsing launch.json data');
    expectFailure(nested, 'Error while parsing launch.json data');
    expect(rules).toStrictEqual(NO_RULES);
  });

  it('refuses a status code outside 301, 302, 307 and 308', () => {
    const dataDir = dataDirWith('{"redirects":[{"source":"/old","destination":"/new","statusCode":301},{"source":"/legacy","destination":"/modern","statusCode":304}]}');

    expectFailure(dataDir, 'value must be one of "301", "302", "307", "308" at /redirects/1/statusCode');
  });

  it('refuses an unexpected property inside a redirect', () => {
    const dataDir = dataDirWith('{"redirects":[{"source":"/old","destination":"/new","request":{"headers":{"x-custom":"1"}}}]}');

    expectFailure(dataDir, "additionalProperties 'request' not allowed at /redirects/0");
  });

  it('refuses a redirect without a source and a rewrite without a destination', () => {
    const redirect = dataDirWith('{"redirects":[{"destination":"/new"}]}');
    const rewrite = dataDirWith('{"rewrites":[{"source":"/api"}]}');

    expectFailure(redirect, "missing properties: 'source' at /redirects/0");
    expectFailure(rewrite, "missing properties: 'destination' at /rewrites/0");
  });

  it('allows a source of 512 characters and refuses 513', () => {
    const allowed = dataDirWith(JSON.stringify({ redirects: [{ source: `/${'a'.repeat(511)}`, destination: '/b' }] }));
    const source = dataDirWith(JSON.stringify({ redirects: [{ source: `/${'a'.repeat(512)}`, destination: '/b' }] }));
    const destination = dataDirWith(
      JSON.stringify({ rewrites: [{ source: '/a', destination: `/${'b'.repeat(512)}` }] }),
    );

    const rules = loadLaunchJson(allowed);

    expect(rules.redirects).toHaveLength(1);
    expectFailure(source, 'length must be <= 512, but got 513 at /redirects/0/source');
    expectFailure(destination, 'length must be <= 512, but got 513 at /rewrites/0/destination');
  });

  it('counts characters, not UTF-16 units, against the length limits', () => {
    const emoji = '\u{1F600}';
    const allowed = dataDirWith(JSON.stringify({ redirects: [{ source: emoji.repeat(512), destination: '/b' }] }));
    const refused = dataDirWith(JSON.stringify({ redirects: [{ source: emoji.repeat(513), destination: '/b' }] }));

    const rules = loadLaunchJson(allowed);

    expect(rules.redirects[0].source).toBe(emoji.repeat(512));
    expectFailure(refused, 'length must be <= 512, but got 513 at /redirects/0/source');
  });

  it('allows a header value of 8190 characters, refuses 8191 and refuses a non-string value', () => {
    const rewrite = (value: unknown) =>
      JSON.stringify({ rewrites: [{ source: '/a', destination: '/b', request: { headers: { 'x-custom': value } } }] });
    const allowed = dataDirWith(rewrite('h'.repeat(8190)));
    const long = dataDirWith(rewrite('h'.repeat(8191)));
    const list = dataDirWith(rewrite(['h']));
    const number = dataDirWith(rewrite(1));

    const rules = loadLaunchJson(allowed);

    expect(rules.rewrites).toHaveLength(1);
    expectFailure(long, 'length must be <= 8190, but got 8191 at /rewrites/0/request/headers/x-custom');
    expectFailure(list, 'expected string, but got array at /rewrites/0/request/headers/x-custom');
    expectFailure(number, 'expected string, but got number at /rewrites/0/request/headers/x-custom');
  });

  it('reports a schema failure before a pattern failure', () => {
    const dataDir = dataDirWith(
      '{"redirects":[{"source":"/old/*","destination":"/new","statusCode":304}]}',
    );

    expectFailure(dataDir, 'value must be one of "301", "302", "307", "308" at /redirects/0/statusCode');
  });

  it('refuses unexpected properties and a missing urls list inside cache', () => {
    const cache = dataDirWith('{"cache":{"purge":true}}');
    const urls = dataDirWith('{"cache":{"cachePriming":{}}}');
    const priming = dataDirWith('{"cache":{"cachePriming":{"urls":["/a"],"interval":5}}}');

    expectFailure(cache, "additionalProperties 'purge' not allowed at /cache");
    expectFailure(urls, "missing properties: 'urls' at /cache/cachePriming");
    expectFailure(priming, "additionalProperties 'interval' not allowed at /cache/cachePriming");
  });

  it('refuses a source or destination that path-to-regexp rejects', () => {
    const source = dataDirWith('{"redirects":[{"source":"/old/*","destination":"/new"}]}');
    const destination = dataDirWith('{"rewrites":[{"source":"/rd","destination":"/rd/wildcard/*"}]}');

    expectFailure(source, 'redirects has invalid Source pattern "/old/*"');
    expectFailure(destination, 'rewrites has invalid Destination pattern "/rd/wildcard/*"');
  });

  it('lists every invalid pattern of a batch, in input order, quoted and comma-joined', () => {
    const redirects = [{ source: '/a/*', destination: '/x' }, { source: '/ok', destination: '/x' }];
    const dataDir = dataDirWith(JSON.stringify({ redirects: [...redirects, { source: '/b/:', destination: '/x' }] }));

    expectFailure(dataDir, 'redirects has invalid Source pattern "/a/*", "/b/:"');
  });

  it('lists only the invalid destinations and leaves the valid ones out', () => {
    const dataDir = dataDirWith(
      JSON.stringify({
        rewrites: [
          { source: '/a', destination: '/ok' },
          { source: '/b', destination: '/bad/*' },
        ],
      }),
    );

    expectFailure(dataDir, 'rewrites has invalid Destination pattern "/bad/*"');
  });

  it('checks redirect sources, then redirect destinations, then rewrite sources, then rewrite destinations', () => {
    const bad = '/bad/*';
    const make = (redirect: [string, string], rewrite: [string, string]) =>
      dataDirWith(
        JSON.stringify({
          redirects: [{ source: redirect[0], destination: redirect[1] }],
          rewrites: [{ source: rewrite[0], destination: rewrite[1] }],
        }),
      );

    expectFailure(make([bad, bad], [bad, bad]), 'redirects has invalid Source pattern "/bad/*"');
    expectFailure(make(['/a', bad], [bad, bad]), 'redirects has invalid Destination pattern "/bad/*"');
    expectFailure(make(['/a', '/b'], [bad, bad]), 'rewrites has invalid Source pattern "/bad/*"');
    expectFailure(make(['/a', '/b'], ['/c', bad]), 'rewrites has invalid Destination pattern "/bad/*"');
  });

  it('checks only the path of an absolute URL', () => {
    const accepted = dataDirWith(
      JSON.stringify({
        redirects: [
          { source: '/a', destination: 'https://example.com/new/path' },
          { source: '/b', destination: 'http://example.com:8080/a?x=1' },
        ],
      }),
    );
    const refused = dataDirWith('{"redirects":[{"source":"/a","destination":"https://example.com/old/*"}]}');
    const unparsable = dataDirWith('{"redirects":[{"source":"/a","destination":"http://"}]}');

    const rules = loadLaunchJson(accepted);

    expect(rules.redirects.map((redirect) => redirect.destination)).toEqual([
      'https://example.com/new/path',
      'http://example.com:8080/a?x=1',
    ]);
    expectFailure(refused, 'redirects has invalid Destination pattern "https://example.com/old/*"');
    expectFailure(unparsable, 'redirects has invalid Destination pattern "http://"');
  });

  it('checks a URL whole when its scheme is not lower-case http or https', () => {
    const upper = dataDirWith('{"redirects":[{"source":"/a","destination":"HTTPS://example.com/new"}]}');
    const ftp = dataDirWith('{"redirects":[{"source":"/a","destination":"ftp://example.com/new"}]}');

    expectFailure(upper, 'redirects has invalid Destination pattern "HTTPS://example.com/new"');
    expectFailure(ftp, 'redirects has invalid Destination pattern "ftp://example.com/new"');
  });

  it('gives a redirect without a status code 308 and keeps one that is set', () => {
    const dataDir = dataDirWith(
      '{"redirects":[{"source":"/a","destination":"/b"},{"source":"/c","destination":"/d","statusCode":302},' +
        '{"source":"/e","destination":"/f","statusCode":307},{"source":"/g","destination":"/h","statusCode":301}],' +
        '"rewrites":[{"source":"/i","destination":"/j"}]}',
    );

    const rules = loadLaunchJson(dataDir);

    expect(rules.redirects.map((redirect) => redirect.statusCode)).toEqual([308, 302, 307, 301]);
    expect(rules.rewrites).toStrictEqual([{ source: '/i', destination: '/j' }]);
  });

  it('validates cache and then drops it, junk urls included', () => {
    const dataDir = dataDirWith('{"cache":{"cachePriming":{"urls":["/ok","not a url","ftp://x",""]}}}');

    const rules = loadLaunchJson(dataDir);

    expect(Object.getOwnPropertyNames(rules)).toEqual(['redirects', 'rewrites']);
    expect(rules).toStrictEqual(NO_RULES);
  });

  it('returns the redirects and rewrites of a full file and ignores unexpected top-level properties', () => {
    const dataDir = dataDirWithFixture('valid-full');

    const rules = loadLaunchJson(dataDir);

    expect(rules).toStrictEqual({
      redirects: [
        {
          source: '/old-blog/:slug',
          destination: '/blog/:slug',
          statusCode: 301,
          response: { headers: { 'x-redirected-by': 'launch' } },
        },
        { source: '/promo', destination: 'https://example.com/campaign/spring', statusCode: 308 },
      ],
      rewrites: [
        {
          source: '/api/:path*',
          destination: '/backend/:path*',
          request: { headers: { 'x-forwarded-prefix': '/api' } },
          response: { headers: { 'cache-control': 'no-store' } },
        },
      ],
    });
  });

  it('reports every missing and every unexpected property, as a deployment does', () => {
    const missing = dataDirWith('{"redirects":[{}]}');
    const unexpected = dataDirWith('{"redirects":[{"source":"/a","destination":"/b","x":1,"y":2}]}');

    expectFailure(missing, "missing properties: 'source', 'destination' at /redirects/0");
    expectFailure(unexpected, "additionalProperties 'x', 'y' not allowed at /redirects/0");
  });

  it('reports a number a float64 cannot hold the way a deployment does', () => {
    const unknownKey = dataDirWith('{"a":1e400,"b":-1e500}');
    const negative = dataDirWith('{"b":-1e500}');
    const inRedirect = dataDirWith('{"redirects":[{"source":"/a","destination":"/b","x":1e400}]}');
    const inHeader = dataDirWith('{"rewrites":[{"source":"/a","destination":"/b","request":{"headers":{"x":1e400}}}]}');

    expectFailure(unknownKey, 'launch.json: json: cannot unmarshal number 1e400 into Go value of type float64');
    expectFailure(negative, 'launch.json: json: cannot unmarshal number -1e500 into Go value of type float64');
    expectFailure(inRedirect, 'launch.json: json: cannot unmarshal number 1e400 into Go value of type float64');
    expectFailure(inHeader, 'Error while parsing launch.json data');
  });

  it('applies redirects and rewrites under a key that differs only in case, unchecked by the schema, as a deployment does', () => {
    const invalidPattern = dataDirWith('{"Redirects":[{"source":"/a/*","destination":"/b"}]}');
    const unchecked = dataDirWith(
      '{"Redirects":[{"source":"/a","destination":"/b","statusCode":999,"extra":1},null,{"source":"/c","statusCode":0}],' +
        '"REWRITES":[{"Source":"/x","DESTINATION":"/y","Request":{"Headers":{"n":1.5e3,"o":{"k":[1,null,true]},"__proto__":"p"}}}]}',
    );

    const rules = loadLaunchJson(unchecked);

    expectFailure(invalidPattern, 'redirects has invalid Source pattern "/a/*"');
    expect(rules).toStrictEqual({
      redirects: [
        { source: '/a', destination: '/b', statusCode: 999 },
        { source: '', destination: '', statusCode: 308 },
        { source: '/c', destination: '', statusCode: 308 },
      ],
      rewrites: [{ source: '/x', destination: '/y', request: { headers: { n: 1500, o: { k: [1, null, true] }, ['__proto__']: 'p' } } }],
    });
    expect(Object.getPrototypeOf(rules.rewrites[0].request?.headers)).toBe(Object.prototype);
  });

  it('reports the message the deployment validator gives when errors under two root properties wrap each other', () => {
    const dataDir = dataDirWith(
      '{"redirects":[{"destination":"/b","x":1},{"destination":"/b","y":1}],"rewrites":[{"source":"/a"}]}',
    );

    expectFailure(dataDir, ' at /redirects/0');
  });

  it('keeps a request or response without headers as an empty transform and leaves out a missing one, as a deployment does', () => {
    const dataDir = dataDirWith(
      '{"rewrites":[{"source":"/a","destination":"/b","request":{},"response":{}},{"source":"/c","destination":"/d"}]}',
    );

    const rules = loadLaunchJson(dataDir);

    expect(rules.rewrites).toStrictEqual([
      { source: '/a', destination: '/b', request: {}, response: {} },
      { source: '/c', destination: '/d' },
    ]);
  });

  it('trims surrounding whitespace in time linear in the file size', () => {
    const dataDir = dataDirWith(`{${' '.repeat(300000)}}`);

    const started = Date.now();
    const rules = loadLaunchJson(dataDir);
    const elapsed = Date.now() - started;

    expect(rules).toStrictEqual(NO_RULES);
    expect(elapsed).toBeLessThan(2000);
  });

  it('reports a very large header value with the schema message rather than crashing', () => {
    const zeros = new Array(300000).fill(0).join(',');
    const dataDir = dataDirWith(`{"rewrites":[{"source":"/a","destination":"/b","request":{"headers":{"x":[${zeros}]}}}]}`);

    expectFailure(dataDir, 'expected string, but got array at /rewrites/0/request/headers/x');
  });

  it('reads only a file named exactly launch.json, as a deployment on Linux does', () => {
    const otherCase = newDataDir();
    writeFileSync(join(otherCase, 'Launch.json'), '{"redirects":[{"source":"/a","destination":"/b"}]}');
    const brokenLink = newDataDir();
    symlinkSync(join(brokenLink, 'missing.json'), join(brokenLink, 'launch.json'));
    const loopingLink = newDataDir();
    symlinkSync(join(loopingLink, 'launch.json'), join(loopingLink, 'launch.json'));

    const rules = [otherCase, brokenLink].map(loadLaunchJson);

    expect(rules).toStrictEqual([NO_RULES, NO_RULES]);
    expectFailure(loopingLink, 'Error while opening and reading launch.json');
  });

  it('ignores a file the file system finds under launch.json but lists under another case, as on macOS', () => {
    const dataDir = dataDirWith('{"redirects":[{"source":"/a","destination":"/b"}]}');
    const listed: unknown[] = [];
    jest.spyOn(fs, 'readdirSync').mockImplementation(((path: unknown) => {
      listed.push(path);
      return ['Launch.json'];
    }) as unknown as typeof fs.readdirSync);

    const rules = loadLaunchJson(dataDir);

    expect(rules).toStrictEqual(NO_RULES);
    expect(listed).toEqual([dataDir]);
  });

  it('gives every failure the one error class, the plain prefix and no escape code', () => {
    const failing = [
      dataDirWith(Buffer.alloc(MAX_BYTES + 1, ' ')),
      dataDirWith('invalid-json'),
      dataDirWith('[]'),
      dataDirWith('{"redirects":[{"source":"/old","destination":"/new","statusCode":301},{"source":"/legacy","destination":"/modern","statusCode":304}]}'),
      dataDirWith('{"redirects":[{"source":"/old/*","destination":"/new"}]}'),
    ];

    const errors = failing.map((dataDir) => {
      try {
        loadLaunchJson(dataDir);
      } catch (error) {
        return error as LaunchJsonError;
      }
      throw new Error('expected loadLaunchJson to throw');
    });

    for (const error of errors) {
      expect(error).toBeInstanceOf(LaunchJsonError);
      expect(error.name).toBe('LaunchJsonError');
      expect(error.message.startsWith('launch.json error: ')).toBe(true);
      expect(error.message).not.toContain(ANSI_ESCAPE);
    }
  });
});
