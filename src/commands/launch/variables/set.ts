import { coreFlags } from '../../../core/catalog';
import { LaunchCommand } from '../../../core/launch-command';
import { flagsFor, inputs } from '../../../core/inputs';
import { variableFlags } from '../../../variables/variable.inputs';
import { aliasRequiresFromStack, secretTakesKeyOnly, singleDotenv } from '../../../variables/variable.rules';
import { VariableSetter } from '../../../variables/variable.set';

const setInputs = inputs({
  org: { required: true },
  project: { required: true },
  env: { required: true },
  var: {},
  secret: {},
  dotenv: {},
  'from-stack': {},
  alias: {},
  yes: {},
});

const SECRET_FLAG_DESCRIPTION =
  'Secret KEY, repeatable or as A,B. The value is never a flag: it comes from --dotenv or --from-stack, ' +
  'else a hidden prompt, else standard input when piped, except for a move without a terminal, ' +
  "which keeps the stored value and ignores a piped value. A secret is write-only, the value can't be read back. " +
  'Replaces the value if KEY is already a secret. Moves KEY to secrets if it is a variable.';

const YES_FLAG_DESCRIPTION = 'move variables to secrets without a prompt';

export default class VariablesSet extends LaunchCommand<typeof setInputs> {
  static description =
    'Add or change environment variables from --var, --dotenv or a detected .env file; later sources win. ' +
    'Mark a key as a secret with --secret KEY: its value is write-only and is never a flag. ' +
    'A new secret is added, and one that already exists is replaced, without a prompt. ' +
    'A --secret key that is a variable moves to secrets after a confirmation, or without one with --yes, ' +
    'which a run without a terminal needs; ' +
    'a key with a client-exposed prefix such as NEXT_PUBLIC_ prints a warning first';

  static examples = [
    '$ csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> ' +
      '--var API_URL=https://example.test DEBUG=true',
    '$ csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> ' +
      '--dotenv .env.staging',
    '$ printf \'%s\' "$TOKEN" | csdx launch:variables:set --org <org-uid> --project <name-or-uid> ' +
      '--env <name-or-uid> --var API_TOKEN',
    '$ csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> ' +
      '--var API_URL=https://example.test --secret STRIPE_KEY,DB_PASSWORD',
    '$ printf \'%s\' "$STRIPE_KEY" | csdx launch:variables:set --org <org-uid> --project <name-or-uid> ' +
      '--env <name-or-uid> --secret STRIPE_KEY',
    '$ printf \'STRIPE_KEY=%s\\nDB_PASSWORD=%s\\n\' "$STRIPE_KEY" "$DB_PASSWORD" | ' +
      'csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> ' +
      '--dotenv - --secret STRIPE_KEY,DB_PASSWORD',
    '$ csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> ' +
      '--secret LEGACY_TOKEN --yes',
  ];

  static inputs = setInputs;

  static flags = {
    ...flagsFor(setInputs),
    secret: { ...variableFlags.secret, description: SECRET_FLAG_DESCRIPTION },
    yes: { ...coreFlags.yes, description: YES_FLAG_DESCRIPTION },
  };

  static rules = [aliasRequiresFromStack, secretTakesKeyOnly, singleDotenv];

  async run(): Promise<void> {
    await new VariableSetter(this.services).set({
      org: this.resolved.org,
      project: this.resolved.project,
      environment: this.resolved.env,
      vars: this.resolved.var,
      secrets: this.resolved.secret,
      envFiles: this.resolved['dotenv'],
      fromStack: this.resolved['from-stack'],
      alias: this.resolved.alias,
      dataDir: this.dataDir,
      yes: this.resolved.yes,
    });
  }
}
