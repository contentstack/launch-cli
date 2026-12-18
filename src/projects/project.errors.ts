import { EXIT_RUNTIME } from '../core/constants';
import type { ExitCode } from '../core/errors';
import { LaunchError } from '../core/errors';
import type { ErrorMessages } from '../transport/errors';
import { CREATE_WITH_SECRETS_MESSAGES } from '../environments/environment.errors';
import { GIT_PROVIDER_ERROR_MESSAGES } from '../git/git.errors';

/**
 * A taken name, reported the way V1 did: its lines are already printed when this is thrown, so the
 * command exits 1 without printing the message a second time.
 */
export class DuplicateProjectNameError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  readonly reported = true;

  constructor() {
    super('A project with this name already exists.');
    this.name = 'DuplicateProjectNameError';
  }
}

/**
 * Any other create failure, reported under V2's "New project creation failed." header (V1 printed it with
 * a "!") with its cause on the line below. Both lines are printed when this is thrown, so the command
 * exits on the cause's own code without printing the message again.
 */
export class ProjectCreateFailedError extends LaunchError {
  readonly exitCode: ExitCode;

  readonly reported = true;

  constructor(readonly failure: LaunchError) {
    super(failure.message);
    this.name = 'ProjectCreateFailedError';
    this.exitCode = failure.exitCode;
  }
}

export const PROJECT_ERROR_MESSAGES: ErrorMessages = {
  ...GIT_PROVIDER_ERROR_MESSAGES,
  'launch.PROJECT.DUPLICATE_NAME': 'A project with that name already exists in this organization.',
  'launch.PROJECT.LIMIT_REACHED': 'This organization has reached its project limit.',
  'launch.PROJECT.NOT_FOUND': 'No project found with that name or UID.',
  'launch.PROJECT.DELETE_FAILED': 'The project could not be deleted. Try again.',
  'launch.PROJECT.UPDATE_FAILED': 'The project could not be updated. Try again.',
  'launch.PROJECT.CREATE_FAILED': 'The project could not be created. Try again.',
  'launch.PROJECT.NAME.TOO_LONG': 'Project name must be 200 characters or fewer.',
  'launch.PROJECT.UPLOADED_FILE_NOT_FOUND_ERROR':
    'The uploaded project files could not be found. The upload may have expired. Run the command again.',
};

export const PROJECT_CREATE_WITH_SECRETS_MESSAGES: ErrorMessages = {
  ...PROJECT_ERROR_MESSAGES,
  ...CREATE_WITH_SECRETS_MESSAGES,
};
