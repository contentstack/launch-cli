import { LaunchCommand } from '../../../core/launch-command';
import { flagsFor, inputs } from '../../../core/inputs';
import { defaultWatchTiming } from '../../../deployments/deployment.watcher';
import { serverCommandFrameworkGate } from '../../../environments/environment.inputs';
import { ProjectCreator } from '../../../projects/project.create';
import {
  aliasRequiresFromStack,
  asSafeCreateFailure,
  secretFlag,
  singleDotenv,
} from '../../../variables/variable.rules';

const createInputs = inputs({
  org: { required: true },
  type: {},
  name: {},
  description: {},
  'env-name': {},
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

export default class ProjectsCreate extends LaunchCommand<typeof createInputs> {
  static description = 'Create a Launch project, its first environment, and its first deployment';

  static examples = [
    '$ csdx launch:projects:create --org <org-uid> --type GitHub --name <name> --env-name <environment> ' +
      '--branch main --framework NextJs --build-cmd "npm run build" --output-dir .next --res-mode buffered',
    '$ csdx launch:projects:create --org <org-uid> --type FileUpload --name <name> --env-name <environment> ' +
      '--data-dir ./site --framework Other --build-cmd "npm run build" --output-dir ./ --res-mode buffered',
    '$ csdx launch:projects:create --org <org-uid> --type GitHub --data-dir ./my-clone ' +
      '# the repository comes from the folder\'s GitHub remote',
    '$ csdx launch:projects:create --org <org-uid> --type GitHub --name <name> --env-name <environment> ' +
      '--var API_URL=https://api.example.test --secret STRIPE_KEY,DB_PASSWORD ' +
      '# each secret value is asked at a masked prompt',
    "$ printf '%s' \"$STRIPE_KEY\" | csdx launch:projects:create --org <org-uid> --type GitHub --name <name> " +
      '--env-name <environment> --branch <branch> --framework NextJs --secret STRIPE_KEY ' +
      '# a single secret can be piped in',
  ];

  static inputs = createInputs;

  static flags = flagsFor(createInputs);

  static rules = [serverCommandFrameworkGate, aliasRequiresFromStack, singleDotenv, secretFlag];

  async run(): Promise<void> {
    const resolved = this.resolved;

    await new ProjectCreator(this.services, defaultWatchTiming()).create({
      org: resolved.org,
      dataDir: this.dataDir,
      configPath: this.configPath,
      type: resolved.type,
      name: resolved.name,
      description: resolved.description,
      envName: resolved['env-name'],
      branch: resolved.branch,
      framework: resolved.framework,
      buildCmd: resolved['build-cmd'],
      outputDir: resolved['output-dir'],
      serverCmd: resolved['server-cmd'],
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
    return super.catch(asSafeCreateFailure(err, 'launch:projects:create') as Error);
  }
}
