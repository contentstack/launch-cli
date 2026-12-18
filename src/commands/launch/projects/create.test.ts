import { Parser } from '@oclif/core';
import type { Errors } from '@oclif/core';

import type { defaultWatchTiming } from '../../../deployments/deployment.watcher';
import { DEPLOYMENT_WAIT_TIMEOUT_MS } from '../../../deployments/deployment.watcher';
import { serverCommandFrameworkGate } from '../../../environments/environment.inputs';
import { aliasRequiresFromStack, secretFlag, singleDotenv } from '../../../variables/variable.rules';
import { gluedValue } from '../../../../test/support/glued-value';
import { variableFlags } from '../../../variables/variable.inputs';
import { ProjectCreator } from '../../../projects/project.create';

type WatchTiming = ReturnType<typeof defaultWatchTiming>;
import EnvironmentsCreate from '../env/create';
import ProjectsCreate from './create';

function commandUnderTest(resolved: Record<string, unknown>, dataDir = '/tmp/site') {
  const command = Object.create(ProjectsCreate.prototype) as ProjectsCreate;

  Object.assign(command, {
    resolved: { org: 'org1', ...resolved },
    services: { api: {}, ux: { print: () => undefined, inquire: async () => undefined }, isTTY: false },
    dataDir,
    configPath: `${dataDir}/.cs-launch.json`,
  });

  return command;
}

describe('launch:projects:create', () => {
  it('hands every resolved flag to the creator under its request name', async () => {
    const requests: unknown[] = [];
    jest.spyOn(ProjectCreator.prototype, 'create').mockImplementation(async (request) => {
      requests.push(request);
    });

    await commandUnderTest({
      type: 'GitHub',
      name: 'My Site',
      description: 'A site',
      'env-name': 'Default',
      branch: 'main',
      framework: 'NEXTJS',
      'build-cmd': 'npm run build',
      'server-cmd': undefined,
      'output-dir': '.next',
      'res-mode': 'buffered',
      'auto-deploy': 'enable',
      'cs-auth': 'disable',
      var: ['A=1', 'B'],
      dotenv: ['a.env'],
      secret: ['C', 'D'],
      'from-stack': true,
      alias: 'my-prod',
    }).run();

    expect(requests).toEqual([
      {
        org: 'org1',
        dataDir: '/tmp/site',
        configPath: '/tmp/site/.cs-launch.json',
        type: 'GitHub',
        name: 'My Site',
        description: 'A site',
        envName: 'Default',
        branch: 'main',
        framework: 'NEXTJS',
        buildCmd: 'npm run build',
        outputDir: '.next',
        serverCmd: undefined,
        resMode: 'buffered',
        autoDeploy: 'enable',
        csAuth: 'disable',
        vars: ['A=1', 'B'],
        envFiles: ['a.env'],
        secrets: ['C', 'D'],
        fromStack: true,
        alias: 'my-prod',
      },
    ]);
  });

  it('passes the data directory the base command resolved rather than reading argv itself', async () => {
    const requests: { dataDir: string }[] = [];
    jest.spyOn(ProjectCreator.prototype, 'create').mockImplementation(async (request) => {
      requests.push(request as { dataDir: string });
    });

    await commandUnderTest({}, '/elsewhere/project').run();

    expect(requests[0].dataDir).toBe('/elsewhere/project');
  });

  it('passes the config path the base command resolved so create writes where the next command reads', async () => {
    const requests: { configPath: string }[] = [];
    jest.spyOn(ProjectCreator.prototype, 'create').mockImplementation(async (request) => {
      requests.push(request as { configPath: string });
    });

    await commandUnderTest({}, '/elsewhere/project').run();

    expect(requests[0].configPath).toBe('/elsewhere/project/.cs-launch.json');
  });

  it('propagates a failure from the creator rather than swallowing it', async () => {
    const boom = new Error('The project could not be created. Try again.');
    jest.spyOn(ProjectCreator.prototype, 'create').mockRejectedValue(boom);

    await expect(commandUnderTest({}).run()).rejects.toBe(boom);
  });

  it('declares only the framework gate as a rule, leaving GitHub-only flags on FileUpload to a confirmation', () => {
    expect(ProjectsCreate.rules).toEqual([serverCommandFrameworkGate, aliasRequiresFromStack, singleDotenv, secretFlag]);
  });

  it('declares every flag it reads and requires only the organization', () => {
    expect(Object.keys(ProjectsCreate.inputs)).toEqual([
      'org',
      'type',
      'name',
      'description',
      'env-name',
      'branch',
      'framework',
      'build-cmd',
      'server-cmd',
      'output-dir',
      'res-mode',
      'auto-deploy',
      'cs-auth',
      'var',
      'dotenv',
      'secret',
      'from-stack',
      'alias',
    ]);
    expect(Object.keys(ProjectsCreate.flags).sort()).toEqual(Object.keys(ProjectsCreate.inputs).sort());
    expect(
      Object.entries(ProjectsCreate.inputs as Record<string, { required?: boolean }>).filter(
        ([, spec]) => spec.required,
      ),
    ).toEqual([
      ['org', { required: true }],
    ]);
  });

  it('sets no oclif flag as required, leaving required-ness to the resolution chain', () => {
    for (const flag of Object.values(ProjectsCreate.flags)) {
      expect((flag as { required?: boolean }).required).toBeFalsy();
    }
  });

  it('hands the creator the real clock, bounded by the declared deployment timeout', async () => {
    const timings: WatchTiming[] = [];
    jest.spyOn(ProjectCreator.prototype, 'create').mockImplementation(async function (this: ProjectCreator) {
      timings.push((this as unknown as { timing: WatchTiming }).timing);
    });
    const before = Date.now();

    await commandUnderTest({}).run();

    expect(timings).toHaveLength(1);
    expect(timings[0].timeoutMs).toBe(DEPLOYMENT_WAIT_TIMEOUT_MS);
    expect(DEPLOYMENT_WAIT_TIMEOUT_MS).toBe(20 * 60 * 1000);
    expect(timings[0].pollDelayMs).toBe(2000);
    expect(timings[0].maxBackoffSteps).toBe(5);
    expect(timings[0].now()).toBeGreaterThanOrEqual(before);
  });

  it('describes itself and shows both paths in its examples', () => {
    expect(ProjectsCreate.description).toBe(
      'Create a Launch project, its first environment, and its first deployment',
    );
    expect(ProjectsCreate.examples[0]).toContain('--type GitHub');
    expect(ProjectsCreate.examples[1]).toContain('--type FileUpload');
  });

  it('shows that a local clone supplies the namespace and repository on its own', () => {
    expect(ProjectsCreate.examples[2]).toBe(
      '$ csdx launch:projects:create --org <org-uid> --type GitHub --data-dir ./my-clone ' +
        '# the repository comes from the folder\'s GitHub remote',
    );
  });

  it('documents --secret with the same definition as env:create, optional and key-only', () => {
    const flag = ProjectsCreate.flags.secret as { multiple?: boolean; required?: boolean; type: string; description?: string };

    expect(ProjectsCreate.flags.secret).toBe(variableFlags.secret);
    expect(EnvironmentsCreate.flags.secret).toBe(ProjectsCreate.flags.secret);
    expect(flag.multiple).toBe(true);
    expect(flag.required).toBeFalsy();
    expect(flag.type).toBe('option');
    expect(flag.description).toContain('Secret KEY');
  });

  it('shows --secret in the examples, with a prompt and with a piped value that carries what a GitHub project needs without a terminal', () => {
    const examples = ProjectsCreate.examples as string[];
    const piped = examples.find((example) => example.includes("printf '%s' \"$STRIPE_KEY\" | csdx launch:projects:create"));

    expect(examples.some((example) => example.includes('--secret STRIPE_KEY,DB_PASSWORD'))).toBe(true);
    expect(piped).toContain('--secret STRIPE_KEY');
    expect(piped).toContain('--org <org-uid> --type GitHub --name <name> --env-name <environment>');
    expect(piped).toContain('--branch <branch>');
    expect(piped).toContain('--framework NextJs');
  });

  it('replaces a parse failure that would echo a token with its help line, writing the token nowhere', async () => {
    const value = gluedValue();
    const raw = (await Parser.parse(['--secret', 'STRIPE_KEY', value], { flags: { secret: variableFlags.secret } }).catch(
      (error: unknown) => error,
    )) as Error;
    const written: string[] = [];
    jest.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });

    const error = (await (commandUnderTest({}) as unknown as { catch(e: Error): Promise<unknown> })
      .catch(raw)
      .catch((thrown: unknown) => thrown)) as Errors.CLIError;

    expect(raw.message).toContain(value);
    expect(error.oclif.exit).toBe(2);
    expect(error.message).toBe('Run csdx launch:projects:create --help to see its flags.');
    expect(written).toEqual(['error: Run csdx launch:projects:create --help to see its flags.\n']);
    expect(written.join('')).not.toContain(value);
  });
});
