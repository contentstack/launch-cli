import { GIT_PROVIDER_ERROR_MESSAGES } from '../git/git.errors';
import { LaunchError } from '../core/errors';
import { withoutValues } from '../core/redact';
import { LaunchApiError, LaunchNetworkError } from '../transport/errors';
import type { ErrorMessages } from '../transport/errors';
import type { EnvironmentVariableInput } from './types';

const CLI_BUG_MESSAGE = 'The update could not be sent correctly. Update the CLI, or contact support if this continues.';

export const ENVIRONMENT_ERROR_MESSAGES: ErrorMessages = {
  'launch.GIT_PROVIDER.NOT_FOUND': GIT_PROVIDER_ERROR_MESSAGES['launch.GIT_PROVIDER.NOT_FOUND'],
  'launch.GIT_PROVIDER.*': GIT_PROVIDER_ERROR_MESSAGES['launch.GIT_PROVIDER.*'],
  'launch.ENVIRONMENT.NOT_FOUND': 'No environment found with that name or UID.',
  'launch.ENVIRONMENT.DUPLICATE_NAME': 'An environment with that name already exists in this project.',
  'launch.ENVIRONMENT.LIMIT_REACHED': 'This project has reached its environment limit.',
  'launch.ENVIRONMENT.CREATE_FAILED': 'The environment could not be created. Try again.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.BYTE_SIZE_LIMIT_REACHED':
    'The environment variables are larger than Launch allows. Remove some variables or shorten their values.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.MAX_COUNT_REACHED':
    'This environment has reached its limit on the number of variables.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.DUPLICATE_KEYS': 'The same variable key appears more than once.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE':
    'The change was not saved because another update to this environment was in progress. Run the command again.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.PATCH_EMPTY': CLI_BUG_MESSAGE,
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONFLICTING_KEYS': CLI_BUG_MESSAGE,
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_EMPTY': 'A variable key cannot be empty.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_STRING': 'A variable key must be text.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.TOO_LONG': 'A variable key is too long.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.VALUE.NOT_EMPTY': 'A variable value cannot be empty.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.VALUE.NOT_STRING': 'A variable value must be text.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.VALUE.TOO_LONG': 'A variable value is too long.',
};

export const DUPLICATE_NAME_CODE = 'launch.ENVIRONMENT.DUPLICATE_NAME';

const ENV_WRITE_ONLY_CODE_PREFIX = 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS';

const SECRET_KEY_CONFLICT_MESSAGE = 'A secret or a variable with that key already exists in this environment.';
const SECRET_MULTILINE_MESSAGE = 'A secret value must be a single line.';

export const CREATE_WITH_SECRETS_MESSAGES: ErrorMessages = {
  [`${ENV_WRITE_ONLY_CODE_PREFIX}.KEY.CONFLICT`]: SECRET_KEY_CONFLICT_MESSAGE,
  [`${ENV_WRITE_ONLY_CODE_PREFIX}.VALUE.MULTILINE`]: SECRET_MULTILINE_MESSAGE,
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.MAX_COUNT_REACHED':
    'This environment has reached its limit of 128 variables and secrets together.',
  'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.BYTE_SIZE_LIMIT_REACHED':
    'The variables and secrets together are larger than the 14 KB Launch allows. ' +
    'Remove some of them or shorten their values.',
};

export const ENVIRONMENT_CREATE_WITH_SECRETS_MESSAGES: ErrorMessages = {
  ...ENVIRONMENT_ERROR_MESSAGES,
  ...CREATE_WITH_SECRETS_MESSAGES,
};

const MAX_CAUSE_DEPTH = 8;

function hidden(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, writable: true, configurable: true, enumerable: false });
}

function redactedStack(error: Error, values: string[]): string {
  return withoutValues(typeof error.stack === 'string' ? error.stack : `${error.name}: ${error.message}`, values);
}

function redactedCause(error: Error, values: string[], depth: number): unknown {
  const { cause } = error as { cause?: unknown };

  if (typeof cause === 'string') {
    return withoutValues(cause, values);
  }

  return cause instanceof Error && depth < MAX_CAUSE_DEPTH ? redactedCopy(cause, values, depth) : undefined;
}

function nativeErrorLike(error: Error): Error {
  return Object.setPrototypeOf(new Error(), Object.getPrototypeOf(error));
}

function redactedCopy(error: Error, values: string[], depth = 1): Error {
  const copy = nativeErrorLike(error);
  const cause = redactedCause(error, values, depth + 1);

  hidden(copy, 'message', withoutValues(String(error.message), values));
  hidden(copy, 'stack', redactedStack(error, values));

  if (Object.prototype.hasOwnProperty.call(error, 'name')) {
    hidden(copy, 'name', withoutValues(String(error.name), values));
  }

  if (cause !== undefined) {
    hidden(copy, 'cause', cause);
  }

  return copy;
}

export function asRedactedFailure(
  error: unknown,
  secrets: EnvironmentVariableInput[],
  messages: ErrorMessages,
): unknown {
  const values = secrets.map(({ value }) => value);

  if (error instanceof LaunchApiError) {
    const entries = error.errors.map((entry) =>
      entry.message === undefined ? entry : { ...entry, message: withoutValues(entry.message, values) },
    );

    const rebuilt = new LaunchApiError(error.status, entries, messages);
    hidden(rebuilt, 'stack', redactedStack(error, values));

    return rebuilt;
  }

  if (error instanceof LaunchNetworkError) {
    const network = new LaunchNetworkError(
      withoutValues(error.message, values),
      redactedCause(error, values, 1),
      error.retryable,
    );
    hidden(network, 'stack', redactedStack(error, values));

    return network;
  }

  if (error instanceof LaunchError) {
    return error;
  }

  return error instanceof Error ? redactedCopy(error, values) : error;
}
