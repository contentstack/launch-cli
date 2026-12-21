import { gluedValue } from '../../test/support/glued-value';
import { keyEqualsValue } from '../../test/support/key-value';
import { MASK_ANYWHERE_MIN_LENGTH, REDACTED, redactedColumn, withEveryString, withoutValues } from './redact';
import { renderTable } from './render';

interface Variable {
  key: string;
  value: string;
}

function fakeUx() {
  const printed: string[] = [];
  return { ux: { print: (message: string) => printed.push(message), inquire: async () => undefined as never }, printed };
}

describe('redactedColumn', () => {
  it('keeps the header and masks every row without reading it', () => {
    const column = redactedColumn<Variable>('Value');

    expect(column.header).toBe('Value');
    expect(column.value({ key: 'API_TOKEN', value: 'cs-super-secret' })).toBe(REDACTED);
  });

  it('masks the value in rendered table output so the secret never reaches the terminal', () => {
    const { ux, printed } = fakeUx();
    const rows: Variable[] = [
      { key: 'API_TOKEN', value: 'cs-super-secret' },
      { key: 'REGION', value: 'eu-west-1' },
    ];

    renderTable(ux, [{ header: 'Key', value: (row: Variable) => row.key }, redactedColumn<Variable>('Value')], rows);

    expect(printed[1]).toBe('\u2502  Key        \u2502  Value   \u2502');
    expect(printed[3]).toBe(`\u2502  API_TOKEN  \u2502  ${REDACTED}  \u2502`);
    expect(printed[5]).toBe(`\u2502  REGION     \u2502  ${REDACTED}  \u2502`);
    expect(printed.join('\n')).not.toContain('cs-super-secret');
    expect(printed.join('\n')).not.toContain('eu-west-1');
  });
});

describe('withEveryString', () => {
  it('rewrites every string of nested arrays and records and keeps everything else as it is', () => {
    const shout = (text: string): string => text.toUpperCase();
    const nested = { a: 'one', b: ['two', 3, null, { c: 'three' }], d: true, e: undefined };

    expect(withEveryString(nested, shout)).toEqual({ a: 'ONE', b: ['TWO', 3, null, { c: 'THREE' }], d: true, e: undefined });
    expect(withEveryString('plain', shout)).toBe('PLAIN');
    expect(withEveryString(7, shout)).toBe(7);
    expect(nested.a).toBe('one');
  });
});

describe('withoutValues', () => {
  it('replaces every copy of every value, and of its trimmed form, with the mask', () => {
    const text = 'x  tok one  y tok one z tok two';

    expect(withoutValues(text, ['  tok one  ', 'tok two'])).toBe(`x${REDACTED}y ${REDACTED} z ${REDACTED}`);
  });

  it('masks a value that is a repeat inside the text each time it appears', () => {
    expect(withoutValues('x-v-x-v', ['v'])).toBe(`x-${REDACTED}-x-${REDACTED}`);
  });

  it.each([[''], ['   ']])('leaves the text alone for a value of %p', (value) => {
    expect(withoutValues('some text', [value])).toBe('some text');
  });

  it('leaves the text alone when there is no value', () => {
    expect(withoutValues('some text', [])).toBe('some text');
  });

  it('masks the whole of a value that contains another value, whatever order they are given in', () => {
    const short = gluedValue();
    const long = `${short}${gluedValue()}`;
    const text = `sent ${long} and ${short}`;

    expect(withoutValues(text, [short, long])).toBe(`sent ${REDACTED} and ${REDACTED}`);
    expect(withoutValues(text, [long, short])).toBe(`sent ${REDACTED} and ${REDACTED}`);
  });

  it('masks the trimmed form of a padded value that contains another value', () => {
    const short = gluedValue();
    const long = ` ${short}${gluedValue()} `;

    expect(withoutValues(`x${long.trim()}y ${short}`, [short, long])).toBe(`x${REDACTED}y ${REDACTED}`);
  });

  it('masks a value given twice once', () => {
    expect(withoutValues('a-v-b', ['v', 'v'])).toBe(`a-${REDACTED}-b`);
  });

  it('leaves ordinary numbers alone for a one digit value and masks the value standing alone', () => {
    expect(withoutValues('Maximum of 128 entries', ['1'])).toBe('Maximum of 128 entries');
    expect(withoutValues('entry 1 conflicts', ['1'])).toBe(`entry ${REDACTED} conflicts`);
  });

  it('leaves ordinary words alone for a one letter value and masks the value standing alone', () => {
    expect(withoutValues('Invalid value for key', ['a'])).toBe('Invalid value for key');
    expect(withoutValues('got a here', ['a'])).toBe(`got ${REDACTED} here`);
  });

  it.each([
    ['at the start and end', 'ab cd ab', `${REDACTED} cd ${REDACTED}`],
    ['between punctuation', '(ab),"ab":ab.', `(${REDACTED}),"${REDACTED}":${REDACTED}.`],
    ['next to a digit', 'ab1 1ab', 'ab1 1ab'],
    ['next to an underscore', 'ab_ _ab', 'ab_ _ab'],
    ['inside a longer word', 'cabin tab', 'cabin tab'],
  ])('masks a short value only as a whole token %s', (_label, text, expected) => {
    expect(withoutValues(text, ['ab'])).toBe(expected);
  });

  it('masks a value of the minimum length everywhere and one shorter only as a whole token', () => {
    const long = gluedValue().slice(0, MASK_ANYWHERE_MIN_LENGTH);
    const short = long.slice(0, MASK_ANYWHERE_MIN_LENGTH - 1);

    expect(withoutValues(`x${long}y`, [long])).toBe(`x${REDACTED}y`);
    expect(withoutValues(`x${short}y ${short}`, [short])).toBe(`x${short}y ${REDACTED}`);
  });

  it('masks a long value inside a longer token', () => {
    const value = gluedValue();

    expect(withoutValues(`pre${value}post_${value}9`, [value])).toBe(`pre${REDACTED}post_${REDACTED}9`);
  });

  it('treats the trimmed form of a padded value by its own length', () => {
    expect(withoutValues('xabx and ab', [' ab '])).toBe(`xabx and ${REDACTED}`);
    expect(withoutValues('x ab x', [' ab '])).toBe(`x ${REDACTED} x`);
  });

  it('masks a short value made of characters a regular expression treats as special', () => {
    expect(withoutValues('a.b and a+b and (a)', ['.', '+'])).toBe('a.b and a+b and (a)');
    expect(withoutValues('x . y + z', ['.', '+'])).toBe(`x ${REDACTED} y ${REDACTED} z`);
  });
});

describe('withoutValues encoded forms', () => {
  it('masks the JSON-escaped form of a value that contains quotes and backslashes', () => {
    const value = `${gluedValue()}"q\\p`;
    const echoed = `bad value ${JSON.stringify(value).slice(1, -1)}`;

    expect(withoutValues(echoed, [value])).toBe(`bad value ${REDACTED}`);
  });

  it('masks the URL-encoded form of a value that contains reserved characters', () => {
    const value = `${gluedValue()} a/b&c=d`;
    const echoed = `GET /x?${keyEqualsValue('v', encodeURIComponent(value))}`;

    expect(withoutValues(echoed, [value])).toBe(`GET /x?${keyEqualsValue('v', REDACTED)}`);
  });

  it('leaves text alone when the encoded forms equal the raw value', () => {
    const value = gluedValue();

    expect(withoutValues(`no ${value} here`, [value])).toBe(`no ${REDACTED} here`);
  });
});

