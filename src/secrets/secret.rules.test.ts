import { UsageError } from '../core/errors';
import { assertSecretKey, invalidKeyError } from './secret.rules';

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
