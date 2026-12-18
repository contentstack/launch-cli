import { UsageError } from '../core/errors';
import { gluedValue } from '../../test/support/glued-value';
import {
  aliasRequiresFromStack,
  SECRET_KEY_INVALID_MESSAGE,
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
});
