import { inspect } from 'util';
import { gluedValue } from '../../test/support/glued-value';
import { REDACTED } from '../core/redact';
import { LaunchApiError, LaunchNetworkError } from '../transport/errors';
import { ENVIRONMENT_ERROR_MESSAGES, asRedactedFailure } from './environment.errors';

const VARIABLE_CODES: Record<string, string> = {
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.BYTE_SIZE_LIMIT_REACHED':
    'The environment variables are larger than Launch allows. Remove some variables or shorten their values.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.MAX_COUNT_REACHED':
    'This environment has reached its limit on the number of variables.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.DUPLICATE_KEYS': 'The same variable key appears more than once.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_EMPTY': 'A variable key cannot be empty.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_STRING': 'A variable key must be text.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.TOO_LONG': 'A variable key is too long.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.VALUE.NOT_EMPTY': 'A variable value cannot be empty.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.VALUE.NOT_STRING': 'A variable value must be text.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.VALUE.TOO_LONG': 'A variable value is too long.',
};

describe('environment errors', () => {
  it.each(Object.entries(VARIABLE_CODES))('rewords %s without echoing anything from the request', (code, message) => {
    const error = new LaunchApiError(400, [{ code, message: 'API_KEY=never-printed-value rejected' }], ENVIRONMENT_ERROR_MESSAGES);

    expect(error.message).toBe(message);
    expect(error.message).not.toContain('never-printed-value');
  });

  it.each([
    ['launch.GIT_PROVIDER.NOT_FOUND', 'Git provider connection not found. Reconnect the Git provider app in the Launch UI, then try again.'],
    ['launch.GIT_PROVIDER.FORBIDDEN', 'Git provider connection could not be used. Check it in the Launch UI, then try again.'],
    ['launch.GIT_PROVIDER.UNAUTHORIZED_ACCESS', 'Git provider connection could not be used. Check it in the Launch UI, then try again.'],
  ])('rewords the Git provider code %s without echoing the API text', (code, message) => {
    const error = new LaunchApiError(404, [{ code, message: 'External git provider not found.' }], ENVIRONMENT_ERROR_MESSAGES);

    expect(error.message).toBe(message);
  });
});

function withCause<T extends Error>(error: T, cause: unknown): T {
  Object.defineProperty(error, 'cause', { value: cause, writable: true, configurable: true, enumerable: false });
  return error;
}

function redact(error: unknown, value: string): unknown {
  return asRedactedFailure(error, [{ key: 'A', value }], ENVIRONMENT_ERROR_MESSAGES);
}

function surfacesOf(failure: unknown): string[] {
  const error = failure as Error;
  return [JSON.stringify(failure), String(failure), String(error.stack), inspect(failure, { depth: 5 })];
}

describe('asRedactedFailure for an error that is not a Launch error', () => {
  it('keeps the class, the name and the frames of a TypeError and masks the value in message and stack', () => {
    const value = gluedValue();
    const original = new TypeError(`Cannot read properties of ${value}`);

    const failure = redact(original, value) as TypeError;

    expect(failure).toBeInstanceOf(TypeError);
    expect(failure).not.toBe(original);
    expect(failure.name).toBe('TypeError');
    expect(failure.message).toBe(`Cannot read properties of ${REDACTED}`);
    expect(failure.stack).toContain(`TypeError: Cannot read properties of ${REDACTED}`);
    expect(failure.stack).toContain('environment.errors.test.ts');
    expect((failure.stack ?? '').split('\n').slice(1)).toEqual((original.stack ?? '').split('\n').slice(1));
    expect(failure.stack).not.toContain(value);
  });

  it('shows the value nowhere in the error, its stack, its cause chain or its own properties', () => {
    const value = gluedValue();
    const nested = Object.assign(new RangeError(`nested ${value}`), { response: { data: value } });
    const cause = Object.assign(withCause(new Error(`cause ${value}`), nested), { config: { data: value } });
    const original = Object.assign(withCause(new TypeError(`top ${value}`), cause), {
      body: value,
      rawErrors: [value],
    });

    const failure = redact(original, value) as TypeError & { cause: Error & { cause: Error } };

    expect(Object.keys(failure)).toEqual([]);
    expect(Object.keys(failure.cause)).toEqual([]);
    expect(failure.cause).toBeInstanceOf(Error);
    expect(failure.cause.message).toBe(`cause ${REDACTED}`);
    expect(failure.cause.cause).toBeInstanceOf(RangeError);
    expect(failure.cause.cause.message).toBe(`nested ${REDACTED}`);
    expect(failure.cause.cause.stack).toContain(`RangeError: nested ${REDACTED}`);
    for (const surface of [
      ...surfacesOf(failure),
      ...surfacesOf(failure.cause),
      ...surfacesOf(failure.cause.cause),
    ]) {
      expect(surface).not.toContain(value);
    }
    expect(inspect(failure, { depth: 5 })).toContain(`nested ${REDACTED}`);
  });

  it('masks a cause that is text and drops a cause that is neither text nor an error', () => {
    const value = gluedValue();

    const text = redact(withCause(new Error('top'), `body was ${value}`), value) as { cause: unknown };
    const object = redact(withCause(new Error('top'), { data: value }), value) as { cause: unknown };
    const number = redact(withCause(new Error('top'), 7), value) as Error;

    expect(text.cause).toBe(`body was ${REDACTED}`);
    expect(object.cause).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(object, 'cause')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(number, 'cause')).toBe(false);
    expect(inspect(object, { depth: 5 })).not.toContain(value);
  });

  it('ends a cause chain that loops back on itself, without the value', () => {
    const value = gluedValue();
    const first = new Error(`first ${value}`);
    const second = withCause(new Error(`second ${value}`), first);
    withCause(first, second);

    const failure = redact(first, value);

    for (const surface of surfacesOf(failure)) {
      expect(surface).not.toContain(value);
    }
    expect(inspect(failure, { depth: 50 })).toContain(`second ${REDACTED}`);
  });

  it('keeps an own name a subclass set, masked and not enumerable, and builds a stack when there is none', () => {
    class FetchFailure extends Error {
      constructor(message: string) {
        super(message);
        this.name = 'FetchFailure';
      }
    }
    const value = gluedValue();
    const original = new FetchFailure(`failed for ${value}`);
    Object.defineProperty(original, 'stack', { value: undefined, configurable: true });

    const failure = redact(original, value) as FetchFailure;

    expect(failure).toBeInstanceOf(FetchFailure);
    expect(failure.name).toBe('FetchFailure');
    expect(Object.keys(failure)).toEqual([]);
    expect(failure.stack).toBe(`FetchFailure: failed for ${REDACTED}`);
    expect(String(failure)).toBe(`FetchFailure: failed for ${REDACTED}`);
  });

  it('masks every secret value when there are several, in the message, the stack and the cause', () => {
    const [first, second] = [gluedValue(), gluedValue()];
    const original = withCause(new TypeError(`${first} then ${second}`), new Error(`${second} and ${first}`));

    const failure = asRedactedFailure(
      original,
      [
        { key: 'A', value: first },
        { key: 'B', value: second },
      ],
      ENVIRONMENT_ERROR_MESSAGES,
    ) as TypeError & { cause: Error };

    expect(failure.message).toBe(`${REDACTED} then ${REDACTED}`);
    expect(failure.cause.message).toBe(`${REDACTED} and ${REDACTED}`);
    for (const surface of [...surfacesOf(failure), ...surfacesOf(failure.cause)]) {
      expect(surface).not.toContain(first);
      expect(surface).not.toContain(second);
    }
  });
});

describe('asRedactedFailure for a network failure', () => {
  it('keeps the class, the retryable flag and the frames, and a redacted cause instead of the raw HTTP error', () => {
    const value = gluedValue();
    const raw = Object.assign(new Error(`socket hang up sending ${value}`), {
      config: { data: value, headers: { authorization: value } },
      request: { body: value },
      response: { data: value },
    });
    const original = new LaunchNetworkError(`failed sending ${value}`, raw, true);

    const failure = redact(original, value) as LaunchNetworkError;
    const cause = failure.cause as Error & Record<string, unknown>;

    expect(failure).toBeInstanceOf(LaunchNetworkError);
    expect(failure.name).toBe('LaunchNetworkError');
    expect(failure.message).toBe(`failed sending ${REDACTED}`);
    expect(failure.retryable).toBe(true);
    expect(failure.stack).toContain(`LaunchNetworkError: failed sending ${REDACTED}`);
    expect(failure.stack).toContain('environment.errors.test.ts');
    expect(cause).toBeInstanceOf(Error);
    expect(cause).not.toBe(raw);
    expect(cause.message).toBe(`socket hang up sending ${REDACTED}`);
    expect(cause.config).toBeUndefined();
    expect(cause.request).toBeUndefined();
    expect(cause.response).toBeUndefined();
    expect(Object.keys(cause)).toEqual([]);
    for (const surface of [...surfacesOf(failure), ...surfacesOf(cause)]) {
      expect(surface).not.toContain(value);
    }
  });

  it('keeps a network failure with no cause without one', () => {
    const failure = redact(new LaunchNetworkError('down', undefined, false), gluedValue()) as LaunchNetworkError;

    expect(failure).toBeInstanceOf(LaunchNetworkError);
    expect(failure.cause).toBeUndefined();
    expect(failure.retryable).toBe(false);
  });
});

describe('asRedactedFailure for an API failure', () => {
  it('keeps the frames of the original error, masks the value in them and never points at the rebuild', () => {
    const value = gluedValue();
    const original = new LaunchApiError(400, [{ code: 'launch.UNKNOWN', message: `rejected ${value}` }]);

    const failure = redact(original, value) as LaunchApiError;

    expect(failure).toBeInstanceOf(LaunchApiError);
    expect(failure).not.toBe(original);
    expect(failure.stack).toContain(`LaunchApiError: rejected ${REDACTED}`);
    expect(failure.stack).toContain('environment.errors.test.ts');
    expect(failure.stack).not.toContain('asRedactedFailure');
    expect((failure.stack ?? '').split('\n').slice(1)).toEqual((original.stack ?? '').split('\n').slice(1));
    expect(failure.stack).not.toContain(value);
    expect(Object.keys(failure)).not.toContain('stack');
  });
});
