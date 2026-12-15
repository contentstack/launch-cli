import { UsageError } from '../core/errors';
import type { Rule } from '../core/rules';
import { isAbsent } from '../core/values';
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
