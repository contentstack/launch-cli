import { EXIT_RUNTIME } from '../core/constants';
import { SessionExpiredError } from '../core/errors';
import { SecretInputTimeoutError } from '../core/secret-input';
import { LaunchApiError, LaunchNetworkError, SESSION_TIMED_OUT_MESSAGE, parseErrorEnvelope, refusalError } from '../transport/errors';
import {
  SECRETS_ERROR_MESSAGES,
  asMoveFailureAfterSave,
  asReadFailure,
  asWriteFailure,
  createPipeExample,
} from './secrets.errors';

const PREFIX = 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS';
const CONCURRENT_UPDATE = 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE';

function failure(status: number, body: unknown): LaunchApiError {
  return parseErrorEnvelope(status, body, SECRETS_ERROR_MESSAGES);
}

describe('SECRETS_ERROR_MESSAGES', () => {
  it.each([
    [`${PREFIX}.KEY.NOT_FOUND`, 'No secret with that key exists in this environment.'],
    [
      'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE',
      "Another change to this environment's variables and secrets landed at the same moment, so nothing was changed. Run the command again.",
    ],
    ['launch.ENVIRONMENT.NOT_FOUND', 'The project or environment was not found.'],
    ['launch.PROJECT.NOT_FOUND', 'The project or environment was not found.'],
    [
      'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND',
      'A key to move to secrets is no longer a variable in this environment.',
    ],
  ])('words %s in the CLI own words, whatever text the API sent', (code, message) => {
    const error = failure(409, { errors: [{ code, message: 'text from the API' }] });

    expect(error.message).toBe(message);
    expect(error.code).toBe(code);
    expect(error.exitCode).toBe(EXIT_RUNTIME);
  });
});

describe('asReadFailure', () => {
  it('passes a failure that is not an API error through untouched', () => {
    const error = new Error('socket closed');

    expect(asReadFailure(error)).toBe(error);
  });

  it.each([
    ['an empty body', {}],
    ['an unrelated code', { errors: [{ code: 'launch.UNKNOWN_403', message: 'Forbidden' }] }],
    ['no code', { errors: [{ message: 'Forbidden' }] }],
  ])('words a 403 as needing permission to view the environment for %s', (_label, body) => {
    const error = asReadFailure(failure(403, body)) as LaunchApiError;

    expect(error).toBeInstanceOf(LaunchApiError);
    expect(error.status).toBe(403);
    expect(error.message).toBe('Permission is needed to view the secrets of this environment.');
    expect(error.exitCode).toBe(EXIT_RUNTIME);
  });

  it.each([
    ['an environment code', { errors: [{ code: 'launch.ENVIRONMENT.NOT_FOUND', message: 'Environment not found.' }] }],
    ['a project code', { errors: [{ code: 'launch.PROJECT.NOT_FOUND', message: 'Project not found.' }] }],
  ])('words a 404 as a missing project or environment for %s', (_label, body) => {
    const error = asReadFailure(failure(404, body)) as LaunchApiError;

    expect(error).toBeInstanceOf(LaunchApiError);
    expect(error.status).toBe(404);
    expect(error.code).toBe('launch.ENVIRONMENT.NOT_FOUND');
    expect(error.message).toBe('The project or environment was not found.');
    expect(error.exitCode).toBe(EXIT_RUNTIME);
  });

  it.each([
    ['a secret key code', { errors: [{ code: `${PREFIX}.KEY.NOT_FOUND`, message: 'Key not found.' }] }],
    ['an empty body', {}],
    ['no code', { errors: [{ message: 'Not found.' }] }],
    ['an unrelated code', { errors: [{ code: 'launch.SOMETHING.NOT_FOUND', message: 'Not found.' }] }],
  ])('words any other 404 as secrets not being available for this environment for %s', (_label, body) => {
    const error = asReadFailure(failure(404, body)) as LaunchApiError;

    expect(error).toBeInstanceOf(LaunchApiError);
    expect(error.status).toBe(404);
    expect(error.message).toBe('Secrets are not available for this environment.');
    expect(error.message).not.toContain('project or environment');
    expect(error.exitCode).toBe(EXIT_RUNTIME);
  });

  it('returns a session-expired 403 unchanged, so the user is told to log in', () => {
    const error = refusalError(403, { error_message: 'The access token is invalid or expired' }, SECRETS_ERROR_MESSAGES);

    const failed = asReadFailure(error);

    expect(failed).toBe(error);
    expect((failed as LaunchApiError).message).toBe(SESSION_TIMED_OUT_MESSAGE);
  });

  it.each([
    [403, 'launch.UNKNOWN_403'],
    [404, 'launch.SOMETHING.NOT_FOUND'],
    [400, 'launch.ENVIRONMENT.UID.INVALID'],
  ])('keeps the raw entries and the envelope of the %i it rewords', (status, code) => {
    const sent = [{ code, message: 'text', detail: 'kept' }];
    const enveloped = asReadFailure(failure(status, { errors: sent })) as LaunchApiError;
    const bare = asReadFailure(failure(status, {})) as LaunchApiError;

    expect(enveloped.rawErrors).toEqual(sent);
    expect(enveloped.enveloped).toBe(true);
    expect(bare.rawErrors).toEqual([]);
    expect(bare.enveloped).toBe(false);
  });

  it.each([
    ['an empty body', {}],
    ['a validation entry', { errors: [{ code: 'launch.ENVIRONMENT.UID.INVALID', message: 'uid echo 123' }] }],
  ])('words a 400 as a rejected read without repeating the API text for %s', (_label, body) => {
    const error = asReadFailure(failure(400, body)) as LaunchApiError;

    expect(error).toBeInstanceOf(LaunchApiError);
    expect(error.status).toBe(400);
    expect(error.message).toBe('The secrets of this environment could not be listed. Try again.');
    expect(error.exitCode).toBe(EXIT_RUNTIME);
  });

  it.each([401, 429, 500, 502])('leaves a %i as the API error it already is', (status) => {
    const error = failure(status, { errors: [{ code: 'launch.SOMETHING', message: 'text' }] });

    expect(asReadFailure(error)).toBe(error);
  });
});

describe('asWriteFailure', () => {
  it.each([
    [
      'a 409 concurrent update',
      409,
      'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE',
      "Another change to this environment's variables and secrets landed at the same moment, so nothing was changed. Run the command again.",
    ],
    ['a 404 secret not found', 404, `${PREFIX}.KEY.NOT_FOUND`, 'No secret with that key exists in this environment.'],
    ['a 404 environment not found', 404, 'launch.ENVIRONMENT.NOT_FOUND', 'The project or environment was not found.'],
    [
      'a 404 key that is no longer a variable',
      404,
      'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND',
      'A key to move to secrets is no longer a variable in this environment.',
    ],
  ])('keeps the catalog wording and the code for %s', (_label, status, code, message) => {
    const error = asWriteFailure(failure(status, { errors: [{ code, message: 'text from the API' }] }));

    expect(error).toBeInstanceOf(LaunchApiError);
    expect((error as LaunchApiError).status).toBe(status);
    expect((error as LaunchApiError).code).toBe(code);
    expect((error as LaunchApiError).message).toBe(message);
    expect((error as LaunchApiError).exitCode).toBe(EXIT_RUNTIME);
  });

  it.each([
    ['an unrelated code', { errors: [{ code: 'launch.RBAC.FORBIDDEN', message: 'raw forbidden text' }] }],
    ['an empty body', {}],
  ])('words a 403 as needing permission to change the secrets, not to view them, for %s', (_label, body) => {
    const error = asWriteFailure(failure(403, body)) as LaunchApiError;

    expect(error.status).toBe(403);
    expect(error.message).toBe('Permission is needed to change the secrets of this environment.');
    expect(error.message).not.toContain('view');
  });

  it.each([
    ['an unrelated code', { errors: [{ code: 'launch.SOMETHING', message: 'Not found.' }] }],
    ['an empty body', {}],
  ])('words a 404 with no catalog code as a missing project, environment or secret for %s', (_label, body) => {
    const error = asWriteFailure(failure(404, body)) as LaunchApiError;

    expect(error.status).toBe(404);
    expect(error.message).toBe('The project, the environment or the secret was not found.');
  });

  it('returns a session-expired 403 unchanged, so the user is told to log in', () => {
    const error = refusalError(403, { error_message: 'The access token is invalid or expired' }, SECRETS_ERROR_MESSAGES);

    const failed = asWriteFailure(error);

    expect(failed).toBe(error);
    expect((failed as LaunchApiError).message).toBe(SESSION_TIMED_OUT_MESSAGE);
  });

  it('treats a 404 whose code is an inherited object key as having no catalog code', () => {
    const error = asWriteFailure(failure(404, { errors: [{ code: 'toString', message: 'Not found.' }] }));

    expect((error as LaunchApiError).message).toBe('The project, the environment or the secret was not found.');
  });

  it('shows the API wording of a 400 validation entry that is not in the catalog', () => {
    const error = asWriteFailure(
      failure(400, { errors: [{ code: 'launch.ENVIRONMENT.KEY.INVALID', message: 'key must be a valid name' }] }),
    ) as LaunchApiError;

    expect(error.status).toBe(400);
    expect(error.code).toBe('launch.ENVIRONMENT.KEY.INVALID');
    expect(error.message).toBe('key must be a valid name');
  });

  it('passes a network error, another CLI error and a value that is not an error through untouched', () => {
    const network = new LaunchNetworkError('proxy down', new Error('x'), true);
    const cli = new SessionExpiredError();
    const plain = new Error('boom');

    expect(asWriteFailure(network)).toBe(network);
    expect(asWriteFailure(cli)).toBe(cli);
    expect(asWriteFailure(plain)).toBe(plain);
    expect(asWriteFailure('text')).toBe('text');
  });
});

describe('SecretInputTimeoutError', () => {
  it('uses the singular for one second', () => {
    expect(new SecretInputTimeoutError(1).message).toContain('within 1 second, so');
  });

  it('says how long it waited and that nothing changed, exiting 1', () => {
    const error = new SecretInputTimeoutError(30);

    expect(error.name).toBe('SecretInputTimeoutError');
    expect(error.exitCode).toBe(EXIT_RUNTIME);
    expect(error.message).toBe(
      'No value arrived on standard input within 30 seconds, so nothing was changed. ' +
        'Pipe the value in, for example: printf \'%s\' "$TOKEN" | csdx launch:variables:set --secret <KEY>',
    );
  });

  it('gives a dotenv stream its own hint, not the single-value one', () => {
    const error = new SecretInputTimeoutError(30, 'dotenv');

    expect(error.exitCode).toBe(EXIT_RUNTIME);
    expect(error.message).toBe(
      'No dotenv text arrived on standard input within 30 seconds, so nothing was changed. ' +
        'Pipe KEY=value lines in, for example: printf \'STRIPE_KEY=%s\\n\' "$STRIPE_KEY" | ' +
        'csdx launch:variables:set --secret STRIPE_KEY --dotenv -',
    );
    expect(error.message).not.toContain('"$TOKEN"');
  });
});

describe('SecretInputTimeoutError from a create command', () => {
  it.each(['launch:env:create', 'launch:projects:create'])(
    'says to pipe the value into the same %s command with --secret <KEY>',
    (command) => {
      const error = new SecretInputTimeoutError(30, 'value', createPipeExample(command));

      expect(error.message).toBe(
        'No value arrived on standard input within 30 seconds, so nothing was changed. ' +
          `Pipe the value in, for example: printf '%s' "$TOKEN" | csdx ${command} <same flags> --secret <KEY>`,
      );
      expect(error.message).not.toContain('launch:secrets');
      expect(error.message).not.toContain('--yes');
    },
  );
});

describe('asMoveFailureAfterSave', () => {
  it('passes a failure that is not an API error through untouched', () => {
    const error = new Error('socket closed');

    expect(asMoveFailureAfterSave(error)).toBe(error);
  });

  it.each([
    [409, 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT'],
    [500, CONCURRENT_UPDATE],
    [429, CONCURRENT_UPDATE],
  ])('passes a %i answer with the code %s through untouched', (status, code) => {
    const error = failure(status, { errors: [{ code, message: 'text from the API' }] });

    expect(asMoveFailureAfterSave(error)).toBe(error);
  });

  it.each([
    ['its message', { errors: [{ code: 'launch.UNKNOWN', message: `Conflict: ${CONCURRENT_UPDATE}` }] }],
    ['a later entry message', { errors: [{ code: 'launch.UNKNOWN', message: 'bad request' }, { message: CONCURRENT_UPDATE }] }],
    ['a field-named entry message', { errors: [{ environment: { message: CONCURRENT_UPDATE } }] }],
  ])('words a 409 whose concurrent update code arrives only in %s as saved changes', (_label, body) => {
    const error = failure(409, body);

    const reworded = asMoveFailureAfterSave(error) as LaunchApiError;

    expect(reworded).not.toBe(error);
    expect(reworded).toBeInstanceOf(LaunchApiError);
    expect(reworded.message).toBe(
      "Another change to this environment's variables and secrets landed at the same moment. " +
        'What this run saved stays saved, but the move to secrets did not happen. ' +
        'Run the command again for the keys that were not moved.',
    );
    expect(reworded.status).toBe(409);
    expect(reworded.code).toBe(CONCURRENT_UPDATE);
    expect(reworded.rawErrors).toBe(error.rawErrors);
    expect(reworded.enveloped).toBe(error.enveloped);
  });

  it.each([
    ['an unrelated message', { errors: [{ code: 'launch.UNKNOWN', message: 'The environment is busy' }] }],
    ['no errors', { errors: [] }],
    ['a non-envelope body', 'conflict'],
  ])('passes a 409 with %s through as the same instance', (_label, body) => {
    const error = failure(409, body);

    expect(asMoveFailureAfterSave(error)).toBe(error);
  });

  it('passes a non-409 answer that names the concurrent update code only in its message through untouched', () => {
    const error = failure(500, { errors: [{ code: 'launch.UNKNOWN', message: CONCURRENT_UPDATE }] });

    expect(asMoveFailureAfterSave(error)).toBe(error);
  });

  it('words a 409 concurrent update as saved changes and a move that did not happen, keeping what the API sent', () => {
    const error = failure(409, { errors: [{ code: CONCURRENT_UPDATE, message: 'text from the API' }] });

    const reworded = asMoveFailureAfterSave(error) as LaunchApiError;

    expect(reworded).toBeInstanceOf(LaunchApiError);
    expect(reworded.message).toBe(
      "Another change to this environment's variables and secrets landed at the same moment. " +
        'What this run saved stays saved, but the move to secrets did not happen. ' +
        'Run the command again for the keys that were not moved.',
    );
    expect(reworded.status).toBe(409);
    expect(reworded.code).toBe(CONCURRENT_UPDATE);
    expect(reworded.exitCode).toBe(EXIT_RUNTIME);
    expect(reworded.rawErrors).toBe(error.rawErrors);
    expect(reworded.enveloped).toBe(error.enveloped);
  });
});
