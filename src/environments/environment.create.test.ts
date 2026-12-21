import { MissingInputError, UsageError } from '../core/errors';
import { gluedValue } from '../../test/support/glued-value';
import { emptyValueError, secretOverlapError, SECRETS_WITHOUT_TERMINAL_MESSAGE } from '../secrets/secret.rules';
import { SecretInputTimeoutError } from '../core/secret-input';
import type { SecretIntakeIo } from '../variables/variable.secret-intake';
import type { ServiceContext } from '../core/service-context';
import { DeploymentUnsuccessfulError } from '../deployments/deployment.errors';
import { DeploymentFollower } from '../deployments/deployment.follower';
import type { WatchTiming } from '../deployments/deployment.watcher';
import { LaunchApiError } from '../transport/errors';
import { FolderUploader } from '../uploads/upload.folder';
import type { EnvironmentCreateRequest } from './environment.create';
import { EnvironmentCreator } from './environment.create';

const TIMING: WatchTiming = { sleep: async () => undefined, now: () => 0, pollDelayMs: 1, maxBackoffSteps: 1, timeoutMs: 10 };

const GITHUB_PROJECT = {
  uid: 'proj1',
  projectType: 'GITPROVIDER',
  repository: { repositoryName: 'octo-user/site', username: 'octo-user', gitProvider: 'GitHub' },
};

const BITBUCKET_PROJECT = {
  uid: 'uid-from-the-response',
  projectType: 'GITPROVIDER',
  repository: {
    repositoryName: 'acme/shop',
    username: 'acme',
    gitProvider: 'ExternalGitProvider',
    providerName: 'Bitbucket',
  },
};

const UPLOAD_PROJECT = { uid: 'proj1', projectType: 'FILEUPLOAD' };

interface Harness {
  isTTY?: boolean;
  project?: unknown;
  outcome?: { kind: 'success' | 'failure' | 'timed-out'; status: string };
  answers?: Record<string, unknown>;
  detectFails?: Error;
  noDeployment?: boolean;
  deploymentAfterLooks?: number;
  latestFails?: Error;
  watchFails?: Error;
  createFails?: Error;
  createdEnvironment?: unknown;
  io?: SecretIntakeIo;
}

function creatorUnderTest(harness: Harness = {}) {
  const calls: string[] = [];
  const lines: string[] = [];
  const asked: string[] = [];
  const created: unknown[] = [];
  const slept: number[] = [];
  let looks = 0;

  const services = {
    isTTY: harness.isTTY ?? false,
    outputIsTTY: false,
    ux: {
      print: (message: string) => {
        lines.push(message);
      },
      inquire: async (payload: { message: string }) => {
        asked.push(payload.message);
        return harness.answers?.[payload.message];
      },
    },
    api: {
      projects: {
        get: async (params: unknown) => {
          calls.push(`project ${JSON.stringify(params)}`);
          return harness.project ?? GITHUB_PROJECT;
        },
        gitFramework: async (params: unknown) => {
          calls.push(`gitFramework ${JSON.stringify(params)}`);
          if (harness.detectFails) {
            throw harness.detectFails;
          }
          return { framework: 'NEXTJS', buildCommand: 'npm run build', outputDirectory: './.next' };
        },
        fileFramework: async (params: unknown) => {
          calls.push(`fileFramework ${JSON.stringify(params)}`);
          if (harness.detectFails) {
            throw harness.detectFails;
          }
          return { framework: 'GATSBY', buildCommand: 'gatsby build', outputDirectory: './public' };
        },
      },
      git: {
        branches: async (params: unknown) => {
          calls.push(`branches ${JSON.stringify(params)}`);
          return { pagination: { count: 2 }, branches: [{ name: 'main' }, { name: 'develop' }] };
        },
      },
      environments: {
        create: async (params: unknown) => {
          calls.push('create');
          created.push(params);
          if (harness.createFails) {
            throw harness.createFails;
          }
          return harness.createdEnvironment ?? { uid: 'env9', name: 'staging' };
        },
        get: async (params: unknown) => {
          calls.push(`get ${JSON.stringify(params)}`);
          return { uid: 'env9', name: 'staging', domains: [{ url: 'https://staging.example.test' }] };
        },
      },
      deployments: {
        latest: async (params: unknown) => {
          calls.push(`latest ${JSON.stringify(params)}`);
          if (harness.latestFails) {
            throw harness.latestFails;
          }
          looks += 1;
          if (harness.noDeployment || looks <= (harness.deploymentAfterLooks ?? 0)) {
            return undefined;
          }
          return { uid: 'dep1', status: 'QUEUED' };
        },
      },
    },
  } as unknown as ServiceContext;

  jest.spyOn(FolderUploader.prototype, 'upload').mockImplementation(async (scope, dataDir, excluded) => {
    calls.push(`upload ${JSON.stringify({ scope, dataDir, excluded })}`);
    return 'upl1';
  });
  jest.spyOn(DeploymentFollower.prototype, 'watch').mockImplementation(async (scope) => {
    calls.push(`watch ${JSON.stringify(scope)}`);
    if (harness.watchFails) {
      throw harness.watchFails;
    }
    const outcome = harness.outcome ?? { kind: 'success', status: 'LIVE' };
    return { ...outcome, deployment: { uid: 'dep1', status: outcome.status } };
  });
  jest.spyOn(DeploymentFollower.prototype, 'announceLive').mockImplementation(async (deployment, domains) => {
    calls.push(`announce ${JSON.stringify({ deployment, domains })}`);
  });

  const timing: WatchTiming = {
    ...TIMING,
    pollDelayMs: 250,
    sleep: async (ms: number) => {
      slept.push(ms);
    },
  };

  return { creator: new EnvironmentCreator(services, timing, harness.io), calls, lines, asked, created, slept };
}

function request(fields: Partial<EnvironmentCreateRequest> = {}): EnvironmentCreateRequest {
  return {
    org: 'org1',
    project: 'proj1',
    dataDir: '/work/site',
    configPath: '/work/site/.cs-launch.json',
    name: 'staging',
    branch: 'develop',
    resMode: 'buffered',
    ...fields,
  };
}

describe('EnvironmentCreator', () => {
  it('creates a GitHub environment and follows its first deployment, ending on the live announcement', async () => {
    const { creator, calls, lines, created } = creatorUnderTest();

    await creator.create(request({ csAuth: 'disable' }));

    expect(calls).toEqual([
      'project {"org":"org1","project":"proj1"}',
      'gitFramework {"org":"org1","provider":"GitHub","repoName":"octo-user/site","branchName":"develop","namespace":"octo-user"}',
      'create',
      'latest {"org":"org1","project":"proj1","environment":"env9"}',
      'watch {"org":"org1","project":"proj1","environment":"env9","deployment":"dep1"}',
      'announce {"deployment":{"uid":"dep1","status":"LIVE"}}',
    ]);
    expect(created).toEqual([
      {
        org: 'org1',
        project: 'proj1',
        input: {
          name: 'staging',
          gitBranch: 'develop',
          buildCommand: 'npm run build',
          outputDirectory: './.next',
          frameworkPreset: 'NEXTJS',
          environmentVariables: [],
          isStreamingEnabled: false,
          isContentstackAuthenticationEnabled: false,
        },
      },
    ]);
    expect(lines[lines.length - 1]).toBe('✔ Environment created successfully.');
    expect(lines.some((line) => line.includes('│'))).toBe(false);
  });

  it('detects the framework of a Bitbucket project by the project uid of the request, with the repository name unchanged and no namespace', async () => {
    const { creator, calls, created } = creatorUnderTest({ project: BITBUCKET_PROJECT });

    await creator.create(request({ csAuth: 'disable' }));

    expect(calls).toEqual([
      'project {"org":"org1","project":"proj1"}',
      'gitFramework {"org":"org1","provider":"ExternalGitProvider","repoName":"acme/shop","branchName":"develop","projectUid":"proj1"}',
      'create',
      'latest {"org":"org1","project":"proj1","environment":"env9"}',
      'watch {"org":"org1","project":"proj1","environment":"env9","deployment":"dep1"}',
      'announce {"deployment":{"uid":"dep1","status":"LIVE"}}',
    ]);
    expect(created).toEqual([
      {
        org: 'org1',
        project: 'proj1',
        input: {
          name: 'staging',
          gitBranch: 'develop',
          buildCommand: 'npm run build',
          outputDirectory: './.next',
          frameworkPreset: 'NEXTJS',
          environmentVariables: [],
          isStreamingEnabled: false,
          isContentstackAuthenticationEnabled: false,
        },
      },
    ]);
  });

  it('lists the branches of a Bitbucket project by the project uid of the request, with no namespace', async () => {
    const { creator, calls, asked, created } = creatorUnderTest({
      project: BITBUCKET_PROJECT,
      isTTY: true,
      answers: {
        'Choose a branch': 'main',
        'Framework preset': 'NextJs',
        'Build command': 'npm run build',
        'Output directory': './.next',
        'Response mode': 'streaming',
        'Contentstack authentication': 'enable',
        'Add environment variables': ['Skip adding environment variables'],
      },
    });

    await creator.create(request({ branch: undefined, resMode: undefined }));

    expect(asked).toEqual([
      'Choose a branch',
      'Framework preset',
      'Build command',
      'Output directory',
      'Response mode',
      'Contentstack authentication',
      'Add environment variables',
    ]);
    expect(calls).toEqual([
      'project {"org":"org1","project":"proj1"}',
      'branches {"org":"org1","provider":"ExternalGitProvider","repoName":"acme/shop","projectUid":"proj1","limit":100,"skip":0}',
      'gitFramework {"org":"org1","provider":"ExternalGitProvider","repoName":"acme/shop","branchName":"main","projectUid":"proj1"}',
      'create',
      'latest {"org":"org1","project":"proj1","environment":"env9"}',
      'watch {"org":"org1","project":"proj1","environment":"env9","deployment":"dep1"}',
      'announce {"deployment":{"uid":"dep1","status":"LIVE"}}',
    ]);
    expect(created).toEqual([
      {
        org: 'org1',
        project: 'proj1',
        input: {
          name: 'staging',
          gitBranch: 'main',
          buildCommand: 'npm run build',
          outputDirectory: './.next',
          frameworkPreset: 'NEXTJS',
          environmentVariables: [],
          isStreamingEnabled: true,
          isContentstackAuthenticationEnabled: true,
        },
      },
    ]);
  });

  it('uploads the data dir without the config file and creates a FileUpload environment from the upload', async () => {
    const { creator, calls, created } = creatorUnderTest({ project: UPLOAD_PROJECT });

    await creator.create(request({ branch: undefined }));

    expect(calls.slice(0, 4)).toEqual([
      'project {"org":"org1","project":"proj1"}',
      'upload {"scope":{"org":"org1","project":"proj1"},"dataDir":"/work/site","excluded":["/work/site/.cs-launch.json"]}',
      'fileFramework {"org":"org1","uploadUid":"upl1"}',
      'create',
    ]);
    expect(created).toEqual([
      {
        org: 'org1',
        project: 'proj1',
        input: {
          name: 'staging',
          uploadUid: 'upl1',
          buildCommand: 'gatsby build',
          outputDirectory: './public',
          frameworkPreset: 'GATSBY',
          environmentVariables: [],
          isStreamingEnabled: false,
        },
      },
    ]);
  });

  it.each([
    [{ branch: 'develop' }, '--branch'],
    [{ branch: undefined, autoDeploy: 'enable' as const }, '--auto-deploy'],
  ])('warns that %p does not apply to a FileUpload project, before uploading, and creates without it', async (fields, flag) => {
    const { creator, calls, lines, created } = creatorUnderTest({ project: UPLOAD_PROJECT });

    await creator.create(request(fields));

    expect(lines[0]).toBe(`warn: ${flag} is not supported for FileUpload projects.`);
    expect(calls[1]).toMatch(/^upload /);
    expect(created).toEqual([
      expect.objectContaining({
        input: expect.not.objectContaining({ gitBranch: expect.anything(), autoDeployOnPush: expect.anything() }),
      }),
    ]);
  });

  it.each([
    [{ name: undefined }, 'name'],
    [{ branch: undefined }, 'branch'],
  ])('refuses %p off a terminal naming the flag, before detecting or creating anything', async (fields, flag) => {
    const { creator, calls } = creatorUnderTest();

    const failure = await creator.create(request(fields)).catch((error: unknown) => error);

    expect(failure).toEqual(new MissingInputError(flag, { config: false }));
    expect(calls).toEqual(['project {"org":"org1","project":"proj1"}']);
  });

  it('asks in the pinned order on a terminal: name, branch, then the build settings', async () => {
    const { creator, calls, asked, created } = creatorUnderTest({
      isTTY: true,
      answers: {
        'Environment name': 'staging',
        'Choose a branch': 'develop',
        'Framework preset': 'NextJs',
        'Build command': 'npm run build',
        'Output directory': './.next',
        'Response mode': 'streaming',
        'Contentstack authentication': 'enable',
        'Add environment variables': ['Skip adding environment variables'],
      },
    });

    await creator.create(request({ name: undefined, branch: undefined, resMode: undefined }));

    expect(asked).toEqual([
      'Environment name',
      'Choose a branch',
      'Framework preset',
      'Build command',
      'Output directory',
      'Response mode',
      'Contentstack authentication',
      'Add environment variables',
    ]);
    expect(calls[1]).toBe(
      'branches {"org":"org1","provider":"GitHub","namespace":"octo-user","repoName":"octo-user/site","limit":100,"skip":0}',
    );
    expect(created).toEqual([
      expect.objectContaining({
        input: expect.objectContaining({ name: 'staging', gitBranch: 'develop', isStreamingEnabled: true }),
      }),
    ]);
  });

  it('asks the FileUpload name only after the folder has been uploaded', async () => {
    const { creator, calls, asked } = creatorUnderTest({
      project: UPLOAD_PROJECT,
      isTTY: true,
      answers: {
        'Environment name': 'staging',
        'Contentstack authentication': 'enable',
        'Add environment variables': ['Skip adding environment variables'],
      },
    });

    await creator.create(request({ name: undefined, branch: undefined, framework: 'GATSBY', buildCmd: 'b', outputDir: 'o' }));

    expect(calls[1]).toMatch(/^upload /);
    expect(asked).toEqual(['Environment name', 'Contentstack authentication', 'Add environment variables']);
  });

  it.each([
    [{ uid: 'proj1', projectType: 'GITPROVIDER' }],
    [{ uid: 'proj1', projectType: 'GITPROVIDER', repository: { username: 'octo-user' } }],
    [{ uid: 'proj1', projectType: 'GITPROVIDER', repository: { repositoryName: 'octo-user/site', username: ' ' } }],
  ])('reports a GitHub project %p without its repository as a malformed response, asking nothing', async (project) => {
    const { creator, asked, calls } = creatorUnderTest({ project, isTTY: true, answers: { 'Environment name': 'x' } });

    const failure = await creator.create(request({ branch: undefined })).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(LaunchApiError);
    expect((failure as Error).message).toBe(
      'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.',
    );
    expect(asked).toEqual([]);
    expect(calls).toEqual(['project {"org":"org1","project":"proj1"}']);
  });

  it('takes the provider as GitHub when the project does not name one', async () => {
    const { creator, calls } = creatorUnderTest({
      project: { uid: 'proj1', projectType: 'GITPROVIDER', repository: { repositoryName: 'octo-user/site', username: 'octo-user' } },
    });

    await creator.create(request());

    expect(calls[1]).toContain('"provider":"GitHub"');
  });

  it.each([[GITHUB_PROJECT], [UPLOAD_PROJECT]])(
    'treats a 404 from framework detection as nothing detected and builds from the flags (%p)',
    async (project) => {
      const detectFails = new LaunchApiError(404, []);
      const { creator, created } = creatorUnderTest({ project, detectFails });

      await creator.create(
        request({ branch: project === UPLOAD_PROJECT ? undefined : 'develop', framework: 'OTHER', outputDir: './out' }),
      );

      expect(created).toEqual([
        expect.objectContaining({ input: expect.objectContaining({ frameworkPreset: 'OTHER', outputDirectory: './out' }) }),
      ]);
    },
  );

  it('refuses off a terminal naming --framework when detection found nothing and no framework was given', async () => {
    const { creator, created } = creatorUnderTest({ detectFails: new LaunchApiError(404, []) });

    const failure = await creator.create(request()).catch((error: unknown) => error);

    expect(failure).toEqual(new MissingInputError('framework', { config: false }));
    expect(created).toEqual([]);
  });

  it('propagates any other detection failure', async () => {
    const detectFails = new LaunchApiError(500, []);
    const { creator, created } = creatorUnderTest({ detectFails });

    await expect(creator.create(request({ framework: 'OTHER' }))).rejects.toBe(detectFails);
    expect(created).toEqual([]);
  });

  it('reports a failed first deployment as a partial success naming the surviving environment, exit 1', async () => {
    const { creator, calls, lines } = creatorUnderTest({ outcome: { kind: 'failure', status: 'FAILED' } });

    const failure = await creator.create(request()).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DeploymentUnsuccessfulError);
    expect((failure as DeploymentUnsuccessfulError).exitCode).toBe(1);
    expect((failure as Error).message).toBe(
      'Deployment "dep1" failed. Environment "staging" was created.\n' +
        'To see the cause, run:\n  csdx launch:logs:get --org org1 --project proj1 --env env9 --deployment dep1',
    );
    expect(lines).toContain('\u2714 Environment created successfully.');
    expect(calls.some((call) => call.startsWith('announce'))).toBe(false);
  });

  it('words a wait that ran out with the status and deployments:get', async () => {
    const { creator } = creatorUnderTest({ outcome: { kind: 'timed-out', status: 'DEPLOYING' } });

    await expect(creator.create(request())).rejects.toThrow(
      new DeploymentUnsuccessfulError(
        'Deployment "dep1" is still deploying after 20 minutes. Environment "staging" was created.\n' +
          'To check its status, run:\n  csdx launch:deployments:get --org org1 --project proj1 --env env9 --deployment dep1',
      ),
    );
  });

  it('looks for the first deployment again, after the poll delay, when it is not listed yet', async () => {
    const { creator, calls, slept } = creatorUnderTest({ deploymentAfterLooks: 2 });

    await creator.create(request());

    expect(calls.filter((call) => call.startsWith('latest'))).toHaveLength(3);
    expect(slept).toEqual([250, 250]);
    expect(calls).toContain('watch {"org":"org1","project":"proj1","environment":"env9","deployment":"dep1"}');
  });

  it('reports a created environment with no deployment to follow after three looks, without naming a deployment', async () => {
    const { creator, calls, slept } = creatorUnderTest({ noDeployment: true });

    await expect(creator.create(request())).rejects.toThrow(
      new DeploymentUnsuccessfulError(
        'No deployment was found to follow. The environment "staging" (env9) was created.\n' +
          'To check, run:\n  csdx launch:deployments:list --org org1 --project proj1 --env env9',
      ),
    );
    expect(calls.filter((call) => call.startsWith('latest'))).toHaveLength(3);
    expect(slept).toEqual([250, 250]);
  });

  it.each([
    [{ latestFails: new Error('lookup refused') }, '', 'The deployment'],
    [{ watchFails: new Error('watch refused') }, ' --deployment dep1', 'Deployment "dep1"'],
  ])('words a failed step after the create the same partial-success way (%p)', async (fails, deployment, subject) => {
    const { creator } = creatorUnderTest(fails);

    const failure = await creator.create(request()).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DeploymentUnsuccessfulError);
    expect((failure as Error).message).toMatch(
      new RegExp(`^${subject} could not be followed to completion: \\w+ refused\\. `),
    );
    expect((failure as Error).message).toContain('The environment "staging" (env9) was created.');
    expect((failure as Error).message).toContain(
      `To check its status, run:\n  csdx launch:deployments:get --org org1 --project proj1 --env env9${deployment}`,
    );
  });

  it('propagates a refused create without saying the environment was created', async () => {
    const createFails = new LaunchApiError(409, [{ code: 'launch.ENVIRONMENT.DUPLICATE_NAME' }]);
    const { creator, lines, calls } = creatorUnderTest({ createFails });

    await expect(creator.create(request())).rejects.toBe(createFails);
    expect(lines).not.toContain('\u2714 Environment created successfully.');
    expect(calls[calls.length - 1]).toBe('create');
  });

  it('names the environment by the name it asked for when the create response carries none', async () => {
    const { creator } = creatorUnderTest({
      createdEnvironment: { uid: 'env9' },
      outcome: { kind: 'failure', status: 'FAILED' },
    });

    await expect(creator.create(request({ name: 'pre-release' }))).rejects.toThrow(
      'Environment "pre-release" was created.',
    );
  });

  describe('with --secret', () => {
    function intake(options: { piped?: string | Promise<string>; files?: Record<string, string> } = {}) {
      const stdinReads: number[] = [];
      const closed: number[] = [];
      const io: SecretIntakeIo = {
        secrets: {
          readStdin: async () => {
            stdinReads.push(1);
            return options.piped ?? '';
          },
          closeStdin: () => {
            closed.push(1);
          },
          stdinTimeoutMs: 20,
        },
        variables: {
          readFile: async (path: string) => {
            if (!(path in (options.files ?? {}))) {
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
            }

            return (options.files ?? {})[path];
          },
          exists: () => false,
          readStdin: async () => {
            throw new Error('the base stdin must not be read');
          },
        },
      };

      return { io, stdinReads, closed };
    }

    it('reads the one piped value before the project is looked up, and creates the environment with it as a secret', async () => {
      const value = gluedValue();
      const { io, stdinReads } = intake({ piped: `${value}\n` });
      const { creator, calls, created } = creatorUnderTest({ io });

      await creator.create(request({ csAuth: 'disable', secrets: ['A'] }));

      expect(calls[0]).toBe('project {"org":"org1","project":"proj1"}');
      expect(stdinReads).toEqual([1]);
      expect(created[0]).toMatchObject({
        input: { environmentVariables: [], secrets: [{ key: 'A', value }] },
      });
    });

    it('ends with the timeout error, closing stdin, before any project lookup, upload or create', async () => {
      const { io, closed } = intake({ piped: new Promise<string>(() => undefined) });
      const { creator, calls } = creatorUnderTest({ io, project: UPLOAD_PROJECT });

      const error: unknown = await creator.create(request({ secrets: ['A'] })).catch((failure: unknown) => failure);

      expect(error).toBeInstanceOf(SecretInputTimeoutError);
      expect((error as Error).message).toContain('csdx launch:env:create <same flags> --secret <KEY>');
      expect((error as Error).message).not.toContain('launch:secrets');
      expect(closed).toEqual([1]);
      expect(calls).toEqual([]);
    });

    it('refuses an empty piped value before any request', async () => {
      const { io } = intake({ piped: '\n' });
      const { creator, calls } = creatorUnderTest({ io });

      await expect(creator.create(request({ secrets: ['A'] }))).rejects.toThrow(emptyValueError('A').message);
      expect(calls).toEqual([]);
    });

    it('refuses more than one secret without a terminal before reading stdin or sending anything', async () => {
      const { io, stdinReads } = intake({ piped: gluedValue() });
      const { creator, calls } = creatorUnderTest({ io });

      await expect(creator.create(request({ secrets: ['A', 'B'] }))).rejects.toThrow(
        SECRETS_WITHOUT_TERMINAL_MESSAGE,
      );
      expect(stdinReads).toEqual([]);
      expect(calls).toEqual([]);
    });

    it('refuses a secret that is also a key of the --dotenv file before any request, reading no stdin', async () => {
      const { io, stdinReads } = intake({ piped: gluedValue(), files: { 'staging.env': 'A=1\n' } });
      const { creator, calls } = creatorUnderTest({ io });

      const failure = await creator
        .create(request({ secrets: ['A'], envFiles: ['staging.env'] }))
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(UsageError);
      expect((failure as Error).message).toBe(secretOverlapError('A', '--dotenv').message);
      expect(stdinReads).toEqual([]);
      expect(calls).toEqual([]);
    });

    it('sends the dotenv keys as variables and the secret apart, asking the masked prompt after the build settings', async () => {
      const value = gluedValue();
      const { io, stdinReads } = intake({ files: { 'staging.env': 'API_URL=from-file\n' } });
      const { creator, asked, created } = creatorUnderTest({
        io,
        isTTY: true,
        answers: {
          'Build command': 'npm run build',
          'Output directory': './.next',
          'Framework preset': 'NextJs',
          'Contentstack authentication': 'enable',
          'Value for A': value,
        },
      });

      await creator.create(request({ secrets: ['A'], envFiles: ['staging.env'], resMode: 'buffered' }));

      expect(asked[asked.length - 1]).toBe('Value for A');
      expect(asked).not.toContain('Add environment variables');
      expect(stdinReads).toEqual([]);
      expect(created[0]).toMatchObject({
        input: { environmentVariables: [{ key: 'API_URL', value: 'from-file' }], secrets: [{ key: 'A', value }] },
      });
    });

    it('sends the same request as before when no secret is passed, reading no stdin', async () => {
      const { io, stdinReads } = intake({ piped: gluedValue() });
      const { creator, created } = creatorUnderTest({ io });

      await creator.create(request({ csAuth: 'disable' }));

      expect(stdinReads).toEqual([]);
      expect(created[0]).toEqual({
        org: 'org1',
        project: 'proj1',
        input: expect.not.objectContaining({ secrets: expect.anything() }),
      });
    });
  });
});
