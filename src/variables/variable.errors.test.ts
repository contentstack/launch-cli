import { randomUUID } from 'node:crypto';

import { EXIT_RUNTIME } from '../core/constants';
import { SESSION_TIMED_OUT_MESSAGE, LaunchApiError, LaunchNetworkError, parseErrorEnvelope, refusalError } from '../transport/errors';
import {
  RemovalFailedError,
  SecretsNotRemovedError,
  SecretsRemovalStoppedError,
  withoutSecretValues,
} from './variable.errors';

describe('SecretsNotRemovedError', () => {
  it.each([
    [['A'], 1, '1 of 1 secret was not removed: A.'],
    [['A', 'B'], 2, '2 of 2 secrets were not removed: A, B.'],
    [['B'], 3, '1 of 3 secrets were not removed: B.'],
  ])('names the keys that stayed and counts them against the request (%p of %i)', (keys, total, message) => {
    const error = new SecretsNotRemovedError(keys, total);

    expect(error.name).toBe('SecretsNotRemovedError');
    expect(error.exitCode).toBe(EXIT_RUNTIME);
    expect(error.message).toBe(message);
  });
});

describe('SecretsRemovalStoppedError', () => {
  it('names the cause, the keys removed, the keys that failed and the keys never attempted', () => {
    const cause = new LaunchNetworkError('cannot reach the Launch API', undefined);

    const error = new SecretsRemovalStoppedError({ removed: ['A', 'B'], failed: ['C'], notAttempted: ['D', 'E'], cause });

    expect(error.name).toBe('SecretsRemovalStoppedError');
    expect(error.exitCode).toBe(EXIT_RUNTIME);
    expect(error.cause).toBe(cause);
    expect(error.message).toBe(
      'Stopped at secret C: cannot reach the Launch API\nRemoved: A, B.\nFailed: C.\nNot attempted: D, E.',
    );
  });

  it('says none for an empty group and counts earlier API failures with the key it stopped on', () => {
    const error = new SecretsRemovalStoppedError({
      removed: [],
      failed: ['A', 'B'],
      notAttempted: [],
      cause: new Error('boom'),
    });

    expect(error.message).toBe('Stopped at secret B: boom\nRemoved: none.\nFailed: A, B.\nNot attempted: none.');
  });

  it('says it stopped at the variables when the variables patch is where it stopped', () => {
    const error = new SecretsRemovalStoppedError({
      removed: [],
      failed: ['A', 'B'],
      notAttempted: ['C'],
      cause: new Error('boom'),
      at: 'variables',
    });

    expect(error.message).toBe('Stopped at the variables: boom\nRemoved: none.\nFailed: A, B.\nNot attempted: C.');
  });

  it('words a cause that is not an error from its text', () => {
    const error = new SecretsRemovalStoppedError({ removed: ['A'], failed: ['B'], notAttempted: [], cause: 'socket closed' });

    expect(error.message).toBe('Stopped at secret B: socket closed\nRemoved: A.\nFailed: B.\nNot attempted: none.');
    expect(error.cause).toBe('socket closed');
  });
});

describe('removal errors', () => {
  it('words a combined failure from the cause message, or from the text of a cause that is not an Error', () => {
    const fromError = new RemovalFailedError(['A', 'B'], ['C'], new Error('refused'));
    const fromText = new RemovalFailedError(['A'], ['C', 'D'], 'plain failure');

    expect(fromError.exitCode).toBe(1);
    expect(fromError.message).toBe(
      'Some keys were not removed. Variables left in place: A, B (refused). Secrets left in place: C.',
    );
    expect(fromText.message).toBe(
      'Some keys were not removed. Variables left in place: A (plain failure). Secrets left in place: C, D.',
    );
    expect(fromText.cause).toBe('plain failure');
  });

  it('words a stopped run from the text of a cause that is not an Error', () => {
    const stopped = new SecretsRemovalStoppedError({
      removed: [],
      failed: ['A'],
      notAttempted: ['B'],
      cause: 'plain failure',
    });

    expect(stopped.message).toBe(
      'Stopped at secret A: plain failure\nRemoved: none.\nFailed: A.\nNot attempted: B.',
    );
  });
});

describe('withoutSecretValues', () => {
  it('strips the value from the message of every entry and from the raw entries', () => {
    const secret = randomUUID();
    const error = parseErrorEnvelope(400, {
      errors: [
        { code: 'launch.X.ONE', message: `value ${secret} is bad` },
        { field: { code: 'launch.X.TWO', message: secret } },
        { code: 'launch.X.THREE', detail: [`kept ${secret}`, 7] },
      ],
    });

    const redacted = withoutSecretValues(error, [secret], {}) as LaunchApiError;

    expect(redacted).toBeInstanceOf(LaunchApiError);
    expect(redacted.status).toBe(400);
    expect(redacted.message).toBe('value •••••• is bad');
    expect(JSON.stringify(redacted.errors)).not.toContain(secret);
    expect(JSON.stringify(redacted.rawErrors)).not.toContain(secret);
    expect(redacted.rawErrors).toHaveLength(3);
    expect(redacted.rawErrors[2]).toEqual({ code: 'launch.X.THREE', detail: ['kept ••••••', 7] });
  });

  it('keeps a body without an errors array unenveloped, so a 403 is not reworded as a permission refusal', () => {
    const error = parseErrorEnvelope(403, { status: 403 });

    const redacted = withoutSecretValues(error, [randomUUID()], {}) as LaunchApiError;

    expect(redacted.enveloped).toBe(false);
    expect(redacted.message).toBe(error.message);
    expect(redacted.message).not.toContain('Permission denied');
  });

  it('keeps an enveloped 403 worded as a permission refusal', () => {
    const error = parseErrorEnvelope(403, { errors: [] });

    const redacted = withoutSecretValues(error, [randomUUID()], {}) as LaunchApiError;

    expect(redacted.enveloped).toBe(true);
    expect(redacted.message).toBe(error.message);
  });

  it('returns a session-expired refusal unchanged', () => {
    const error = refusalError(403, { error_message: 'The access token is invalid or expired' });

    const redacted = withoutSecretValues(error, [randomUUID()], {});

    expect(redacted).toBe(error);
    expect((redacted as LaunchApiError).message).toBe(SESSION_TIMED_OUT_MESSAGE);
  });
});
