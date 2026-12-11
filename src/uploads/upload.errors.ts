import { EXIT_RUNTIME } from '../core/constants';
import { LaunchError, UsageError } from '../core/errors';
import type { ErrorMessages } from '../transport/errors';

export class UploadFailedError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  constructor(message: string) {
    super(message);
    this.name = 'UploadFailedError';
  }
}

export class NoUploadDirectoryError extends UsageError {
  constructor(message: string) {
    super(message);
    this.name = 'NoUploadDirectoryError';
  }
}

export const UPLOAD_ERROR_MESSAGES: ErrorMessages = {
  'launch.PROJECT.FILE_UPLOAD_SIGNED_URL.GET_FAILED':
    'The project files could not be uploaded. Try again.',
  'launch.ENVIRONMENT.FILE_UPLOAD_SIGNED_URL.GET_FAILED':
    'The environment files could not be uploaded. Try again.',
  'launch.DEPLOYMENT.FILE_UPLOAD_SIGNED_URL.GET_FAILED':
    'The deployment files could not be uploaded. Try again.',
};
