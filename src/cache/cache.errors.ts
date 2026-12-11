import { LaunchApiError } from '../transport/errors';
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

  return new LaunchApiError(error.status, [{ code: PURGE_FAILED_CODE }], CACHE_ERROR_MESSAGES);
}
