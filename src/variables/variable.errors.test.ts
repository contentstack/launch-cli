import { EXIT_RUNTIME } from '../core/constants';
import { LaunchNetworkError } from '../transport/errors';
import { RemovalFailedError, SecretsNotRemovedError, SecretsRemovalStoppedError } from './variable.errors';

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
