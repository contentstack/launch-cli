import type { ErrorMessages } from '../transport/errors';
import { DEPLOYMENT_ERROR_MESSAGES } from '../deployments/deployment.errors';
import { MAX_SEARCH_LENGTH } from './logs.inputs';

const QUERY_REJECTED = 'The server logs could not be read. Update the CLI and try again.';

export const LOGS_ERROR_MESSAGES: ErrorMessages = {
  ...DEPLOYMENT_ERROR_MESSAGES,
  'launch.SERVERLOGS.NOT_INTEGER': 'The time window of the server logs could not be read. Check --since and --until.',
  'launch.LOGS.QUERY_TIMEOUT':
    'The server logs query took too long. Narrow the window with --since and --until and try again.',
  'launch.LOGS.REQUEST_TIMEOUT':
    'The server logs took too long to load. Try again, or narrow the window with --since and --until.',
  'launch.DEPLOYMENT.PROJECT_MISMATCH': 'That deployment does not belong to this project.',
  'launch.DEPLOYMENT.ENVIRONMENT_MISMATCH': 'That deployment does not belong to this environment.',
  'launch.PROJECT.NOT_FOUND': 'No project found with that UID.',
  'launch.SERVERLOGS.SEARCH_TOO_LONG': `--search is too long. Provide ${MAX_SEARCH_LENGTH} characters or fewer.`,
  'launch.SERVERLOGS.INVALID_CURSOR':
    '--cursor is not valid. Run the command again without --cursor.',
  'launch.SERVERLOGS.INVALID_SOURCE': QUERY_REJECTED,
  'launch.SERVERLOGS.INVALID_SORT_DIRECTION': QUERY_REJECTED,
};
