import { UsageError } from '../core/errors';
import { isOclifError } from '../core/failure';
import { isAbsent } from '../core/values';

export const CLIENT_EXPOSED_PREFIXES = ['NEXT_PUBLIC_', 'NUXT_PUBLIC_', 'VITE_', 'GATSBY_', 'PUBLIC_'] as const;

export function clientExposedPrefix(key: string): string | undefined {
  return CLIENT_EXPOSED_PREFIXES.find((prefix) => key.startsWith(prefix));
}

export function clientExposedWarning(key: string): string | undefined {
  const prefix = clientExposedPrefix(key);

  return prefix === undefined
    ? undefined
    : `Warning: ${key} starts with ${prefix}, so its value is inlined into client JavaScript at build time ` +
        'and is readable by anyone who loads the site. Do not keep a credential under this name.';
}

export function invalidKeyError(key: string): UsageError {
  return new UsageError(
    `"${key}" cannot be used as a secret key: "." and ".." are path segments, not names. Nothing was changed.`,
  );
}

export function assertSecretKey(key: string): void {
  if (key === '.' || key === '..') {
    throw invalidKeyError(key);
  }
}

export function emptyValueError(key: string): UsageError {
  return new UsageError(`The value for ${key} is empty. A secret needs a non-empty value; nothing was changed.`);
}

export function multilineValueError(key: string): UsageError {
  return new UsageError(
    `The value for ${key} has a line break. A secret value must be a single line; nothing was changed.`,
  );
}

export function secretOverlapError(key: string, source: string): UsageError {
  return new UsageError(
    `${key} is given both in ${source} and in --secret. A key is either a variable or a secret; pass it once.`,
  );
}

// The `--secret` flag of `launch:variables:set` is delivered by CL-8991 and does not exist on this branch yet; this
// wording names it ahead of that story, and the sentence must not point at the secrets commands.
export const SECRETS_WITHOUT_TERMINAL_MESSAGE =
  'Without a terminal only one --secret can be passed, because only one value can be piped in. ' +
  'Create it first with a single --secret, then run csdx launch:variables:set --secret <KEY> for each remaining key.';

export function secretKeysOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((key): key is string => typeof key === 'string' && !isAbsent(key)) : [];
}

export interface SecretKeyWording {
  keyOnly: string;
  repeated(key: string): string;
}

export const FLAG_KEY_WORDING: SecretKeyWording = {
  keyOnly: '--secret takes a key only. The value is read from a masked prompt, or from standard input when piped.',
  repeated: (key) => `--secret ${key} was given more than once. Pass each key once.`,
};

export const PROMPT_KEY_WORDING: SecretKeyWording = {
  keyOnly: 'Enter keys only, not KEY=value.',
  repeated: (key) => `${key} was entered more than once. Enter each key once.`,
};

export function chosenVariableError(key: string): UsageError {
  return new UsageError(
    `${key} is already one of the variables you chose. A key is either a variable or a secret; enter it once.`,
  );
}

export function blankSecretError(): UsageError {
  return new UsageError('--secret cannot be blank. Pass a key name, for example --secret STRIPE_KEY.');
}

export function noSecretKeysEnteredError(): UsageError {
  return new UsageError(
    'No secret key was entered. Enter at least one key name, or leave Add secrets (write-only) unticked.',
  );
}

export function chosenDotenvKeyError(key: string): UsageError {
  return new UsageError(
    `${key} is in the dotenv file you chose, with an empty value. ` +
      'A key is either a variable or a secret; enter it once.',
  );
}

export function assertCreateSecretKeys(keys: string[], wording: SecretKeyWording = FLAG_KEY_WORDING): void {
  const seen = new Set<string>();

  for (const key of keys) {
    if (key.includes('=') || key.includes(':')) {
      throw new UsageError(wording.keyOnly);
    }

    assertSecretKey(key);

    if (seen.has(key)) {
      throw new UsageError(wording.repeated(key));
    }

    seen.add(key);
  }
}

export function asSafeArgvFailure(error: unknown, message: string): unknown {
  const isParseFailure = isOclifError(error) && Object.prototype.hasOwnProperty.call(error, 'parse');

  return isParseFailure ? new UsageError(message) : error;
}
