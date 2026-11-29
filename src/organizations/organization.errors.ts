import { EXIT_RUNTIME } from '../core/constants';
import { LaunchError } from '../core/errors';
import { asSentence } from '../core/values';

const ORGANIZATIONS_NOT_LISTED =
  'The organizations could not be listed. Pass --org with an organization UID, or run csdx auth:login and try again.';

/** `reason` is Contentstack's own sentence for the refusal; a status line or a socket error is never one. */
export function organizationsNotListed(reason?: string): string {
  return reason === undefined
    ? ORGANIZATIONS_NOT_LISTED
    : `The organizations could not be listed: ${asSentence(reason)} Pass --org with an organization UID.`;
}

export const TOO_MANY_ORGANIZATIONS =
  'This account has too many organizations to list. Pass --org with an organization UID.';

export class OrganizationLookupError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  constructor(message: string = organizationsNotListed()) {
    super(message);
    this.name = 'OrganizationLookupError';
  }
}
