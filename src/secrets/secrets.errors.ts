import { EXIT_RUNTIME } from '../core/constants';
import { LaunchError } from '../core/errors';

export function createPipeExample(command: string): string {
  return `${command} <same flags> --secret <KEY>`;
}

export class SecretInputTimeoutError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  constructor(seconds: number, pipeExample?: string) {
    super(
      `No value arrived on standard input within ${seconds} ${seconds === 1 ? 'second' : 'seconds'}, ` +
        'so nothing was changed. ' +
        (pipeExample === undefined
          ? 'Pipe the value in on standard input.'
          : `Pipe the value in, for example: printf '%s' "$TOKEN" | csdx ${pipeExample}`),
    );
    this.name = 'SecretInputTimeoutError';
  }
}
