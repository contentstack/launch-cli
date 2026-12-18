import { UsageError } from '../core/errors';
import type { Rule } from '../core/rules';
import { isAbsent } from '../core/values';
import { VALID_KEY } from './variable.dotenv';
import {
  assertCreateSecretKeys,
  asSafeArgvFailure,
  blankSecretError,
  secretKeysOf,
  secretOverlapError,
} from '../secrets/secret.rules';
import { MULTIPLE_DOTENV_PATHS } from './variable.files';
import { keyOfAssignment } from './variable.parse';
import { STACK_VARIABLE_KEYS } from './variable.stack';

export function asSafeCreateFailure(error: unknown, command: string): unknown {
  return asSafeArgvFailure(error, `Run csdx ${command} --help to see its flags.`);
}

export const aliasRequiresFromStack: Rule = (resolved) => {
  if (!isAbsent(resolved.alias) && resolved['from-stack'] !== true) {
    throw new UsageError('--alias is only used with --from-stack.');
  }
};

/** Refused before any upload or prompt, so a second --dotenv never costs the user a wasted run. */
export const singleDotenv: Rule = (resolved) => {
  const paths = resolved.dotenv;

  if (Array.isArray(paths) && paths.length > 1) {
    throw new UsageError(MULTIPLE_DOTENV_PATHS);
  }
};

export const SECRET_KEY_ONLY_MESSAGE =
  '--secret takes a key only. Give the value at the prompt, on standard input or with --dotenv.';

export const SECRET_KEY_INVALID_MESSAGE =
  '--secret takes a key made of letters, digits, _, . and -, starting with a letter or _. ' +
  'Give the value at the prompt, on standard input or with --dotenv.';

export const SECRET_KEY_MISSING_MESSAGE = '--secret needs a key. Pass --secret <KEY>.';

export const secretTakesKeyOnly: Rule = (resolved) => {
  const keys = resolved.secret;

  if (!Array.isArray(keys)) {
    return;
  }

  if (keys.some((key) => typeof key !== 'string' || isAbsent(key))) {
    throw new UsageError(SECRET_KEY_MISSING_MESSAGE);
  }

  if (keys.some((key: string) => key.includes('=') || key.includes(':'))) {
    throw new UsageError(SECRET_KEY_ONLY_MESSAGE);
  }

  if (keys.some((key: string) => !VALID_KEY.test(key))) {
    throw new UsageError(SECRET_KEY_INVALID_MESSAGE);
  }
};

export const secretFlag: Rule = (resolved) => {
  if (Array.isArray(resolved.secret) && resolved.secret.some((key) => isAbsent(key))) {
    throw blankSecretError();
  }

  const keys = secretKeysOf(resolved.secret);

  assertCreateSecretKeys(keys);

  const varKeys = (Array.isArray(resolved.var) ? resolved.var : []).map((token: string) => keyOfAssignment(token));
  const clash = keys.find((key) => varKeys.includes(key));

  if (clash !== undefined) {
    throw secretOverlapError(clash, '--var');
  }

  const fromStack = resolved['from-stack'] === true;
  const stackClash = fromStack ? keys.find((key) => STACK_VARIABLE_KEYS.includes(key)) : undefined;

  if (stackClash !== undefined) {
    throw secretOverlapError(stackClash, '--from-stack');
  }
};
