import { Parser } from '@oclif/core';
import type { Errors } from '@oclif/core';

import { UsageError } from '../../../core/errors';
import { ENVIRONMENT_NAME_MAX_LENGTH } from '../../../environments/environment.inputs';
import { catalog, resolution } from '../../../resources';
import { DEPLOYMENT_WAIT_TIMEOUT_MS } from '../../../deployments/deployment.watcher';
import { EnvironmentCreator } from '../../../environments/environment.create';
import { serverCommandFrameworkGate } from '../../../environments/environment.inputs';
import { aliasRequiresFromStack, secretFlag, singleDotenv } from '../../../variables/variable.rules';
import { gluedValue } from '../../../../test/support/glued-value';
import { variableFlags } from '../../../variables/variable.inputs';
import EnvironmentsCreate from './create';

function commandUnderTest(resolved: Record<string, unknown>) {
  const command = Object.create(EnvironmentsCreate.prototype) as EnvironmentsCreate;

  Object.assign(command, {
    resolved: { org: 'org1', project: 'proj1', ...resolved },
    services: { api: {}, ux: { print: () => undefined, inquire: async () => undefined }, isTTY: false },
    dataDir: '/tmp/site',
    configPath: '/tmp/site/.cs-launch.json',
  });

  return command;
}

describe('launch:env:create', () => {
  it('hands every resolved flag to the EnvironmentCreator with the data dir, config path and wait timing', async () => {
    const requests: unknown[] = [];
    const timings: unknown[] = [];
    jest.spyOn(EnvironmentCreator.prototype, 'create').mockImplementation(async function (
      this: EnvironmentCreator,
      request,
    ) {
      requests.push(request);
      timings.push((this as unknown as { timing: { timeoutMs: number } }).timing.timeoutMs);
    });

    await commandUnderTest({
      name: 'staging',
      branch: 'develop',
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
        project: 'proj1',
        dataDir: '/tmp/site',
        configPath: '/tmp/site/.cs-launch.json',
        name: 'staging',
        branch: 'develop',
        framework: 'NEXTJS',
        buildCmd: 'npm run build',
        serverCmd: undefined,
        outputDir: '.next',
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
    expect(timings).toEqual([DEPLOYMENT_WAIT_TIMEOUT_MS]);
  });

  it('propagates a failed create', async () => {
    const failure = new Error('create failed');
    jest.spyOn(EnvironmentCreator.prototype, 'create').mockRejectedValue(failure);

    await expect(commandUnderTest({}).run()).rejects.toBe(failure);
  });

  it('declares org and project as required, every build setting as optional, and the server-command rule', () => {
    expect(EnvironmentsCreate.inputs).toEqual({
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
    expect(Object.keys(EnvironmentsCreate.flags).sort()).toEqual(Object.keys(EnvironmentsCreate.inputs).sort());
    expect(EnvironmentsCreate.rules).toEqual([serverCommandFrameworkGate, aliasRequiresFromStack, singleDotenv, secretFlag]);
  });

  it('describes --name as the environment its own, leaving the project wording alone', () => {
    expect(EnvironmentsCreate.flags.name.description).toBe('Environment name (200 characters or fewer)');
    expect(catalog.name.description).toBe('Project name (200 characters or fewer)');
    expect(catalog.description.description).toBe('Project description (255 characters or fewer)');
    expect(EnvironmentsCreate.flags.org).toBe(catalog.org);
  });

  it('states in --help the same limit the shared --name spec enforces', async () => {
    const nameSpec = resolution.name as { normalize(value: string): Promise<string> };

    await expect(nameSpec.normalize('n'.repeat(ENVIRONMENT_NAME_MAX_LENGTH))).resolves.toHaveLength(
      ENVIRONMENT_NAME_MAX_LENGTH,
    );
    await expect(nameSpec.normalize('n'.repeat(ENVIRONMENT_NAME_MAX_LENGTH + 1))).rejects.toThrow(UsageError);
  });

  it('documents --secret as a repeatable, optional key-only flag whose value comes from a prompt or standard input', () => {
    const flag = EnvironmentsCreate.flags.secret as { multiple?: boolean; required?: boolean; type: string; description?: string };

    expect(EnvironmentsCreate.flags.secret).toBe(variableFlags.secret);
    expect(flag.multiple).toBe(true);
    expect(flag.required).toBeFalsy();
    expect(flag.type).toBe('option');
    expect(flag.description).toContain('Secret KEY');
    expect(flag.description).toContain('hidden prompt');
    expect(flag.description).toContain('standard input');
  });

  it('shows --secret in the examples, with a prompt and with a piped value that carries what a GitHub environment needs without a terminal', () => {
    const examples = EnvironmentsCreate.examples as string[];
    const piped = examples.find((example) => example.startsWith("$ printf '%s' \"$STRIPE_KEY\" | csdx launch:env:create"));

    expect(examples.some((example) => example.includes('--secret STRIPE_KEY,DB_PASSWORD'))).toBe(true);
    expect(piped).toContain('--secret STRIPE_KEY');
    expect(piped).toContain('--org <org-uid> --project <name-or-uid> --name staging');
    expect(piped).toContain('--branch <branch>');
    expect(piped).toContain('--framework NextJs');
  });

  it('passes the secret keys on as they were resolved, leaving the values to the creator', async () => {
    const requests: { secrets?: string[] }[] = [];
    jest.spyOn(EnvironmentCreator.prototype, 'create').mockImplementation(async (request) => {
      requests.push(request);
    });

    await commandUnderTest({ secret: ['STRIPE_KEY'] }).run();

    expect(requests[0].secrets).toEqual(['STRIPE_KEY']);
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
    expect(error.message).toBe('Run csdx launch:env:create --help to see its flags.');
    expect(written).toEqual(['error: Run csdx launch:env:create --help to see its flags.\n']);
    expect(written.join('')).not.toContain(value);
  });
});
