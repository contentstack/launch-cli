import { LaunchCommand } from '../../../core/launch-command';
import { flagsFor, inputs } from '../../../core/inputs';
import { defaultWatchTiming } from '../../../deployments/deployment.watcher';
import { EnvironmentCreator } from '../../../environments/environment.create';
import { serverCommandFrameworkGate, withEnvironmentWording } from '../../../environments/environment.inputs';
import {
  aliasRequiresFromStack,
  asSafeCreateFailure,
  secretFlag,
  singleDotenv,
} from '../../../variables/variable.rules';

const createInputs = inputs({
  org: { required: true },
  project: { required: true },
  name: {},
  branch: {},
  framework: {},
  'build-cmd': {},
  'server-cmd': {},
  'output-dir': {},
  'res-mode': {},
  'auto-deploy': {},
  'cs-auth': {},
  var: {},
  dotenv: {},
  secret: {},
  'from-stack': {},
  alias: {},
});

export default class EnvironmentsCreate extends LaunchCommand<typeof createInputs> {
  static description = 'Create an environment in a Launch project and follow its first deployment';

  static examples = [
    '$ csdx launch:env:create --org <org-uid> --project <name-or-uid> --name staging --branch develop ' +
      '--framework NextJs --build-cmd "npm run build" --output-dir .next --res-mode buffered',
    '$ csdx launch:env:create --org <org-uid> --project <name-or-uid> --name staging --data-dir ./site ' +
      '# a FileUpload project uploads the folder',
    '$ csdx launch:env:create --org <org-uid> --project <name-or-uid> --name staging ' +
      '--var API_URL=https://api.example.test --secret STRIPE_KEY,DB_PASSWORD ' +
      '# each secret value is asked at a masked prompt',
    "$ printf '%s' \"$STRIPE_KEY\" | csdx launch:env:create --org <org-uid> --project <name-or-uid> " +
      '--name staging --branch <branch> --framework NextJs --secret STRIPE_KEY ' +
      '# a single secret can be piped in',
  ];

  static inputs = createInputs;

  static flags = withEnvironmentWording(flagsFor(createInputs));

  static rules = [serverCommandFrameworkGate, aliasRequiresFromStack, singleDotenv, secretFlag];

  async run(): Promise<void> {
    const resolved = this.resolved;

    await new EnvironmentCreator(this.services, defaultWatchTiming()).create({
      org: resolved.org,
      project: resolved.project,
      dataDir: this.dataDir,
      configPath: this.configPath,
      name: resolved.name,
      branch: resolved.branch,
      framework: resolved.framework,
      buildCmd: resolved['build-cmd'],
      serverCmd: resolved['server-cmd'],
      outputDir: resolved['output-dir'],
      resMode: resolved['res-mode'],
      autoDeploy: resolved['auto-deploy'],
      csAuth: resolved['cs-auth'],
      vars: resolved.var,
      envFiles: resolved['dotenv'],
      secrets: resolved.secret,
      fromStack: resolved['from-stack'],
      alias: resolved.alias,
    });
  }

  protected async catch(err: Error & { exitCode?: number }): Promise<unknown> {
    return super.catch(asSafeCreateFailure(err, 'launch:env:create') as Error);
  }
}
