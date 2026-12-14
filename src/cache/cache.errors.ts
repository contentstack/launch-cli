import { LaunchApiError, isGeneric } from '../transport/errors';
import type { ErrorMessages } from '../transport/errors';

export const PURGE_QUOTA_CODE = 'launch.ORGANIZATION.REVALIDATE_RATE_LIMIT_EXCEEDED';

const PURGE_FORBIDDEN_CODE = 'launch.CACHE.PURGE_FORBIDDEN';

const PURGE_FAILED_CODE = 'launch.CACHE.PURGE_FAILED';

const CLI_BUG_MESSAGE =
  'The cache purge request could not be sent correctly. Update the CLI, or contact support if this continues.';

export const CACHE_ERROR_MESSAGES: ErrorMessages = {
  [PURGE_QUOTA_CODE]:
    "Today's cache purge limit for this organization is reached. It resets at 00:00 UTC.",
  [PURGE_FAILED_CODE]: 'The cache purge could not be started. Try again.',
  [PURGE_FORBIDDEN_CODE]: 'Purging the CDN cache needs permission to update the environment.',
  'launch.ENVIRONMENT.NOT_FOUND': 'No environment with that UID was found in this project.',
  'launch.ENVIRONMENT.REVALIDATE_CDN_CACHE.INVALID_INPUT.ONLY_ONE_OF_CACHEPATH_CACHETAGS_HOSTNAMES_ALLOWED':
    CLI_BUG_MESSAGE,
};

const CLOSING_MARKS = /[.!?]+$/;

const HTTP_BAD_REQUEST = 400;

const HTTP_SERVER_ERROR = 500;

const HTTP_TOO_MANY_REQUESTS = 429;

function namesReasons(status: number): boolean {
  return status >= HTTP_BAD_REQUEST && status < HTTP_SERVER_ERROR && status !== HTTP_TOO_MANY_REQUESTS;
}

function reasonOf(error: LaunchApiError): string | undefined {
  if (!namesReasons(error.status)) {
    return undefined;
  }

  const details = error.errors
    .flatMap(({ message }) =>
      typeof message === 'string' && !isGeneric(message) ? [message.trim().replace(CLOSING_MARKS, '').trim()] : [],
    )
    .filter((detail) => detail !== '');

  return details.length === 0 ? undefined : `${details[0]}.`;
}

export function asPurgeFailure(error: unknown): unknown {
  if (!(error instanceof LaunchApiError)) {
    return error;
  }

  if (error.status === 403) {
    return new LaunchApiError(403, [{ code: PURGE_FORBIDDEN_CODE }], CACHE_ERROR_MESSAGES);
  }

  if (error.status === 401 || Object.prototype.hasOwnProperty.call(CACHE_ERROR_MESSAGES, error.code)) {
    return error;
  }

  const reason = reasonOf(error);

  if (reason === undefined) {
    return new LaunchApiError(error.status, [{ code: PURGE_FAILED_CODE }], CACHE_ERROR_MESSAGES);
  }

  return new LaunchApiError(error.status, [{ code: PURGE_FAILED_CODE }], {
    ...CACHE_ERROR_MESSAGES,
    [PURGE_FAILED_CODE]: `The cache purge could not be started: ${reason}`,
  });
}
