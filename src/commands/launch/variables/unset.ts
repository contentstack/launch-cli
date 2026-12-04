import { EXIT_CANCELLED } from '../../../core/constants';
import { MissingInputError } from '../../../core/errors';
import { flagsFor, inputs } from '../../../core/inputs';
import { LaunchCommand } from '../../../core/launch-command';
import { styled } from '../../../core/style';
import { VariableRemover } from '../../../variables/variable.unset';

const unsetInputs = inputs({
  org: { required: true },
  project: { required: true },
  env: { required: true },
  key: {},
  yes: {},
});

export default class VariablesUnset extends LaunchCommand<typeof unsetInputs> {
  static description =
    'Remove variables and secrets from an environment, after asking for confirmation. ' +
    'Each --key may name a variable or a secret; the command works out which';

  static examples = [
    '$ csdx launch:variables:unset --org <org-uid> --project <name-or-uid> --env <name-or-uid> --key API_KEY',
    '$ csdx launch:variables:unset --org <org-uid> --project <name-or-uid> --env <name-or-uid> ' +
      '--key API_KEY --key DEBUG --yes',
    '$ csdx launch:variables:unset --org <org-uid> --project <name-or-uid> --env <name-or-uid> ' +
      '--key DEBUG --key DB_PASSWORD',
  ];

  static inputs = unsetInputs;

  static flags = flagsFor(unsetInputs);

  async run(): Promise<void> {
    const keys = this.resolved.key ?? [];

    if (keys.length === 0) {
      throw new MissingInputError('key', { config: false });
    }

    const confirm = (question: string, requirement: string): Promise<boolean> => this.confirm(question, requirement);
    const removed = await new VariableRemover(this.services, confirm).remove({
      org: this.resolved.org,
      project: this.resolved.project,
      environment: this.resolved.env,
      keys,
    });

    if (!removed) {
      const declined = [...new Set(keys)];
      const noun = declined.length === 1 ? 'Variable' : 'Variables';

      const line = `${noun} ${declined.join(', ')} not removed.`;

      this.ux.print(styled(line, 'yellow', this.services.outputIsTTY === true));
      this.exit(EXIT_CANCELLED);
    }
  }
}
