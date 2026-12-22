import { EXIT_RUNTIME } from '../core/constants';
import { LaunchError, SessionExpiredError } from '../core/errors';
import { asSentence, isRecord } from '../core/values';
import { proxyFailureMessage, proxyUrl } from './proxy';

export interface ApiErrorEntry {
  field?: string;
  code?: string;
  message?: string;
}

export type ErrorMessages = Record<string, string>;

const WILDCARD = '*';

export function messageForCode(messages: ErrorMessages, code?: string): string | undefined {
  if (code === undefined) {
    return undefined;
  }

  if (Object.prototype.hasOwnProperty.call(messages, code)) {
    return messages[code];
  }

  const wildcard = Object.keys(messages).find(
    (pattern) => pattern.endsWith(WILDCARD) && code.startsWith(pattern.slice(0, -WILDCARD.length)),
  );

  return wildcard === undefined ? undefined : messages[wildcard];
}

const GENERIC_REJECTION = 'bad request';

const HTTP_FORBIDDEN = 403;

/** The code the Launch services send for a plain permission refusal; any other 403 code names its own cause. */
const FORBIDDEN_RESOURCE_CODE = 'launch.FORBIDDEN_RESOURCE';

export const PERMISSION_DENIED_MESSAGE = 'Permission denied. Ask an organization admin for access.';

export const SESSION_TIMED_OUT_MESSAGE = new SessionExpiredError().message;

export function isAccessRefusal(error: LaunchApiError): boolean {
  return error.message === PERMISSION_DENIED_MESSAGE || error.message === SESSION_TIMED_OUT_MESSAGE;
}

const FIELDS_NAMED = 3;

const CLOSING_MARKS = /[.!?]+$/;

const CODE_SHAPED = /^launch(\.[A-Z0-9_]+){2,}$/;

export const GIT_PROVIDER_CODE_PREFIX = 'launch.GIT_PROVIDER.';

export function wordingCodeOf(entry: ApiErrorEntry | undefined): string | undefined {
  if (entry === undefined) {
    return undefined;
  }

  const message = entry.message?.trim();

  return entry.code ?? (message !== undefined && CODE_SHAPED.test(message) ? message : undefined);
}

export function isGeneric(message: string | undefined): boolean {
  const trimmed = message?.trim();

  return (
    trimmed === undefined ||
    trimmed === '' ||
    trimmed.toLowerCase() === GENERIC_REJECTION ||
    CODE_SHAPED.test(trimmed)
  );
}

function detailOf(entry: ApiErrorEntry): string {
  const detail = isGeneric(entry.message) ? '' : (entry.message?.trim().replace(CLOSING_MARKS, '').trim() ?? '');

  return detail === '' ? `${entry.field} is not valid` : detail;
}

function rejectedFields(errors: ApiErrorEntry[]): string | undefined {
  const [primary] = errors;

  if (primary?.field === undefined || !isGeneric(primary.message)) {
    return undefined;
  }

  const details = errors
    .filter((entry) => entry.field !== undefined && wordingCodeOf(entry) !== undefined)
    .slice(0, FIELDS_NAMED)
    .map(detailOf);

  return details.length === 0 ? undefined : `The request was not accepted: ${asSentence(details.join('; '))}`;
}

export class LaunchApiError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  readonly status: number;
  readonly code: string;
  readonly errors: ApiErrorEntry[];
  readonly rawErrors: readonly unknown[];
  readonly enveloped: boolean;

  constructor(
    status: number,
    errors: ApiErrorEntry[],
    messages: ErrorMessages = {},
    rawErrors: readonly unknown[] = errors,
    enveloped = true,
  ) {
    const [primary] = errors;
    const wordingCode = wordingCodeOf(primary);
    const permissionRefusal =
      status === HTTP_FORBIDDEN && enveloped && (wordingCode === undefined || wordingCode === FORBIDDEN_RESOURCE_CODE);
    super(
      messageForCode(messages, wordingCode) ??
        (permissionRefusal ? PERMISSION_DENIED_MESSAGE : undefined) ??
        rejectedFields(errors) ??
        primary?.message ??
        'The request failed. Try again; if it keeps happening, contact support.',
    );
    this.name = 'LaunchApiError';
    this.status = status;
    this.code = primary?.code ?? 'launch.UNKNOWN';
    this.errors = errors;
    this.rawErrors = rawErrors;
    this.enveloped = enveloped;
  }
}

function fieldNamedEntry(value: object): ApiErrorEntry | undefined {
  const fields = Object.getOwnPropertyNames(value);

  if (fields.length !== 1 || 'code' in value || 'message' in value) {
    return undefined;
  }

  const [field] = fields;
  const nested: unknown = (value as Record<string, unknown>)[field];

  return isRecord(nested) ? { field, ...entryFrom(nested) } : undefined;
}

function entryFrom(value: unknown): ApiErrorEntry {
  const entry: ApiErrorEntry = {};

  if (!isRecord(value)) {
    return entry;
  }

  const named = fieldNamedEntry(value);

  if (named !== undefined) {
    return named;
  }

  if ('code' in value && typeof value.code === 'string') {
    entry.code = value.code;
  }

  if ('message' in value && typeof value.message === 'string') {
    entry.message = value.message;
  }

  return entry;
}

export function parseErrorEnvelope(status: number, body: unknown, messages: ErrorMessages = {}): LaunchApiError {
  const errors = typeof body === 'object' && body !== null && 'errors' in body ? body.errors : undefined;

  const sent: unknown[] = Array.isArray(errors) ? errors : [];

  return new LaunchApiError(status, sent.map(entryFrom), messages, sent, Array.isArray(errors));
}

const EXPIRED_TOKEN_MESSAGE = 'access token is invalid or expired';

export function isExpiredTokenBody(body: unknown): boolean {
  const { error_message: errorMessage } = (body ?? {}) as { error_message?: unknown };

  return typeof errorMessage === 'string' && errorMessage.includes(EXPIRED_TOKEN_MESSAGE);
}

export function refusalError(status: number, body: unknown, messages: ErrorMessages = {}): LaunchApiError {
  const error = parseErrorEnvelope(status, body, messages);

  if (status === HTTP_FORBIDDEN && isExpiredTokenBody(body)) {
    error.message = SESSION_TIMED_OUT_MESSAGE;
  }

  return error;
}

export const PROXY_ERROR_CODES: readonly string[] = ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ERR_BAD_RESPONSE'];

export const NETWORK_ERROR_CODES: readonly string[] = [
  'ECONNRESET',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
];

export const NETWORK_ERROR_MESSAGES: readonly string[] = [
  'timeout',
  'Network Error',
  'socket hang up',
  'getaddrinfo',
];

export class LaunchNetworkError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  readonly cause: unknown;

  readonly retryable: boolean;

  constructor(message: string, cause: unknown, retryable = false) {
    super(message);
    this.name = 'LaunchNetworkError';
    this.cause = cause;
    this.retryable = retryable;
  }
}

function looksLikeProxyFailure(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };

  if (typeof code === 'string' && PROXY_ERROR_CODES.includes(code)) {
    return true;
  }

  return typeof message === 'string' && message.includes('ERR_BAD_RESPONSE');
}

function errorCode(error: unknown): string | undefined {
  const { code } = (error ?? {}) as { code?: unknown };
  return typeof code === 'string' && code !== '' ? code : undefined;
}

function looksLikeNetworkFailure(error: unknown): boolean {
  const code = errorCode(error);

  if (code !== undefined && NETWORK_ERROR_CODES.includes(code)) {
    return true;
  }

  const { message } = (error ?? {}) as { message?: unknown };

  return typeof message === 'string' && NETWORK_ERROR_MESSAGES.some((fragment) => message.includes(fragment));
}

const UNREACHABLE_MESSAGE = 'Could not reach Launch. Check your network connection and try again.';

export function diagnoseTransportError(error: unknown): unknown {
  if (error instanceof LaunchError) {
    return error;
  }

  if (looksLikeProxyFailure(error)) {
    const url = proxyUrl();

    if (url !== undefined) {
      return new LaunchNetworkError(proxyFailureMessage(url), error);
    }
  }

  if (looksLikeNetworkFailure(error)) {
    return new LaunchNetworkError(UNREACHABLE_MESSAGE, error, true);
  }

  return error;
}

export function isForbiddenOrMissing(error: unknown): error is LaunchApiError {
  return (
    error instanceof LaunchApiError &&
    (error.status === 403 || error.status === 404) &&
    error.message !== SESSION_TIMED_OUT_MESSAGE
  );
}
