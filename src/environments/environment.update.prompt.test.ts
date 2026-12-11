import { MORE_CHOICES_HINT } from '../core/prompt';
import type { ServiceContext } from '../core/service-context';
import { plain, throughRegistry } from '../../test/support/terminal';
import type { Environment } from './types';
import { SETTINGS_QUESTION, promptForEnvironmentUpdate } from './environment.update.prompt';

const CURRENT: Environment = {
  uid: 'env1',
  name: 'production',
  gitBranch: 'main',
  frameworkPreset: 'NEXTJS',
  buildCommand: 'npm run build',
  outputDirectory: './.next',
  autoDeployOnPush: true,
  isContentstackAuthenticationEnabled: false,
  isCachePrimingEnabled: false,
  passwordProtection: { isEnabled: false },
};

const PROJECT_UID = 'a'.repeat(24);

const BITBUCKET_REPOSITORY = {
  repositoryName: 'acme/shop',
  username: 'acme',
  gitProvider: 'ExternalGitProvider',
  providerName: 'Bitbucket',
};

const REPOSITORY = { repositoryName: 'octo-user/site', username: 'octo-user', gitProvider: 'GitHub' };

function servicesAnswering(answers: Record<string, unknown>) {
  const asked: { message: string; default?: unknown; choices?: unknown; validate?: (value: string) => true | string }[] = [];
  const lines: string[] = [];
  const branchLookups: unknown[] = [];
  const services = {
    isTTY: true,
    outputIsTTY: false,
    ux: {
      print: (message: string) => {
        lines.push(message);
      },
      inquire: async (payload: { message: string; default?: unknown; choices?: unknown; validate?: (value: string) => true | string }) => {
        asked.push(payload);
        return answers[payload.message];
      },
    },
    api: {
      git: {
        branches: async (params: unknown) => {
          branchLookups.push(params);
          return { pagination: { count: 2 }, branches: [{ name: 'main' }, { name: 'release' }] };
        },
      },
    },
  } as unknown as ServiceContext;

  return { services, asked, lines, branchLookups };
}

function githubContext(current: Environment = CURRENT) {
  return { org: 'org1', project: PROJECT_UID, projectType: 'GITPROVIDER', repository: REPOSITORY, current };
}

describe('promptForEnvironmentUpdate', () => {
  it('offers every setting as a checklist, in a fixed order', async () => {
    const { services, asked } = servicesAnswering({ [SETTINGS_QUESTION]: [] });

    await promptForEnvironmentUpdate(services, githubContext());

    expect(SETTINGS_QUESTION).toBe('Select the fields to update:');
    expect(asked[0]).toEqual({
      type: 'checkbox',
      name: 'value',
      message: SETTINGS_QUESTION,
      choices: [
        { name: 'Name', value: 'name', description: MORE_CHOICES_HINT },
        { name: 'Branch', value: 'branch', description: MORE_CHOICES_HINT },
        { name: 'Framework preset', value: 'framework', description: MORE_CHOICES_HINT },
        { name: 'Build command', value: 'buildCmd', description: MORE_CHOICES_HINT },
        { name: 'Server command', value: 'serverCmd', description: MORE_CHOICES_HINT },
        { name: 'Output directory', value: 'outputDir', description: MORE_CHOICES_HINT },
        { name: 'Response mode', value: 'resMode', description: MORE_CHOICES_HINT },
        { name: 'Auto deploy', value: 'autoDeploy', description: MORE_CHOICES_HINT },
        { name: 'Contentstack Authentication', value: 'csAuth', description: MORE_CHOICES_HINT },
        { name: 'Cache priming', value: 'cachePriming', description: MORE_CHOICES_HINT },
        { name: 'Password protection', value: 'passwordProtection', description: MORE_CHOICES_HINT },
      ],
      loop: false,
      pageSize: 7,
      theme: { style: { description: expect.any(Function) } },
      validate: expect.any(Function),
    });
  });

  it('opens the settings checklist on its first page, in order, with the cursor on the first setting', async () => {
    const { services } = servicesAnswering({ Name: 'production' });
    const offered: { name: string }[][] = [];

    const { first } = await throughRegistry(
      (ux) =>
        promptForEnvironmentUpdate(
          {
            ...services,
            ux: {
              print: services.ux.print,
              inquire: async <T>(payload: unknown): Promise<T> => {
                const { message, choices } = payload as { message: string; choices: { name: string }[] };

                if (message !== SETTINGS_QUESTION) {
                  return services.ux.inquire<T>(payload);
                }

                offered.push(choices);
                return ux.inquire<T>(payload);
              },
            },
          } as ServiceContext,
          githubContext(),
        ),
      [' ', '\r'],
    );

    const labels = offered[0].map((choice) => choice.name);
    const rows = plain(first)
      .split('\n')
      .filter((line) => labels.some((label) => line.endsWith(label)));
    expect(rows).toHaveLength(7);
    expect(rows.map((row) => labels.find((label) => row.endsWith(label)))).toEqual(labels.slice(0, 7));
    expect(rows.filter((row) => !row.startsWith(' '))).toEqual([rows[0]]);
    expect(rows[0].endsWith('Name')).toBe(true);
    expect(plain(first)).not.toContain(labels[7]);
  });

  it('leaves Branch and Auto deploy off the checklist for a FileUpload project', async () => {
    const { services, asked } = servicesAnswering({ [SETTINGS_QUESTION]: [] });

    await promptForEnvironmentUpdate(services, { org: 'org1', project: PROJECT_UID, projectType: 'FILEUPLOAD', current: CURRENT });

    const names = [
      ['Name', 'name'],
      ['Framework preset', 'framework'],
      ['Build command', 'buildCmd'],
      ['Server command', 'serverCmd'],
      ['Output directory', 'outputDir'],
      ['Response mode', 'resMode'],
      ['Contentstack Authentication', 'csAuth'],
      ['Cache priming', 'cachePriming'],
      ['Password protection', 'passwordProtection'],
    ];
    expect(asked[0]).toEqual({
      type: 'checkbox',
      name: 'value',
      message: SETTINGS_QUESTION,
      choices: names.map(([name, value]) => ({ name, value, description: MORE_CHOICES_HINT })),
      loop: false,
      pageSize: 7,
      theme: { style: { description: expect.any(Function) } },
      validate: expect.any(Function),
    });
  });

  it('asks nothing more and changes nothing when no setting is ticked', async () => {
    const { services, asked } = servicesAnswering({ [SETTINGS_QUESTION]: [] });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({});
    expect(asked).toHaveLength(1);
  });

  it('asks only the ticked settings, each offering its current value, and keeps only what changed', async () => {
    const { services, asked } = servicesAnswering({
      [SETTINGS_QUESTION]: ['cachePriming', 'name', 'buildCmd'],
      Name: 'production',
      'Build command': 'npm run build:prod',
      'Cache priming': 'enable',
    });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({
      buildCmd: 'npm run build:prod',
      cachePriming: 'enable',
    });
    expect(asked.slice(1).map((question) => [question.message, question.default])).toEqual([
      ['Name', 'production'],
      ['Build command', 'npm run build'],
      ['Cache priming', 'disable'],
    ]);
  });

  it('keeps a toggle answered with its current state out of the update', async () => {
    const { services } = servicesAnswering({
      [SETTINGS_QUESTION]: ['autoDeploy', 'csAuth', 'passwordProtection'],
      'Auto deploy': 'enable',
      'Contentstack Authentication': 'enable',
      'Password protection': 'disable',
    });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({ csAuth: 'enable' });
  });

  it('sends a toggle whose current state the API did not report, whatever was answered', async () => {
    const { services } = servicesAnswering({ [SETTINGS_QUESTION]: ['cachePriming'], 'Cache priming': 'disable' });

    await expect(
      promptForEnvironmentUpdate(services, githubContext({ ...CURRENT, isCachePrimingEnabled: undefined })),
    ).resolves.toEqual({ cachePriming: 'disable' });
  });

  it('picks the branch from the repository, pre-selecting the current one', async () => {
    const { services, asked, branchLookups } = servicesAnswering({
      [SETTINGS_QUESTION]: ['branch'],
      'Choose a branch': 'release',
    });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({ branch: 'release' });
    expect(branchLookups).toStrictEqual([
      { org: 'org1', provider: 'GitHub', namespace: 'octo-user', repoName: 'octo-user/site', limit: 100, skip: 0 },
    ]);
    expect(asked[1].default).toBe('main');
  });

  it('picks the branch of a Bitbucket project by its project uid, with the repository name unchanged and no namespace', async () => {
    const { services, asked, branchLookups } = servicesAnswering({
      [SETTINGS_QUESTION]: ['branch'],
      'Choose a branch': 'release',
    });

    await expect(
      promptForEnvironmentUpdate(services, { ...githubContext(), repository: BITBUCKET_REPOSITORY }),
    ).resolves.toEqual({ branch: 'release' });
    expect(branchLookups).toStrictEqual([
      { org: 'org1', provider: 'ExternalGitProvider', repoName: 'acme/shop', projectUid: PROJECT_UID, limit: 100, skip: 0 },
    ]);
    expect(asked[1].default).toBe('main');
  });

  it('pre-selects the current framework and maps the label picked onto its preset', async () => {
    const { services, asked } = servicesAnswering({ [SETTINGS_QUESTION]: ['framework'], 'Framework preset': 'Nuxt' });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({ framework: 'NUXT' });
    expect(asked[1].default).toBe('NextJs');
  });

  it('lists streaming first and starts on it when the API does not report the current mode, sending the answer', async () => {
    const { services, asked } = servicesAnswering({ [SETTINGS_QUESTION]: ['resMode'], 'Response mode': 'buffered' });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({ resMode: 'buffered' });
    expect(asked[1].choices).toEqual([
      { name: 'streaming', value: 'streaming' },
      { name: 'buffered', value: 'buffered' },
    ]);
    expect(asked[1].default).toBe('streaming');
  });

  it('sends the Contentstack Authentication answer even when it matches the current setting', async () => {
    const { services } = servicesAnswering({ [SETTINGS_QUESTION]: ['csAuth'], 'Contentstack Authentication': 'disable' });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({ csAuth: 'disable' });
  });

  it.each([
    [true, 'streaming', {}],
    [true, 'buffered', { resMode: 'buffered' }],
    [false, 'buffered', {}],
  ])(
    'defaults the response mode to the current one when the API reports it (streaming %p) and drops an unchanged %s',
    async (isStreamingEnabled, answer, expected) => {
      const { services, asked } = servicesAnswering({ [SETTINGS_QUESTION]: ['resMode'], 'Response mode': answer });

      await expect(
        promptForEnvironmentUpdate(services, githubContext({ ...CURRENT, isStreamingEnabled })),
      ).resolves.toEqual(expected);
      expect(asked[1].default).toBe(isStreamingEnabled ? 'streaming' : 'buffered');
    },
  );

  it('skips the server command, saying why, when the framework it would run under takes none', async () => {
    const { services, asked, lines } = servicesAnswering({ [SETTINGS_QUESTION]: ['serverCmd'] });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({});
    expect(asked).toHaveLength(1);
    expect(lines).toEqual(['Server command skipped: the NEXTJS framework runs no server command.']);
  });

  it('asks the server command when the framework chosen in the same session takes one', async () => {
    const { services } = servicesAnswering({
      [SETTINGS_QUESTION]: ['framework', 'serverCmd'],
      'Framework preset': 'Nuxt',
      'Server command': 'node .output/server/index.mjs',
    });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({
      framework: 'NUXT',
      serverCmd: 'node .output/server/index.mjs',
    });
  });

  it('leaves out a blank answer to an optional text setting', async () => {
    const { services } = servicesAnswering({ [SETTINGS_QUESTION]: ['buildCmd'], 'Build command': '  ' });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({});
  });

  it('skips the server command when the environment reports no framework at all', async () => {
    const { services, lines } = servicesAnswering({ [SETTINGS_QUESTION]: ['serverCmd'] });

    await expect(
      promptForEnvironmentUpdate(services, githubContext({ ...CURRENT, frameworkPreset: undefined })),
    ).resolves.toEqual({});
    expect(lines).toEqual(['Server command skipped: this environment has no framework that runs a server command.']);
  });

  it('asks the output directory offering the current one and keeps a new answer', async () => {
    const { services, asked } = servicesAnswering({ [SETTINGS_QUESTION]: ['outputDir'], 'Output directory': './out' });

    await expect(promptForEnvironmentUpdate(services, githubContext())).resolves.toEqual({ outputDir: './out' });
    expect(asked[1].default).toBe('./.next');
  });

  it('keeps enable for password protection that is already on, so the credentials can be changed', async () => {
    const { services } = servicesAnswering({
      [SETTINGS_QUESTION]: ['passwordProtection'],
      'Password protection': 'enable',
    });

    await expect(
      promptForEnvironmentUpdate(services, githubContext({ ...CURRENT, passwordProtection: { isEnabled: true } })),
    ).resolves.toEqual({ passwordProtection: 'enable' });
  });

  it('offers password protection with nothing pre-selected, and keeps the answer, when the API reports no state', async () => {
    const { services, asked } = servicesAnswering({
      [SETTINGS_QUESTION]: ['passwordProtection'],
      'Password protection': 'disable',
    });

    await expect(
      promptForEnvironmentUpdate(services, githubContext({ ...CURRENT, passwordProtection: undefined })),
    ).resolves.toEqual({ passwordProtection: 'disable' });
    expect(asked[1].default).toBeUndefined();
  });
});
