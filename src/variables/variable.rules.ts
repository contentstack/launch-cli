import { UsageError } from '../core/errors';
import type { Rule } from '../core/rules';
import { isAbsent } from '../core/values';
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
