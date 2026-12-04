import { UsageError } from '../core/errors';
import type { Rule } from '../core/rules';
import { isAbsent } from '../core/values';
import { VALID_KEY } from './variable.dotenv';
import { MULTIPLE_DOTENV_PATHS } from './variable.files';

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
