import { SESSION_TIMED_OUT_MESSAGE, LaunchApiError } from '../transport/errors';
import type { ErrorMessages } from '../transport/errors';
import { isRecord } from '../core/values';

const CONCURRENT_UPDATE_CODE = 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE';

const ERROR_CODE_NAMESPACE = 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS';

const SCOPE_NOT_FOUND_MESSAGE = 'The project or environment was not found.';

const READ_FORBIDDEN_CODE = `${ERROR_CODE_NAMESPACE}.READ_FORBIDDEN`;
const READ_REJECTED_CODE = `${ERROR_CODE_NAMESPACE}.READ_REJECTED`;
const READ_NOT_AVAILABLE_CODE = `${ERROR_CODE_NAMESPACE}.READ_NOT_AVAILABLE`;
const SCOPE_NOT_FOUND_CODE = 'launch.ENVIRONMENT.NOT_FOUND';
const PROJECT_NOT_FOUND_CODE = 'launch.PROJECT.NOT_FOUND';
const VARIABLE_KEY_NOT_FOUND_CODE = 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND';

export const SECRETS_ERROR_MESSAGES: ErrorMessages = {
  [`${ERROR_CODE_NAMESPACE}.KEY.NOT_FOUND`]: 'No secret with that key exists in this environment.',
  [CONCURRENT_UPDATE_CODE]:
    "Another change to this environment's variables and secrets landed at the same moment, so nothing was changed. " +
    'Run the command again.',
  [VARIABLE_KEY_NOT_FOUND_CODE]: 'A key to move to secrets is no longer a variable in this environment.',
  [SCOPE_NOT_FOUND_CODE]: SCOPE_NOT_FOUND_MESSAGE,
  [PROJECT_NOT_FOUND_CODE]: SCOPE_NOT_FOUND_MESSAGE,
  [READ_NOT_AVAILABLE_CODE]: 'Secrets are not available for this environment.',
  [READ_FORBIDDEN_CODE]: 'Permission is needed to view the secrets of this environment.',
  [READ_REJECTED_CODE]: 'The secrets of this environment could not be listed. Try again.',
};

function recoded(error: LaunchApiError, code: string, messages: ErrorMessages): LaunchApiError {
  return new LaunchApiError(error.status, [{ code }], messages, error.rawErrors, error.enveloped);
}

export function asReadFailure(error: unknown): unknown {
  if (!(error instanceof LaunchApiError)) {
    return error;
  }

  if (error.status === 403) {
    return error.message === SESSION_TIMED_OUT_MESSAGE
      ? error
      : recoded(error, READ_FORBIDDEN_CODE, SECRETS_ERROR_MESSAGES);
  }

  if (error.status === 404) {
    const scopeMissing = error.code === SCOPE_NOT_FOUND_CODE || error.code === PROJECT_NOT_FOUND_CODE;

    return recoded(error, scopeMissing ? SCOPE_NOT_FOUND_CODE : READ_NOT_AVAILABLE_CODE, SECRETS_ERROR_MESSAGES);
  }

  if (error.status === 400) {
    return recoded(error, READ_REJECTED_CODE, SECRETS_ERROR_MESSAGES);
  }

  return error;
}

const WRITE_FORBIDDEN_CODE = `${ERROR_CODE_NAMESPACE}.WRITE_FORBIDDEN`;
const WRITE_NOT_FOUND_CODE = `${ERROR_CODE_NAMESPACE}.WRITE_NOT_FOUND`;

const WRITE_MESSAGES: ErrorMessages = {
  ...SECRETS_ERROR_MESSAGES,
  [WRITE_FORBIDDEN_CODE]: 'Permission is needed to change the secrets of this environment.',
  [WRITE_NOT_FOUND_CODE]: 'The project, the environment or the secret was not found.',
};

function reworded(error: LaunchApiError): LaunchApiError {
  if (error.status === 403) {
    return error.message === SESSION_TIMED_OUT_MESSAGE ? error : recoded(error, WRITE_FORBIDDEN_CODE, WRITE_MESSAGES);
  }

  if (error.status === 404 && !Object.prototype.hasOwnProperty.call(WRITE_MESSAGES, error.code)) {
    return recoded(error, WRITE_NOT_FOUND_CODE, WRITE_MESSAGES);
  }

  return error;
}

export function asWriteFailure(error: unknown): unknown {
  return error instanceof LaunchApiError ? reworded(error) : error;
}

const MOVE_AFTER_SAVE_MESSAGES: ErrorMessages = {
  [CONCURRENT_UPDATE_CODE]:
    "Another change to this environment's variables and secrets landed at the same moment. " +
    'What this run saved stays saved, but the move to secrets did not happen. ' +
    'Run the command again for the keys that were not moved.',
};

function mentionsConcurrentUpdate(text: unknown): boolean {
  return typeof text === 'string' && text.includes(CONCURRENT_UPDATE_CODE);
}

function namesConcurrentUpdate(error: LaunchApiError): boolean {
  return (
    error.code === CONCURRENT_UPDATE_CODE ||
    mentionsConcurrentUpdate(error.message) ||
    error.errors.some((entry) => entry.code === CONCURRENT_UPDATE_CODE || mentionsConcurrentUpdate(entry.message)) ||
    error.rawErrors.some((entry) => isRecord(entry) && mentionsConcurrentUpdate(entry.message))
  );
}

export function asMoveFailureAfterSave(error: unknown): unknown {
  if (!(error instanceof LaunchApiError) || error.status !== 409 || !namesConcurrentUpdate(error)) {
    return error;
  }

  return new LaunchApiError(
    error.status,
    [{ code: CONCURRENT_UPDATE_CODE }],
    MOVE_AFTER_SAVE_MESSAGES,
    error.rawErrors,
    error.enveloped,
  );
}

export function createPipeExample(command: string): string {
  return `${command} <same flags> --secret <KEY>`;
}
