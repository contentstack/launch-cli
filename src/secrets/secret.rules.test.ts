import { Errors, Parser } from '@oclif/core';

import { UsageError } from '../core/errors';
import { catalog } from '../resources';
import { gluedValue } from '../../test/support/glued-value';
import { keyEqualsValue } from '../../test/support/key-value';
import {
  CLIENT_EXPOSED_PREFIXES,
  clientExposedPrefix,
  clientExposedWarning,
  PROMPT_KEY_WORDING,
  assertCreateSecretKeys,
  assertSecretKey,
  asSafeArgvFailure,
  chosenVariableError,
  emptyValueError,
  invalidKeyError,
  multilineValueError,
  secretKeysOf,
  secretOverlapError,
  SECRETS_WITHOUT_TERMINAL_MESSAGE,
} from './secret.rules';

describe('CLIENT_EXPOSED_PREFIXES', () => {
  it('lists the seven public prefixes, in order', () => {
    expect([...CLIENT_EXPOSED_PREFIXES]).toEqual(['NEXT_PUBLIC_', 'NUXT_PUBLIC_', 'VITE_', 'GATSBY_', 'PUBLIC_', 'REACT_APP_', 'NG_APP_']);
  });
});

describe('clientExposedPrefix', () => {
  it.each(CLIENT_EXPOSED_PREFIXES.map((prefix) => [prefix]))('finds %s at the start of a key', (prefix) => {
    expect(clientExposedPrefix(`${prefix}TOKEN`)).toBe(prefix);
    expect(clientExposedPrefix(prefix)).toBe(prefix);
  });

  it.each([
    ['API_TOKEN'],
    ['MY_NEXT_PUBLIC_X'],
    ['NEXT_PUBLIC'],
    ['next_public_x'],
    ['VITE'],
    ['XPUBLIC_X'],
    [''],
  ])('finds none in %p', (key) => {
    expect(clientExposedPrefix(key)).toBeUndefined();
  });
});

describe('clientExposedWarning', () => {
  it.each(CLIENT_EXPOSED_PREFIXES.map((prefix) => [prefix]))(
    'names the key and the prefix and says the value is inlined into client JavaScript at build time for %s',
    (prefix) => {
      const key = `${prefix}ANALYTICS`;

      expect(clientExposedWarning(key)).toBe(
        `Warning: ${key} starts with ${prefix}, so its value is inlined into client JavaScript at build time ` +
          'and is readable by anyone who loads the site. Do not keep a credential under this name.',
      );
    },
  );

  it.each([['API_TOKEN'], ['MY_NEXT_PUBLIC_X']])('is undefined for %s', (key) => {
    expect(clientExposedWarning(key)).toBeUndefined();
  });
});

describe('emptyValueError', () => {
  it('is a usage error that names the key and says nothing was changed', () => {
    const error = emptyValueError('API_TOKEN');

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe('The value for API_TOKEN is empty. A secret needs a non-empty value; nothing was changed.');
  });
});

const SAFE_MESSAGE = 'Run csdx launch:env:create --help to see its flags.';

describe('asSafeArgvFailure', () => {
  const secret = gluedValue();
  async function realParseFailure(argv: string[]): Promise<unknown> {
    return Parser.parse(argv, { flags: { key: catalog.key, yes: catalog.yes }, strict: true }).catch(
      (error: unknown) => error,
    );
  }

  it.each([
    ['an unexpected positional', ['--key', 'K', '--', secret], true],
    ['an unknown long flag with =', [keyEqualsValue('--value', secret)], true],
    ['an unknown long flag', ['--value', secret], false],
    ['an unknown short flag with an attached value', [`-v${secret}`], true],
  ])('replaces the real oclif parse error for %s by a usage error with the given message and no argv token', async (_label, argv, echoed) => {
    const raw = await realParseFailure(argv);

    expect(raw).toBeInstanceOf(Errors.CLIError);
    expect((raw as Error).message.includes(secret)).toBe(echoed);

    const safe = asSafeArgvFailure(raw, SAFE_MESSAGE) as UsageError;

    expect(safe).toBeInstanceOf(UsageError);
    expect(safe.exitCode).toBe(2);
    expect(safe.message).toBe(SAFE_MESSAGE);
    expect(safe.message).not.toContain(secret);
  });

  it('leaves a CLI error that is not a parse error as it is', () => {
    const error = new Errors.CLIError(`plain ${secret}`);

    expect(asSafeArgvFailure(error, SAFE_MESSAGE)).toBe(error);
  });

  it('leaves an error that is not a CLI error as it is', () => {
    const error = new Error('boom');

    expect(asSafeArgvFailure(error, SAFE_MESSAGE)).toBe(error);
  });

  it('leaves a value that is not an error as it is', () => {
    expect(asSafeArgvFailure('text', SAFE_MESSAGE)).toBe('text');
  });

  it('replaces a parse error raised by another copy of oclif, as csdx 2 hands its own to plugins', () => {
    const raw = Object.assign(new Error(`Unexpected argument: ${secret}`), { oclif: { exit: 2 }, parse: {} });

    const safe = asSafeArgvFailure(raw, SAFE_MESSAGE) as UsageError;

    expect(raw).not.toBeInstanceOf(Errors.CLIError);
    expect(safe).toBeInstanceOf(UsageError);
    expect(safe.message).toBe(SAFE_MESSAGE);
    expect(safe.message).not.toContain(secret);
  });
});

describe('assertSecretKey', () => {
  it.each([['.'], ['..']])('refuses %j with a usage error naming the key', (key) => {
    const thrown = ((): UsageError | undefined => {
      try {
        assertSecretKey(key);
      } catch (error) {
        return error as UsageError;
      }

      return undefined;
    })();

    expect(thrown).toBeInstanceOf(UsageError);
    expect(thrown?.exitCode).toBe(2);
    expect(thrown?.message).toBe(invalidKeyError(key).message);
    expect(thrown?.message).toContain(`"${key}"`);
  });

  it.each([['API_TOKEN'], ['...'], ['.env'], ['a.b'], ['a..'], [' . '], ['%2e%2e'], ['a/b'], ['']])(
    'accepts %j',
    (key) => {
      expect(() => assertSecretKey(key)).not.toThrow();
    },
  );
});

function thrownBy(run: () => void): UsageError {
  try {
    run();
  } catch (error) {
    return error as UsageError;
  }

  throw new Error('Expected the call to throw.');
}

describe('secretKeysOf', () => {
  it('keeps the keys in order and drops the entries that are empty or only spaces', () => {
    expect(secretKeysOf(['A', '', 'B', '   ', 'C'])).toEqual(['A', 'B', 'C']);
  });

  it.each([[undefined], [null], [false], [0], [''], ['A']])('reads %p as no keys', (value) => {
    expect(secretKeysOf(value)).toEqual([]);
  });

  it('drops an entry that is not text', () => {
    expect(secretKeysOf(['A', null, 0, false, undefined, 'B'])).toEqual(['A', 'B']);
  });
});

describe('assertCreateSecretKeys', () => {
  it('accepts distinct keys, and none at all', () => {
    expect(() => assertCreateSecretKeys(['A', 'B', 'C'])).not.toThrow();
    expect(() => assertCreateSecretKeys([])).not.toThrow();
  });

  it('refuses a key given as KEY=value, says --secret takes a key only and echoes none of the value', () => {
    const value = gluedValue();

    const error = thrownBy(() => assertCreateSecretKeys([keyEqualsValue('KEY', value)]));

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toContain('--secret takes a key only');
    expect(error.message).not.toContain(value);
    expect(error.message).not.toContain('KEY');
  });

  it.each([['KEY:value'], ['KEY:']])('refuses %p, which the variable syntax would split at the colon, as a key only message with no value', (key) => {
    const value = gluedValue();

    const error = thrownBy(() => assertCreateSecretKeys([`${key}${value}`]));

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toContain('--secret takes a key only');
    expect(error.message).not.toContain(value);
    expect(error.message).not.toContain('KEY');
  });

  it('words a refused KEY=value, KEY:value and repeat for the prompt without naming --secret', () => {
    const value = gluedValue();

    const equals = thrownBy(() => assertCreateSecretKeys([keyEqualsValue('KEY', value)], PROMPT_KEY_WORDING));
    const colon = thrownBy(() => assertCreateSecretKeys([`KEY:${value}`], PROMPT_KEY_WORDING));
    const repeated = thrownBy(() => assertCreateSecretKeys(['KEY_A', 'KEY_A'], PROMPT_KEY_WORDING));

    expect(equals.message).toBe('Enter keys only, not KEY=value.');
    expect(colon.message).toBe('Enter keys only, not KEY=value.');
    expect(repeated.message).toBe('KEY_A was entered more than once. Enter each key once.');
    expect(`${equals.message}${colon.message}${repeated.message}`).not.toContain('--secret');
    expect(`${equals.message}${colon.message}`).not.toContain(value);
  });

  it.each([['A', ['A', 'A']], ['KEY_A', ['KEY_A', 'B', 'KEY_A']]])(
    'refuses %s given twice as a usage error that names it once',
    (key, keys) => {
      const error = thrownBy(() => assertCreateSecretKeys(keys));

      expect(error).toBeInstanceOf(UsageError);
      expect(error.exitCode).toBe(2);
      expect(error.message).toContain(`--secret ${key} was given more than once`);
      expect(error.message.split(key).length - 1).toBe(1);
    },
  );

  it.each([['.'], ['..']])('refuses the key %j as invalidKeyError does', (key) => {
    const error = thrownBy(() => assertCreateSecretKeys(['A', key]));

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(invalidKeyError(key).message);
  });

  it('judges a key before a repeat of it, so an invalid key is named as invalid', () => {
    expect(thrownBy(() => assertCreateSecretKeys(['.', '.'])).message).toBe(invalidKeyError('.').message);
  });
});

describe('multilineValueError', () => {
  it('is a usage error that names the key and the line break, and carries no value', () => {
    const error = multilineValueError('API_TOKEN');

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'The value for API_TOKEN has a line break. A secret value must be a single line; nothing was changed.',
    );
  });
});

describe('secretOverlapError', () => {
  it.each([['--var'], ['--dotenv'], ['--from-stack']])('names the key, %s and --secret', (source) => {
    const error = secretOverlapError('KEY', source);

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      `KEY is given both in ${source} and in --secret. A key is either a variable or a secret; pass it once.`,
    );
  });
});

describe('SECRETS_WITHOUT_TERMINAL_MESSAGE', () => {
  it('says to create it first with one --secret and then run launch:variables:set --secret <KEY> for each remaining key', () => {
    expect(SECRETS_WITHOUT_TERMINAL_MESSAGE).toBe(
      'Without a terminal only one --secret can be passed, because only one value can be piped in. ' +
        'Create it first with a single --secret, then run csdx launch:variables:set --secret <KEY> for each remaining key.',
    );
  });

  it('never points at launch:secrets:*, which does not fit a create command', () => {
    expect(SECRETS_WITHOUT_TERMINAL_MESSAGE).not.toContain('launch:secrets');
  });
});

describe('chosenVariableError', () => {
  it('names the key as already one of the variables chosen, without naming --secret', () => {
    const error = chosenVariableError('KEY');

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'KEY is already one of the variables you chose. A key is either a variable or a secret; enter it once.',
    );
    expect(error.message).not.toContain('--secret');
  });
});
