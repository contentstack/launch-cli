import { EXIT_CANCELLED, EXIT_RUNTIME, EXIT_USAGE, PROJECT_CONFIG_FILE } from './constants';

export type ExitCode = typeof EXIT_RUNTIME | typeof EXIT_USAGE | typeof EXIT_CANCELLED;

export abstract class LaunchError extends Error {
  abstract readonly exitCode: ExitCode;

  /**
   * An error that has already put its own wording on screen - because it needs more shape than a
   * single line, as a V1 message with a URL under it does. `LaunchCommand` exits on its code
   * rather than printing it a second time.
   */
  readonly reported: boolean = false;
}

export class UsageError extends LaunchError {
  readonly exitCode = EXIT_USAGE;

  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

export class FlagValueError extends UsageError {
  constructor(readonly detail: string) {
    super(detail);
    this.name = 'FlagValueError';
  }
}

export class CancelledError extends LaunchError {
  readonly exitCode = EXIT_CANCELLED;

  constructor() {
    super('Cancelled. Nothing was changed.');
    this.name = 'CancelledError';
  }
}

export class UnauthenticatedError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  constructor() {
    super('You are not logged in. Run csdx auth:login to continue.');
    this.name = 'UnauthenticatedError';
  }
}

export class SessionExpiredError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  constructor() {
    super('The session has timed out. Run csdx auth:login to continue.');
    this.name = 'SessionExpiredError';
  }
}

export interface InputRemedies {
  config: boolean;
}

function advice(flag: string, remedies: InputRemedies): string {
  return remedies.config ? `Pass --${flag} or set it in ${PROJECT_CONFIG_FILE}.` : `Pass --${flag}.`;
}

export class MissingInputError extends UsageError {
  readonly flag: string;

  constructor(flag: string, remedies: InputRemedies) {
    super(`Missing required value for --${flag}. ${advice(flag, remedies)}`);
    this.name = 'MissingInputError';
    this.flag = flag;
  }
}

export class InputDependencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InputDependencyError';
  }
}
