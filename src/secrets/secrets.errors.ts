import { LaunchError } from '../core/errors';
import { REDACTED, withEveryString } from '../core/redact';
import { SESSION_TIMED_OUT_MESSAGE, LaunchApiError, LaunchNetworkError } from '../transport/errors';
import type { ApiErrorEntry, ErrorMessages } from '../transport/errors';

const ERROR_CODE_NAMESPACE = 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS';

const SCOPE_NOT_FOUND_MESSAGE = 'The project or environment was not found.';

const READ_FORBIDDEN_CODE = `${ERROR_CODE_NAMESPACE}.READ_FORBIDDEN`;
const READ_REJECTED_CODE = `${ERROR_CODE_NAMESPACE}.READ_REJECTED`;
const READ_NOT_AVAILABLE_CODE = `${ERROR_CODE_NAMESPACE}.READ_NOT_AVAILABLE`;
const SCOPE_NOT_FOUND_CODE = 'launch.ENVIRONMENT.NOT_FOUND';
const PROJECT_NOT_FOUND_CODE = 'launch.PROJECT.NOT_FOUND';

export const SECRETS_ERROR_MESSAGES: ErrorMessages = {
  [`${ERROR_CODE_NAMESPACE}.KEY.CONFLICT`]: 'A secret or a variable with that key already exists in this environment.',
  [`${ERROR_CODE_NAMESPACE}.KEY.NOT_FOUND`]: 'No secret with that key exists in this environment.',
  [`${ERROR_CODE_NAMESPACE}.VALUE.MULTILINE`]: 'A secret value must be a single line.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE':
    "Another change to this environment's variables and secrets landed at the same moment, so nothing was changed. " +
    'Run the command again.',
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

function withoutValue(text: string, value: string): string {
  return [value, value.trim()]
    .filter((form) => form !== '')
    .reduce((redacted, form) => redacted.split(form).join(REDACTED), text);
}

function redactedEntry(entry: ApiErrorEntry, value: string): ApiErrorEntry {
  return entry.message === undefined ? entry : { ...entry, message: withoutValue(entry.message, value) };
}

function reworded(error: LaunchApiError): LaunchApiError {
  if (error.status === 403) {
    return error.message === SESSION_TIMED_OUT_MESSAGE ? error : recoded(error, WRITE_FORBIDDEN_CODE, WRITE_MESSAGES);
  }

  if (error.status === 404 && !Object.prototype.hasOwnProperty.call(WRITE_MESSAGES, error.code)) {
    return recoded(error, WRITE_NOT_FOUND_CODE, WRITE_MESSAGES);
  }

  return error;
}

export function asWriteFailure(error: unknown, value: string): unknown {
  if (error instanceof LaunchApiError) {
    const { status, errors, rawErrors, enveloped, message } = reworded(error);

    if (message === SESSION_TIMED_OUT_MESSAGE) {
      return error;
    }

    return new LaunchApiError(
      status,
      errors.map((entry) => redactedEntry(entry, value)),
      WRITE_MESSAGES,
      rawErrors.map((raw) => withEveryString(raw, (text) => withoutValue(text, value))),
      enveloped,
    );
  }

  if (error instanceof LaunchNetworkError) {
    return new LaunchNetworkError(withoutValue(error.message, value), undefined, error.retryable);
  }

  if (error instanceof LaunchError || !(error instanceof Error)) {
    return error;
  }

  const redacted = withoutValue(error.message, value);

  return redacted === error.message ? error : new Error(redacted);
}

export function createPipeExample(command: string): string {
  return `${command} <same flags> --secret <KEY>`;
}
