import { Flags } from '@contentstack/cli-utilities';

import type { ResolutionSpec } from '../core/resolution';

export const variableFlags = {
  var: Flags.string({
    multiple: true,
    description:
      'Environment variable as KEY=VALUE, repeatable: a variable, the value can be read in the UI. ' +
      'A KEY with no value is asked at a hidden prompt, or read from standard input when piped',
  }),
  secret: Flags.string({
    multiple: true,
    multipleNonGreedy: true,
    delimiter: ',',
    description:
      'Secret KEY, repeatable or as A,B: write-only, the value can\'t be read back. ' +
      'Replaces the value if KEY is already a secret. The value is never a flag: it comes from --dotenv or ' +
      '--from-stack, else a hidden prompt, else standard input when piped',
  }),
  dotenv: Flags.string({
    multiple: true,
    description:
      'Path to a dotenv file, absolute or relative to the current folder. ' +
      'On launch:variables:set with --secret, - reads the dotenv text from standard input',
  }),
  key: Flags.string({ multiple: true, description: 'Key of a variable or a secret to remove, repeatable' }),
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
  secret: {} satisfies ResolutionSpec<string[]>,
  dotenv: {} satisfies ResolutionSpec<string[]>,
  key: {} satisfies ResolutionSpec<string[]>,
  'from-stack': {} satisfies ResolutionSpec<boolean>,
  alias: {} satisfies ResolutionSpec<string>,
};
