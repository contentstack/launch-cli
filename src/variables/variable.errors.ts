import { EXIT_RUNTIME } from '../core/constants';
import { LaunchError, UsageError } from '../core/errors';
import { REDACTED, withEveryString } from '../core/redact';
import { SESSION_TIMED_OUT_MESSAGE, LaunchApiError, LaunchNetworkError } from '../transport/errors';
import type { ApiErrorEntry } from '../transport/errors';
import type { ErrorMessages } from '../transport/errors';

export function notSetError(keys: string[]): UsageError {
  return new UsageError(`${keys.join(', ')} ${keys.length === 1 ? 'is' : 'are'} not set in this environment.`);
}

export function someNotSetError(keys: string[]): UsageError {
  return keys.length === 1
    ? notSetError(keys)
    : new UsageError(`At least one of ${keys.join(', ')} is not set in this environment.`);
}

export function moveNeedsConfirmationMessage(keys: string[]): string {
  const one = keys.length === 1;

  return (
    `${keys.join(', ')} ${one ? 'is a variable' : 'are variables'}. ` +
    `Moving ${one ? 'it' : 'them'} to secrets needs confirmation. ` +
    'Pass --yes to confirm without an interactive terminal.'
  );
}

export function multiLineMoveError(keys: string[]): UsageError {
  return keys.length === 1
    ? new UsageError(`${keys[0]} can't become a secret because its value spans several lines.`)
    : new UsageError(`${keys.join(', ')} can't become secrets because their values span several lines.`);
}

export function emptyMoveError(keys: string[]): UsageError {
  return keys.length === 1
    ? new UsageError(`${keys[0]} can't become a secret because its stored value is empty.`)
    : new UsageError(`${keys.join(', ')} can't become secrets because their stored values are empty.`);
}

export class SecretKeyConflictError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  constructor(
    readonly keys: string[] = [],
    readonly cause?: LaunchApiError,
  ) {
    super(
      keys.length === 0
        ? 'A key you passed is a secret. Use --secret <KEY> to replace its value.'
        : keys.map((key) => `${key} is a secret. Use --secret ${key} to replace its value.`).join('\n'),
    );
    this.name = 'SecretKeyConflictError';
  }
}

function withoutValues(text: string, values: string[]): string {
  return values
    .flatMap((value) => [value, value.trim()])
    .filter((form) => form !== '')
    .sort((longer, shorter) => shorter.length - longer.length)
    .reduce((redacted, form) => redacted.split(form).join(REDACTED), text);
}

function redactedEntry(entry: ApiErrorEntry, values: string[]): ApiErrorEntry {
  return entry.message === undefined ? entry : { ...entry, message: withoutValues(entry.message, values) };
}

export function withoutSecretValues(error: unknown, values: string[], messages: ErrorMessages): unknown {
  if (error instanceof LaunchApiError) {
    if (error.message === SESSION_TIMED_OUT_MESSAGE) {
      return error;
    }

    return new LaunchApiError(
      error.status,
      error.errors.map((entry) => redactedEntry(entry, values)),
      messages,
      error.rawErrors.map((raw) => withEveryString(raw, (text) => withoutValues(text, values))),
      error.enveloped,
    );
  }

  if (error instanceof LaunchNetworkError) {
    return new LaunchNetworkError(withoutValues(error.message, values), undefined, error.retryable);
  }

  if (error instanceof LaunchError || !(error instanceof Error)) {
    return error;
  }

  return new Error(withoutValues(error.message, values));
}

export class SecretsNotRemovedError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  constructor(keys: string[], total: number) {
    super(`${keys.length} of ${total} ${total === 1 ? 'secret was' : 'secrets were'} not removed: ${keys.join(', ')}.`);
    this.name = 'SecretsNotRemovedError';
  }
}

export class RemovalFailedError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;
  readonly cause: unknown;

  constructor(variables: string[], secrets: string[], cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);

    super(
      'Some keys were not removed. ' +
        `Variables left in place: ${variables.join(', ')} (${reason}). ` +
        `Secrets left in place: ${secrets.join(', ')}.`,
    );
    this.name = 'RemovalFailedError';
    this.cause = cause;
  }
}

export interface RemovalStop {
  removed: string[];
  failed: string[];
  notAttempted: string[];
  cause: unknown;
  at?: 'variables';
}

function named(keys: string[]): string {
  return keys.length === 0 ? 'none' : keys.join(', ');
}

export class SecretsRemovalStoppedError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;
  readonly cause: unknown;

  constructor({ removed, failed, notAttempted, cause, at }: RemovalStop) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    const where = at === 'variables' ? 'the variables' : `secret ${failed[failed.length - 1]}`;

    super(
      `Stopped at ${where}: ${reason}\n` +
        `Removed: ${named(removed)}.\nFailed: ${named(failed)}.\nNot attempted: ${named(notAttempted)}.`,
    );
    this.name = 'SecretsRemovalStoppedError';
    this.cause = cause;
  }
}

export function sharedStdinError(varKey: string, secretKey: string): UsageError {
  return new UsageError(
    `--var ${varKey} and --secret ${secretKey} both read standard input, and only one value can be piped in. ` +
      `Give ${varKey} a value as --var ${varKey}=<value> or in a --dotenv file, or run on a terminal.`,
  );
}
