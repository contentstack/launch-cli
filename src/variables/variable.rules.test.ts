import { Errors, Parser } from '@oclif/core';

import { UsageError } from '../core/errors';
import { gluedValue } from '../../test/support/glued-value';
import { keyEqualsValue } from '../../test/support/key-value';
import { blankSecretError, invalidKeyError, secretOverlapError } from '../secrets/secret.rules';
import { STACK_VARIABLE_KEYS } from './variable.stack';
import { variableFlags } from './variable.inputs';
import {
  aliasRequiresFromStack,
  asSafeCreateFailure,
  SECRET_KEY_INVALID_MESSAGE,
  secretFlag,
  secretTakesKeyOnly,
  singleDotenv,
} from './variable.rules';

describe('variable rules', () => {
  it('refuses --alias without --from-stack, naming both', () => {
    expect(() => aliasRequiresFromStack({ alias: 'my-prod' }, { alias: 'flag' })).toThrow(UsageError);
    expect(() => aliasRequiresFromStack({ alias: 'my-prod' }, { alias: 'flag' })).toThrow(
      '--alias is only used with --from-stack.',
    );
  });

  it('refuses --alias when --from-stack is false', () => {
    expect(() => aliasRequiresFromStack({ alias: 'my-prod', 'from-stack': false }, {})).toThrow(
      '--alias is only used with --from-stack.',
    );
  });

  it('accepts --alias together with --from-stack', () => {
    expect(() => aliasRequiresFromStack({ alias: 'my-prod', 'from-stack': true }, {})).not.toThrow();
  });

  it.each([[undefined], [null], [''], ['   ']])('accepts a command that supplied no alias (%p)', (alias) => {
    expect(() => aliasRequiresFromStack({ alias, 'from-stack': undefined }, {})).not.toThrow();
    expect(() => aliasRequiresFromStack({ alias }, {})).not.toThrow();
  });

  it('accepts --from-stack on its own', () => {
    expect(() => aliasRequiresFromStack({ 'from-stack': true }, {})).not.toThrow();
  });

  it('refuses more than one --dotenv path as a usage error', () => {
    expect(() => singleDotenv({ dotenv: ['a.env', 'b.env'] }, { dotenv: 'flag' })).toThrow(UsageError);
    expect(() => singleDotenv({ dotenv: ['a.env', 'b.env'] }, { dotenv: 'flag' })).toThrow(
      'Multiple paths were passed to --dotenv. Pass a single path.',
    );
  });

  it.each([[undefined], [[]], [['a.env']]])('accepts no --dotenv or a single one (%p)', (dotenv) => {
    expect(() => singleDotenv({ dotenv }, {})).not.toThrow();
  });

  it.each([['='], [':']])('refuses a secret flag key joined to a value by %p as a usage error that does not echo the value', (separator) => {
    const value = gluedValue();
    const run = () => secretTakesKeyOnly({ secret: ['OK', `STRIPE_KEY${separator}${value}`] }, { secret: 'flag' });

    expect(run).toThrow(UsageError);
    expect(run).toThrow('--secret takes a key only. Give the value at the prompt, on standard input or with --dotenv.');
    expect(run).not.toThrow(value);
  });

  it.each([[' '], ['\t'], ['  ']])(
    'refuses a --secret token with a value after whitespace as a usage error that does not echo it',
    (gap) => {
      const value = gluedValue();
      const run = () => secretTakesKeyOnly({ secret: ['OK', `DB_PASSWORD${gap}${value}`] }, { secret: 'flag' });

      expect(run).toThrow(UsageError);
      expect(run).toThrow(SECRET_KEY_INVALID_MESSAGE);
      expect(run).not.toThrow(value);
      expect(run).not.toThrow('DB_PASSWORD');
    },
  );

  it.each([['1KEY'], ['-KEY'], ['.KEY'], ['KEY!'], ['KÉY'], [' KEY'], ['KEY ']])(
    'refuses --secret %p, which is not an environment variable key',
    (key) => {
      const run = () => secretTakesKeyOnly({ secret: [key] }, { secret: 'flag' });

      expect(run).toThrow(UsageError);
      expect(run).toThrow(SECRET_KEY_INVALID_MESSAGE);
    },
  );

  it.each([['A'], ['_A'], ['a_b'], ['A.B'], ['A-B'], ['A1']])('accepts --secret %p as an environment variable key', (key) => {
    expect(() => secretTakesKeyOnly({ secret: [key] }, {})).not.toThrow();
  });

  it.each([[['']], [['   ']], [['A', '']], [[42]]])('refuses a blank or non-text --secret key (%p)', (secret) => {
    expect(() => secretTakesKeyOnly({ secret }, {})).toThrow(UsageError);
    expect(() => secretTakesKeyOnly({ secret }, {})).toThrow('--secret needs a key. Pass --secret <KEY>.');
  });

  it.each([[undefined], [null], [[]], [['STRIPE_KEY', 'DB_PASSWORD']]])('accepts no --secret or plain keys (%p)', (secret) => {
    expect(() => secretTakesKeyOnly({ secret }, {})).not.toThrow();
  });

  describe('--secret', () => {
    function thrownBy(run: () => void): UsageError {
      try {
        run();
      } catch (error) {
        return error as UsageError;
      }

      throw new Error('Expected the rule to throw.');
    }

    it('refuses a key that is also given through --var as a key and value, naming the key, --var and --secret and never the value', () => {
      const value = gluedValue();

      const error = thrownBy(() => secretFlag({ var: [keyEqualsValue('KEY', value)], secret: ['KEY'] }, {}));

      expect(error).toBeInstanceOf(UsageError);
      expect(error.exitCode).toBe(2);
      expect(error.message).toBe(secretOverlapError('KEY', '--var').message);
      expect(error.message).not.toContain(value);
    });

    it.each([['KEY'], ['KEY=1'], ['KEY:1'], [' KEY =1']])('finds the key of the --var token %p', (token) => {
      expect(() => secretFlag({ var: [token], secret: ['KEY'] }, {})).toThrow(secretOverlapError('KEY', '--var').message);
    });

    it('accepts a --secret next to a --var of another key, and either one alone', () => {
      expect(() => secretFlag({ var: ['OTHER=1'], secret: ['KEY'] }, {})).not.toThrow();
      expect(() => secretFlag({ var: ['OTHER=1'] }, {})).not.toThrow();
      expect(() => secretFlag({ secret: ['KEY'] }, {})).not.toThrow();
    });

    it.each(STACK_VARIABLE_KEYS.map((key) => [key]))(
      'refuses %s, a key --from-stack gives, as a secret, naming --from-stack',
      (key) => {
        expect(() => secretFlag({ 'from-stack': true, secret: [key] }, {})).toThrow(
          secretOverlapError(key, '--from-stack').message,
        );
      },
    );

    it('accepts a stack key as a secret when --from-stack is not passed', () => {
      expect(() => secretFlag({ 'from-stack': false, secret: ['CONTENTSTACK_API_KEY'] }, {})).not.toThrow();
      expect(() => secretFlag({ secret: ['CONTENTSTACK_API_KEY'] }, {})).not.toThrow();
    });

    it.each([[['']], [['   ']], [['A', '']], [['', 'A']], [['A', ' ']], [['\t']]])(
      'refuses the blank --secret entry in %p with exit 2 instead of dropping it',
      (secret) => {
        const error = thrownBy(() => secretFlag({ secret }, {}));

        expect(error).toBeInstanceOf(UsageError);
        expect(error.exitCode).toBe(2);
        expect(error.message).toBe(blankSecretError().message);
        expect(error.message).toContain('--secret cannot be blank');
        expect(error.message).not.toContain('launch:secrets');
      },
    );

    it('refuses a blank entry produced by a trailing comma or a doubled comma, as --secret A, and --secret A,,B', async () => {
      const flags = { secret: variableFlags.secret };

      for (const argv of [['--secret', 'A,'], ['--secret', 'A,,B'], ['--secret', ',']]) {
        const parsed = await Parser.parse(argv, { flags });

        expect(() => secretFlag({ secret: parsed.flags.secret }, {})).toThrow(blankSecretError().message);
      }
    });

    it('accepts a --secret that was not passed, an empty list and non-blank keys', () => {
      expect(() => secretFlag({ secret: undefined }, {})).not.toThrow();
      expect(() => secretFlag({ secret: [] }, {})).not.toThrow();
      expect(() => secretFlag({ secret: ['A', 'B'] }, {})).not.toThrow();
    });

    it('refuses a key and value joined by an equals sign, saying --secret takes a key only and echoing none of the value', () => {
      const value = gluedValue();

      const error = thrownBy(() => secretFlag({ secret: [keyEqualsValue('KEY', value)] }, {}));

      expect(error.message).toContain('--secret takes a key only');
      expect(error.message).not.toContain(value);
    });

    it('refuses --secret KEY:value as a key only message, echoing none of the value', () => {
      const value = gluedValue();

      const error = thrownBy(() => secretFlag({ secret: [`KEY:${value}`] }, {}));

      expect(error.message).toContain('--secret takes a key only');
      expect(error.message).not.toContain(value);
    });

    it('refuses the same key twice from --secret A --secret A and from --secret A,A, naming it once', async () => {
      const flags = { secret: variableFlags.secret };
      const repeated = await Parser.parse(['--secret', 'KEY_A', '--secret', 'KEY_A'], { flags });
      const commaList = await Parser.parse(['--secret', 'KEY_A,KEY_A'], { flags });

      for (const parsed of [repeated, commaList]) {
        const error = thrownBy(() => secretFlag({ secret: parsed.flags.secret }, {}));

        expect(error.message).toContain('--secret KEY_A was given more than once');
        expect(error.message.split('KEY_A').length - 1).toBe(1);
      }
    });

    it.each([['.'], ['..']])('refuses the key %j before looking at anything else', (key) => {
      expect(thrownBy(() => secretFlag({ var: [`${key}=1`], secret: [key] }, {})).message).toBe(
        invalidKeyError(key).message,
      );
    });

    it.each([[undefined], [null], [[]], [false], [0]])('accepts a command that gave no --secret (%p)', (secret) => {
      expect(() => secretFlag({ secret, var: ['A=1'], 'from-stack': true }, {})).not.toThrow();
    });
  });
});

describe('asSafeCreateFailure', () => {
  it.each([['launch:env:create'], ['launch:projects:create']])(
    'replaces a parse failure that echoes a token with the help line of %s, as a usage error',
    async (command) => {
      const value = gluedValue();
      const raw = await Parser.parse(['--secret', 'STRIPE_KEY', value], { flags: { secret: variableFlags.secret } }).catch(
        (error: unknown) => error,
      );

      const safe = asSafeCreateFailure(raw, command) as UsageError;

      expect(raw).toBeInstanceOf(Errors.CLIError);
      expect((raw as Error).message).toContain(value);
      expect(safe).toBeInstanceOf(UsageError);
      expect(safe.exitCode).toBe(2);
      expect(safe.message).toBe(`Run csdx ${command} --help to see its flags.`);
      expect(safe.message).not.toContain(value);
    },
  );

  it('hands a failure that is not a parse failure back untouched', () => {
    const failure = new UsageError('--alias is only used with --from-stack.');

    expect(asSafeCreateFailure(failure, 'launch:env:create')).toBe(failure);
  });
});
