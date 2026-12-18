import type { JsonValue } from './launch-json-schema';
import { describeSchemaFailure, escapeLocationToken, goQuote, validateNode } from './launch-json-schema';

function failureOf(text: string): string | undefined {
  return describeSchemaFailure(JSON.parse(text) as JsonValue);
}

const LONG = 'a'.repeat(513);

describe('launch-json-schema', () => {
  it('quotes a name the way the deployment validator does', () => {
    const names = [
      'plain',
      'a\nb',
      'a\tb\u0001\u007f',
      'a b­c',
      'a\u{e0001}b😀',
      'it\'s "x" \\ y',
      '\u0007\b\f\r\u000b',
      '\u0000',
      ' é�',
    ];

    const quoted = names.map(goQuote);

    expect(quoted).toEqual([
      "'plain'",
      "'a\\nb'",
      "'a\\tb\\x01\\x7f'",
      "'a\\u00a0b\\u00adc'",
      "'a\\U000e0001b😀'",
      "'it\\'s \"x\" \\\\ y'",
      "'\\a\\b\\f\\r\\v'",
      "'\\x00'",
      "' é�'",
    ]);
  });

  it('escapes an instance location token the way the deployment validator does', () => {
    const token = escapeLocationToken('a b/c~d;e,f?g$h&i+j:k=l@m é');

    expect(token).toBe('a%20b~1c~0d%3Be%2Cf%3Fg$h&i+j:k=l@m%20%C3%A9');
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

  it('reports every missing property and every unexpected one, required first', () => {
    const missing = failureOf('{"redirects":[{}]}');
    const unexpected = failureOf('{"redirects":[{"source":"/a","destination":"/b","x":1,"y":2}]}');
    const both = failureOf('{"redirects":[{"destination":"/b","extra":1}]}');

    expect(missing).toBe("missing properties: 'source', 'destination' at /redirects/0");
    expect(unexpected).toBe("additionalProperties 'x', 'y' not allowed at /redirects/0");
    expect(both).toBe("missing properties: 'source' at /redirects/0");
  });

  it('reports the error inside a referenced definition at its own location', () => {
    const source = failureOf(`{"redirects":[{"source":"${LONG}","destination":"/b"}]}`);
    const header = failureOf('{"rewrites":[{"source":"/a","destination":"/b","request":{"headers":{"a b":1}}}]}');

    expect(source).toBe('length must be <= 512, but got 513 at /redirects/0/source');
    expect(header).toBe('expected string, but got number at /rewrites/0/request/headers/a%20b');
  });

  it('reports the first item with an error, in array order', () => {
    const failure = failureOf('{"redirects":[{"source":"/a","destination":"/b","statusCode":304},{"destination":"/b"}]}');

    expect(failure).toBe('value must be one of "301", "302", "307", "308" at /redirects/0/statusCode');
  });

  it('reports the wrapper message when errors in two root properties wrap a referenced definition, as a deployment can', () => {
    const failure = failureOf(
      `{"redirects":[{"source":"${LONG}","destination":"${LONG}"}],"rewrites":[{"source":"/a"}]}`,
    );

    expect(failure).toBe("doesn't validate with '/definitions/path' at /redirects/0/source");
  });

  it('reports an empty message when errors in two root properties wrap two errors of one item, as a deployment can', () => {
    const failure = failureOf(
      '{"redirects":[{"destination":"/b","x":1},{"destination":"/b","y":1}],"rewrites":[{"source":"/a"}]}',
    );

    expect(failure).toBe(' at /redirects/0');
  });

  it('flattens a referenced definition with several errors into the reference error', () => {
    const node = JSON.parse('{"headers":{"a":1},"x":1}') as JsonValue;

    const error = validateNode({ $ref: '#/definitions/httpPayloadTransform' }, node, '/r');

    expect(error).toEqual({
      message: "doesn't validate with '/definitions/httpPayloadTransform'",
      location: '/r',
      causes: [
        { message: 'expected string, but got number', location: '/r/headers/a', causes: [] },
        { message: "additionalProperties 'x' not allowed", location: '/r', causes: [] },
      ],
    });
  });

  it('checks only what applies to the value, so an array against a string schema reports only its type', () => {
    const node = JSON.parse('[1]') as JsonValue;

    const typed = validateNode({ type: 'string', maxLength: 1 }, node, '');
    const untyped = validateNode({ maxLength: 1, items: { type: 'string' } }, node, '');

    expect(typed).toEqual({ message: 'expected string, but got array', location: '', causes: [] });
    expect(untyped).toEqual({ message: 'expected string, but got number', location: '/0', causes: [] });
  });
});
