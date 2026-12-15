import { EXIT_RUNTIME } from '../core/constants';
import { LaunchError } from '../core/errors';
import { asSentence } from '../core/values';

export class StackLookupError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  /** `reason` is Contentstack's own sentence for the refusal; a status line or a socket error is never one. */
  constructor(subject: string, reason?: string) {
    super(
      reason === undefined
        ? `${subject} could not be listed. ` +
            'Pass --alias with a saved delivery token, or run csdx auth:login and try again.'
        : `${subject} could not be listed: ${asSentence(reason)}`,
    );
    this.name = 'StackLookupError';
  }
}
