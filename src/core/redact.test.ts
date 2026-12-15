import { REDACTED, redactedColumn, withEveryString } from './redact';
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
