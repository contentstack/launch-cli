import { Flags } from '@contentstack/cli-utilities';

import type { ResolutionSpec } from '../core/resolution';

export const variableFlags = {
  var: Flags.string({
    multiple: true,
    description:
      'Environment variable as KEY=VALUE, repeatable. A KEY with no value is asked at a hidden prompt, ' +
      'or read from standard input when piped',
  }),
  dotenv: Flags.string({
    multiple: true,
    description: 'Path to a dotenv file, absolute or relative to the current folder',
  }),
  key: Flags.string({ multiple: true, description: 'Environment variable key, repeatable' }),
  secret: Flags.string({
    multiple: true,
    multipleNonGreedy: true,
    delimiter: ',',
    description:
      'Secret key only, repeatable or comma separated: --secret A --secret B or --secret A,B. ' +
      'The value is read from a masked prompt, or from standard input when piped, never from the command line',
  }),
  'from-stack': Flags.boolean({
    description: 'Import the variables of a Contentstack stack. Asks for the stack and a delivery token on a terminal',
  }),
  alias: Flags.string({
    char: 'a',
    description: 'Alias of a delivery token saved with csdx auth:tokens:add, used with --from-stack without a prompt',
  }),
};

export const variableResolution = {
  var: {} satisfies ResolutionSpec<string[]>,
  dotenv: {} satisfies ResolutionSpec<string[]>,
  key: {} satisfies ResolutionSpec<string[]>,
  secret: {} satisfies ResolutionSpec<string[]>,
  'from-stack': {} satisfies ResolutionSpec<boolean>,
  alias: {} satisfies ResolutionSpec<string>,
};
