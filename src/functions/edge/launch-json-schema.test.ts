import type { JsonValue } from './launch-json-schema';
import { describeSchemaFailure, isRecord } from './launch-json-schema';

function failureOf(text: string): string | undefined {
  return describeSchemaFailure(JSON.parse(text) as JsonValue);
}

function unexpected(name: string): string | undefined {
  return failureOf(JSON.stringify({ redirects: [{ source: '/a', destination: '/b', [name]: 1 }] }));
}

const LONG = 'a'.repeat(513);

describe('launch-json-schema', () => {
  it('tells an object from null, an array and a scalar', () => {
    const values: (JsonValue | undefined)[] = [{}, null, [], 'x', 1, undefined];

    const records = values.map(isRecord);

    expect(records).toEqual([true, false, false, false, false, false]);
  });

  it('accepts a valid document', () => {
    const failure = failureOf(
      '{"redirects":[{"source":"/a","destination":"/b","statusCode":301,"response":{"headers":{"x":"1"}}}],' +
        '"rewrites":[{"source":"/a","destination":"/b","request":{},"response":{"headers":{}}}],' +
        '"cache":{"cachePriming":{"urls":["/a"]}},"other":[1]}',
    );

    expect(failure).toBeUndefined();
  });

  it('reports a root of the wrong type at the empty location', () => {
    const failure = failureOf('null');

    expect(failure).toBe('expected object, but got null at ');
  });

  it('quotes an unexpected property name the way the deployment validator does', () => {
    const names = [
      'plain',
      'a\nb',
      'a\tb\u0001\u007f',
      'a\u00a0b\u00adc',
      'a\u{e0001}b😀',
      'it\'s "x" \\ y',
      '\u0007\b\f\r\u000b',
      '\u0000',
      ' é\uFFFD',
    ];

    const failures = names.map(unexpected);

    expect(failures).toEqual(
      [
        "'plain'",
        "'a\\nb'",
        "'a\\tb\\x01\\x7f'",
        "'a\\u00a0b\\u00adc'",
        "'a\\U000e0001b😀'",
        "'it\\'s \"x\" \\\\ y'",
        "'\\a\\b\\f\\r\\v'",
        "'\\x00'",
        "' é\uFFFD'",
      ].map((quoted) => `additionalProperties ${quoted} not allowed at /redirects/0`),
    );
  });

  it('escapes a header name in the location the way the deployment validator does', () => {
    const failure = failureOf(
      JSON.stringify({ rewrites: [{ source: '/a', destination: '/b', request: { headers: { 'a b/c~d;e,f?g$h&i+j:k=l@m é': 1 } } }] }),
    );

    expect(failure).toBe('expected string, but got number at /rewrites/0/request/headers/a%20b~1c~0d%3Be%2Cf%3Fg$h&i+j:k=l@m%20%C3%A9');
  });

  it('reports every missing property and every unexpected one, required first', () => {
    const missing = failureOf('{"redirects":[{}]}');
    const unexpectedPair = failureOf('{"redirects":[{"source":"/a","destination":"/b","x":1,"y":2}]}');
    const both = failureOf('{"redirects":[{"destination":"/b","extra":1}]}');

    expect(missing).toBe("missing properties: 'source', 'destination' at /redirects/0");
    expect(unexpectedPair).toBe("additionalProperties 'x', 'y' not allowed at /redirects/0");
    expect(both).toBe("missing properties: 'source' at /redirects/0");
  });

  it('reports the error inside a referenced definition at its own location', () => {
    const source = failureOf(`{"redirects":[{"source":"${LONG}","destination":"/b"}]}`);
    const header = failureOf('{"rewrites":[{"source":"/a","destination":"/b","request":{"headers":{"a b":1},"x":1}}]}');

    expect(source).toBe('length must be <= 512, but got 513 at /redirects/0/source');
    expect(header).toBe('expected string, but got number at /rewrites/0/request/headers/a%20b');
  });

  it('reports the first item with an error, in array order', () => {
    const failure = failureOf('{"redirects":[{"source":"/a","destination":"/b","statusCode":304},{"destination":"/b"}]}');

    expect(failure).toBe('value must be one of "301", "302", "307", "308" at /redirects/0/statusCode');
  });

  it('reports the first real error when several properties fail, never an empty or wrapper message', () => {
    const twoProperties = failureOf(`{"redirects":[{"source":"${LONG}","destination":"${LONG}"}],"rewrites":[{"source":"/a"}]}`);
    const twoItems = failureOf(
      '{"redirects":[{"destination":"/b","x":1},{"destination":"/b","y":1}],"rewrites":[{"source":"/a"}]}',
    );

    expect(twoProperties).toBe('length must be <= 512, but got 513 at /redirects/0/source');
    expect(twoItems).toBe("missing properties: 'source' at /redirects/0");
  });
});
