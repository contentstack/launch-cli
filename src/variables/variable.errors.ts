import { EXIT_RUNTIME } from '../core/constants';
import { LaunchError, UsageError } from '../core/errors';
import { REDACTED } from '../core/redact';
import { LaunchApiError, LaunchNetworkError } from '../transport/errors';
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

export function notVariablesError(keys: string[]): UsageError {
  return new UsageError(keys.map((key) => `${key} is a variable.`).join('\n'));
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
    return new LaunchApiError(
      error.status,
      error.errors.map((entry) => redactedEntry(entry, values)),
      messages,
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
