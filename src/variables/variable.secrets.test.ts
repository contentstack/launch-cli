import { randomUUID } from 'node:crypto';

import { gluedValue } from '../../test/support/glued-value';
import { UsageError } from '../core/errors';
import type { ServiceContext } from '../core/service-context';
import { SecretKeyConflictError } from './variable.errors';
import {
  MAX_BYTES,
  MAX_ENTRIES,
  MAX_VALUE_LENGTH,
  STDIN_PATH,
  assertByteLimit,
  assertDistinctSecrets,
  assertEntryLimit,
  assertMovesConfirmable,
  assertNoBareVariables,
  assertNoDotenvOnTerminal,
  assertNotAlsoVariable,
  assertNotHeldSecrets,
  assertPipedValues,
  assertSecretValue,
  assertStoredValuesNotEmpty,
  assertStoredValuesSingleLine,
  assertStreamKeysNamed,
  withoutTrailingNewline,
} from './variable.secrets';

function terminal(isTTY: boolean): ServiceContext {
  return { isTTY } as ServiceContext;
}

function caught(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }

  return undefined;
}

function keysNamed(count: number, prefix: string): string[] {
  return Array.from({ length: count }, (_unused, index) => `${prefix}${index}`);
}

describe('assertDistinctSecrets', () => {
  it('accepts keys that are all different', () => {
    expect(caught(() => assertDistinctSecrets(['A', 'B', 'C']))).toBeUndefined();
  });

  it('names a repeated key once, in the singular, however often it repeats', () => {
    const error = caught(() => assertDistinctSecrets(['A', 'B', 'A', 'A'])) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe('A was passed to --secret more than once. Pass each key once.');
  });

  it('names several repeated keys in the plural', () => {
    const error = caught(() => assertDistinctSecrets(['A', 'B', 'A', 'B'])) as UsageError;

    expect(error.message).toBe('A, B were passed to --secret more than once. Pass each key once.');
  });
});

describe('assertNotAlsoVariable', () => {
  it('accepts a --var list that shares no key with --secret', () => {
    expect(caught(() => assertNotAlsoVariable([{ key: 'API_URL', value: 'x' }], ['STRIPE_KEY']))).toBeUndefined();
  });

  it('names a key in both, never its value', () => {
    const value = gluedValue();
    const error = caught(() => assertNotAlsoVariable([{ key: 'STRIPE_KEY', value }], ['STRIPE_KEY'])) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'STRIPE_KEY is in both --var and --secret. A secret value never goes on the command line: remove it from --var.',
    );
    expect(error.message).not.toContain(value);
  });

  it('names several keys in the plural', () => {
    const assignments = [
      { key: 'A', value: undefined },
      { key: 'B', value: 'x' },
    ];
    const error = caught(() => assertNotAlsoVariable(assignments, ['A', 'B', 'C'])) as UsageError;

    expect(error.message).toBe(
      'A, B are in both --var and --secret. A secret value never goes on the command line: remove it from --var.',
    );
  });
});

describe('assertNoBareVariables', () => {
  it('accepts a bare key on a terminal, where it is asked for', () => {
    expect(caught(() => assertNoBareVariables([{ key: 'A', value: undefined }], terminal(true)))).toBeUndefined();
  });

  it('accepts variables that all carry a value without a terminal', () => {
    expect(caught(() => assertNoBareVariables([{ key: 'A', value: 'x' }], terminal(false)))).toBeUndefined();
  });

  it('refuses one bare key without a terminal, since standard input is for the secret', () => {
    const error = caught(() => assertNoBareVariables([{ key: 'A', value: undefined }], terminal(false))) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'A has no value. With --secret, standard input is for the secret: pass --var <KEY>=<value>, or use --dotenv <path>.',
    );
  });

  it('refuses several bare keys in the plural and leaves out the ones with a value', () => {
    const assignments = [
      { key: 'A', value: undefined },
      { key: 'B', value: 'x' },
      { key: 'C', value: undefined },
    ];
    const error = caught(() => assertNoBareVariables(assignments, terminal(false))) as UsageError;

    expect(error.message).toContain('A, C have no value.');
    expect(error.message).not.toContain('B');
  });
});

describe('assertPipedValues', () => {
  it('accepts any number of missing values on a terminal, where each is asked for', () => {
    expect(caught(() => assertPipedValues(['A', 'B'], terminal(true), true))).toBeUndefined();
  });

  it('accepts no missing value without a terminal', () => {
    expect(caught(() => assertPipedValues([], terminal(false), true))).toBeUndefined();
  });

  it('accepts one missing value without a terminal when standard input carries no dotenv text', () => {
    expect(caught(() => assertPipedValues(['A'], terminal(false), false))).toBeUndefined();
  });

  it('names the keys the dotenv text on standard input lacks, with the line to add for each', () => {
    const error = caught(() => assertPipedValues(['A', 'B'], terminal(false), true)) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'No value for A, B was found in the dotenv text on standard input. Add A=<value>, B=<value> to it.',
    );
  });

  it('refuses two keys that both need the one value standard input can carry', () => {
    const error = caught(() => assertPipedValues(['A', 'B'], terminal(false), false)) as UsageError;

    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'A, B each need a value, and only one value can be piped in. ' +
        'Pipe KEY=value lines into --dotenv - instead, or use --dotenv <path>.',
    );
  });
});

describe('assertStreamKeysNamed', () => {
  it('accepts a stream whose keys --secret all names', () => {
    expect(caught(() => assertStreamKeysNamed(['A', 'B'], ['A', 'B', 'C']))).toBeUndefined();
  });

  it('names one unnamed key in the singular', () => {
    const error = caught(() => assertStreamKeysNamed(['A', 'B'], ['A'])) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'The dotenv text on standard input holds B, which is not named in --secret and would be saved as a readable variable. ' +
        'Name it in --secret, remove it from the input, or use --dotenv <path> to set variables and secrets together.',
    );
  });

  it('names several unnamed keys in the plural', () => {
    const error = caught(() => assertStreamKeysNamed(['A', 'B', 'C'], ['A'])) as UsageError;

    expect(error.message).toBe(
      'The dotenv text on standard input holds B, C, which are not named in --secret and would be saved as readable variables. ' +
        'Name them in --secret, remove them from the input, or use --dotenv <path> to set variables and secrets together.',
    );
  });
});

describe('assertNoDotenvOnTerminal', () => {
  it('accepts --dotenv - without a terminal', () => {
    expect(caught(() => assertNoDotenvOnTerminal([STDIN_PATH], terminal(false)))).toBeUndefined();
  });

  it.each([[undefined], [[]], [['.env', '.env.local']]])('accepts %j on a terminal', (files) => {
    expect(caught(() => assertNoDotenvOnTerminal(files, terminal(true)))).toBeUndefined();
  });

  it('refuses --dotenv - on a terminal and says how to pipe the text in', () => {
    const error = caught(() => assertNoDotenvOnTerminal(['.env', STDIN_PATH], terminal(true))) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toContain('--dotenv - reads the dotenv text from standard input, and this is a terminal.');
    expect(error.message).toContain('csdx launch:variables:set --secret STRIPE_KEY --dotenv -');
  });
});

describe('assertMovesConfirmable', () => {
  it.each([
    ['no move without a terminal or --yes', [], false, undefined],
    ['a move on a terminal without --yes', ['A'], true, undefined],
    ['a move without a terminal with --yes', ['A'], false, true],
  ])('accepts %s', (_label, moves, isTTY, yes) => {
    expect(caught(() => assertMovesConfirmable(moves, terminal(isTTY), yes))).toBeUndefined();
  });

  it.each([[undefined], [false]])('refuses a move without a terminal when --yes is %p, naming the keys and --yes', (yes) => {
    const error = caught(() => assertMovesConfirmable(['A', 'B'], terminal(false), yes)) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'A, B are variables. Moving them to secrets needs confirmation. ' +
        'Pass --yes to confirm without an interactive terminal.',
    );
  });
});

describe('assertStoredValuesSingleLine', () => {
  it('accepts keys whose stored value is one line, has no value field or is not stored', () => {
    const stored = new Map([['A', `${gluedValue()} ${gluedValue()}`]]);

    expect(caught(() => assertStoredValuesSingleLine(['A', 'B'], stored))).toBeUndefined();
  });

  it.each([['\n'], ['\r'], ['\r\n']])('names a key whose stored value has a line break (%j), never the value', (lineBreak) => {
    const first = gluedValue();
    const second = gluedValue();
    const stored = new Map([['A', `${first}${lineBreak}${second}`]]);
    const error = caught(() => assertStoredValuesSingleLine(['A'], stored)) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe("A can't become a secret because its value spans several lines.");
    expect(error.message).not.toContain(first);
    expect(error.message).not.toContain(second);
  });

  it('names every key that has a line break in the plural', () => {
    const stored = new Map([
      ['A', `${gluedValue()}\n${gluedValue()}`],
      ['B', gluedValue()],
      ['C', `${gluedValue()}\r${gluedValue()}`],
    ]);
    const error = caught(() => assertStoredValuesSingleLine(['A', 'B', 'C'], stored)) as UsageError;

    expect(error.message).toBe("A, C can't become secrets because their values span several lines.");
  });
});

describe('assertStoredValuesNotEmpty', () => {
  it('accepts a key whose stored value is text, has no value field or is not stored', () => {
    const stored = new Map([['A', gluedValue()]]);

    expect(caught(() => assertStoredValuesNotEmpty(['A', 'B'], stored))).toBeUndefined();
  });

  it('accepts a key whose stored value has text around spaces', () => {
    const stored = new Map([['A', ` ${gluedValue()} `]]);

    expect(caught(() => assertStoredValuesNotEmpty(['A'], stored))).toBeUndefined();
  });

  it.each([
    ['empty', ''],
    ['spaces', '   '],
    ['a tab', '\t'],
    ['a line break', '\n'],
    ['null', null],
  ])('refuses a key whose stored value is %s with exit code 2', (_label, value) => {
    const stored = new Map<string, string | null>([['A', value]]);

    const error = caught(() => assertStoredValuesNotEmpty(['A'], stored)) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe("A can't become a secret because its stored value is empty.");
  });

  it('accepts a stored empty value for a key that is not being checked', () => {
    expect(caught(() => assertStoredValuesNotEmpty(['B'], new Map([['A', '']])))).toBeUndefined();
  });

  it('names a key whose stored value is empty', () => {
    const error = caught(() => assertStoredValuesNotEmpty(['A'], new Map([['A', '']]))) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe("A can't become a secret because its stored value is empty.");
  });

  it('names every key whose stored value is empty in the plural', () => {
    const stored = new Map<string, string | null>([
      ['A', '  '],
      ['B', gluedValue()],
      ['C', null],
    ]);
    const error = caught(() => assertStoredValuesNotEmpty(['A', 'B', 'C'], stored)) as UsageError;

    expect(error.message).toBe("A, C can't become secrets because their stored values are empty.");
  });
});

describe('assertNotHeldSecrets', () => {
  it('accepts variable keys that are not held secrets', () => {
    expect(caught(() => assertNotHeldSecrets(['A', 'B'], new Set(['C'])))).toBeUndefined();
  });

  it('names each held secret once, however often the variable key repeats, with the way to replace it', () => {
    const error = caught(() => assertNotHeldSecrets(['A', 'B', 'A'], new Set(['A', 'D']))) as SecretKeyConflictError;

    expect(error).toBeInstanceOf(SecretKeyConflictError);
    expect(error.exitCode).toBe(1);
    expect(error.keys).toEqual(['A']);
    expect(error.message).toBe('A is a secret. Use --secret A to replace its value.');
  });
});

describe('assertSecretValue', () => {
  it('accepts a value of one line, spaces inside it included', () => {
    expect(caught(() => assertSecretValue('STRIPE_KEY', `  ${gluedValue()} with spaces `))).toBeUndefined();
  });

  it.each([[''], ['   '], ['\t']])('refuses the empty or blank value %j as a usage error naming the key', (value) => {
    const error = caught(() => assertSecretValue('STRIPE_KEY', value)) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'The value for STRIPE_KEY is empty. A secret needs a non-empty value; nothing was changed.',
    );
  });

  it.each([['\n'], ['\r\n'], ['\r']])('refuses a value with the line break %j, without echoing the value', (lineBreak) => {
    const value = gluedValue();
    const error = caught(() => assertSecretValue('STRIPE_KEY', `${value}${lineBreak}${value}`)) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'The value for STRIPE_KEY has more than one line. A secret value must be a single line; nothing was changed.',
    );
    expect(error.message).not.toContain(value);
  });
});

describe('assertSecretValue length', () => {
  it('accepts a value of exactly 10000 characters', () => {
    expect(MAX_VALUE_LENGTH).toBe(10_000);
    expect(caught(() => assertSecretValue('STRIPE_KEY', 'v'.repeat(MAX_VALUE_LENGTH)))).toBeUndefined();
  });

  it('refuses a value one character over the limit, naming the key and the length, never the value', () => {
    const value = `${gluedValue()}${'v'.repeat(MAX_VALUE_LENGTH)}`;
    const error = caught(() => assertSecretValue('STRIPE_KEY', value)) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      `The value for STRIPE_KEY is ${value.length} characters, and one value is limited to 10000 characters; nothing was changed.`,
    );
    expect(error.message).not.toContain(value);
  });

  it('refuses one character over the limit exactly', () => {
    expect(caught(() => assertSecretValue('STRIPE_KEY', 'v'.repeat(MAX_VALUE_LENGTH + 1)))).toBeInstanceOf(UsageError);
  });
});

describe('assertEntryLimit', () => {
  it('accepts a change that leaves exactly the limit, 128 variables and secrets together', () => {
    const held = { variables: new Set(keysNamed(100, 'V')), secrets: new Set(keysNamed(20, 'S')) };

    expect(MAX_ENTRIES).toBe(128);
    expect(caught(() => assertEntryLimit(held, keysNamed(5, 'NEW_V'), keysNamed(3, 'NEW_S')))).toBeUndefined();
  });

  it('refuses a change that leaves one more than the limit, and says how many it would leave', () => {
    const held = { variables: new Set(keysNamed(100, 'V')), secrets: new Set(keysNamed(20, 'S')) };
    const error = caught(() => assertEntryLimit(held, keysNamed(5, 'NEW_V'), keysNamed(4, 'NEW_S'))) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'This change would leave 129 variables and secrets in the environment, and the limit is 128. Nothing was changed.',
    );
  });

  it('counts a key that is already held once, so a replace or an overwrite adds nothing', () => {
    const held = { variables: new Set(keysNamed(100, 'V')), secrets: new Set(keysNamed(28, 'S')) };

    expect(caught(() => assertEntryLimit(held, ['V0', 'V1', 'V0'], ['S0', 'S1', 'S0']))).toBeUndefined();
  });

  it('counts a new key once however often it repeats', () => {
    const held = { variables: new Set(keysNamed(127, 'V')), secrets: new Set<string>() };

    expect(caught(() => assertEntryLimit(held, ['NEW', 'NEW'], []))).toBeUndefined();
  });
});

describe('assertByteLimit', () => {
  const ENTRY_OVERHEAD = 4;

  function entryOfBytes(bytes: number): { key: string; value: string } {
    return { key: 'K', value: 'v'.repeat(bytes - 1) };
  }

  function refusalFor(total: number): string {
    return (
      `This request counts ${total} bytes, which includes ${ENTRY_OVERHEAD} bytes for each entry, ` +
      `and one request must stay under ${MAX_BYTES} bytes (14 KB). Nothing was changed.`
    );
  }

  it('allows a request that counts 14335 bytes and refuses one that counts exactly 14336', () => {
    expect(MAX_BYTES).toBe(14336);
    expect(caught(() => assertByteLimit([entryOfBytes(MAX_BYTES - ENTRY_OVERHEAD - 1)]))).toBeUndefined();

    const error = caught(() => assertByteLimit([entryOfBytes(MAX_BYTES - ENTRY_OVERHEAD)])) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(refusalFor(14336));
  });

  it('says the counted total, one byte further over, in the refusal', () => {
    const error = caught(() => assertByteLimit([entryOfBytes(MAX_BYTES - ENTRY_OVERHEAD + 1)])) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(refusalFor(14337));
  });

  it('adds 4 bytes for each of several entries on top of their own bytes', () => {
    const allowed = [entryOfBytes(7000), entryOfBytes(7327)];
    const atLimit = [entryOfBytes(7000), entryOfBytes(7328)];
    const overLimit = [entryOfBytes(7000), entryOfBytes(7329)];

    expect(caught(() => assertByteLimit(allowed))).toBeUndefined();
    expect((caught(() => assertByteLimit(atLimit)) as UsageError).message).toBe(refusalFor(14336));
    expect((caught(() => assertByteLimit(overLimit)) as UsageError).message).toBe(refusalFor(14337));
  });

  it('counts UTF-8 bytes, not characters', () => {
    const multibyte = { key: 'K', value: '€'.repeat(Math.ceil(MAX_BYTES / 3)) };

    expect(multibyte.value.length).toBeLessThan(MAX_BYTES);
    expect(caught(() => assertByteLimit([multibyte]))).toBeInstanceOf(UsageError);
  });

  it('never echoes a name or a value in its refusal', () => {
    const value = `${randomUUID()}${'x'.repeat(MAX_BYTES)}`;
    const error = caught(() => assertByteLimit([{ key: 'STRIPE_KEY', value }])) as UsageError;

    expect(error.message).not.toContain(value);
    expect(error.message).not.toContain('STRIPE_KEY');
  });
});

describe('withoutTrailingNewline', () => {
  it.each([
    ['abc\n', 'abc'],
    ['abc\r\n', 'abc'],
    ['abc', 'abc'],
    ['abc\n\n', 'abc\n'],
    ['a\nb', 'a\nb'],
    ['\n', ''],
  ])('turns %j into %j', (text, expected) => {
    expect(withoutTrailingNewline(text)).toBe(expected);
  });
});
