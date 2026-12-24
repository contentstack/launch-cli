import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { authHandler, configHandler } from '@contentstack/cli-utilities';
import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import nock from 'nock';
import open from 'open';

import { terminalUx } from '../../src/core/terminal-ux';
import * as watcher from '../../src/deployments/deployment.watcher';
import { DEFAULT_SECRET_IO } from '../../src/secrets/secret.value';
import { DEFAULT_VARIABLE_IO } from '../../src/variables/variable.io';
import { gluedValue } from '../support/glued-value';
import { keyEqualsValue } from '../support/key-value';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';
import { projectOwnership } from '../support/project-ownership';
import { CTRL_C, answerPrompts, onTerminal } from '../support/terminal';

import projectFixture from '../fixtures/project-get.json';

jest.mock('open', () => jest.fn().mockResolvedValue(undefined));
jest.mock('../../src/core/browser', () => jest.requireActual('../support/browser'));

const realWatchTiming = watcher.defaultWatchTiming;

const LAUNCH_HUB_URL = 'https://launch-api.integration.test';
const ORG_UID = 'blt4d9e2a7c1f6b3085';
const PROJECT_UID = 'a1b2c3d4e5f60718293a4b5c';
const ENV_UID = 'd4e5f60718293a4b5c6d7e8f';
const DEPLOYMENT_UID = 'f60718293a4b5c6d7e8f9012';
const ENV_PATH = `/manage/projects/${PROJECT_UID}/environments`;
const DATA_DIR = tmpdir();

const CONFIG: Record<string, unknown> = {
  authorisationType: 'BASIC',
  authtoken: 'test-authtoken',
  email: 'cli-user@example.test',
  region: {
    name: 'integration',
    cma: 'https://cma.integration.test',
    cda: 'https://cda.integration.test',
    uiHost: 'https://app.integration.test',
    launchHubUrl: LAUNCH_HUB_URL,
  },
};

const GITHUB_ARGS = [
  'launch:env:create',
  '--org',
  ORG_UID,
  '--project',
  PROJECT_UID,
  '--name',
  'production',
  '--branch',
  'main',
  '--framework',
  'Other',
  '--build-cmd',
  'eleventy',
  '--output-dir',
  './_site',
  '--res-mode',
  'buffered',
  '--data-dir',
  DATA_DIR,
];

const WITHOUT_BRANCH = GITHUB_ARGS.filter((arg, index) => arg !== '--branch' && GITHUB_ARGS[index - 1] !== '--branch');
const FULLY_FLAGGED = [...GITHUB_ARGS, '--cs-auth', 'enable', '--server-cmd', 'serve'];
const SECRET_CODES = 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS';

let config: Interfaces.Config;
let onWire: string[];
let restoreStdin: (() => void) | undefined;

function pipedStdin(stream: Readable): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin');

  Object.defineProperty(process, 'stdin', { value: stream, configurable: true });

  return () => {
    Object.defineProperty(process, 'stdin', original as PropertyDescriptor);
  };
}

function pipe(text: string): void {
  restoreStdin = pipedStdin(Readable.from([text]));
}

function stdinThatRecordsReads(): string[] {
  const reads: string[] = [];

  restoreStdin = pipedStdin(
    new Readable({
      read() {
        reads.push('read');
        this.push(null);
      },
    }),
  );

  return reads;
}

function withDataDir(args: string[], directory: string): string[] {
  return [...args.slice(0, -1), directory];
}

function filesIn(directory: string): string {
  return readdirSync(directory)
    .map((name) => readFileSync(join(directory, name), 'utf8'))
    .join('\n');
}

function hub(): nock.Scope {
  return nock(LAUNCH_HUB_URL).matchHeader('x-organization-uid', ORG_UID).matchHeader('x-project-uid', PROJECT_UID);
}

function stubCreate(sent: unknown[]): void {
  projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
  hub().get(`/manage/projects/${PROJECT_UID}`).reply(200, projectFixture);
  nock(LAUNCH_HUB_URL)
    .matchHeader('x-organization-uid', ORG_UID)
    .get('/manage/projects/framework')
    .query(true)
    .reply(200, { framework: 'OTHER', buildCommand: 'npx @11ty/eleventy', outputDirectory: './_site' });
  hub()
    .post(ENV_PATH, (body: unknown) => {
      sent.push(body);
      return true;
    })
    .reply(201, { environment: { uid: ENV_UID, name: 'production' } });
}

function stubFollowUp(status: string, deploymentUrl = 'production.example.test'): void {
  hub()
    .get(`${ENV_PATH}/${ENV_UID}/deployments`)
    .query({ limit: 1, skip: 0 })
    .reply(200, { pagination: { count: 1, limit: 1, skip: null }, deployments: [{ uid: DEPLOYMENT_UID, status: 'QUEUED' }] });
  hub()
    .get(`${ENV_PATH}/${ENV_UID}/deployments/${DEPLOYMENT_UID}`)
    .reply(200, { deployment: { uid: DEPLOYMENT_UID, status, deploymentUrl } });
  hub()
    .get(`/logs/projects/${PROJECT_UID}/environments/${ENV_UID}/deployments/${DEPLOYMENT_UID}/logs/deployment-logs`)
    .query(true)
    .reply(200, { deploymentLogs: [] });
}

describe('integration: launch:env:create on the wire', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
    nock.disableNetConnect();
  });

  beforeEach(() => {
    process.exitCode = 0;
    onWire = [];
    nock.emitter.on('no match', (request: { method?: string; path?: string }) => {
      onWire.push(`${request.method ?? 'UNKNOWN'} ${request.path ?? ''}`);
    });
    routeConsoleLogToStdout();
    jest.spyOn(configHandler, 'get').mockImplementation((key: string) => CONFIG[key]);
    jest.spyOn(authHandler, 'compareOAuthExpiry').mockResolvedValue(undefined);
    jest.spyOn(watcher, 'defaultWatchTiming').mockImplementation(() => ({
      ...realWatchTiming(),
      logSettleMs: 0,
      sleep: async () => undefined,
    }));
  });

  afterEach(() => {
    process.exitCode = 0;
    restoreStdin?.();
    restoreStdin = undefined;
    nock.emitter.removeAllListeners('no match');
    nock.cleanAll();
  });

  afterAll(() => {
    nock.enableNetConnect();
    nock.restore();
  });

  it('creates a GitHub environment and follows its first deployment, without a terminal or a closing read', async () => {
    const sent: unknown[] = [];
    stubCreate(sent);
    stubFollowUp('LIVE');

    const { error, stdout } = await runCommand(GITHUB_ARGS, config);

    expect(error).toBeUndefined();
    expect(sent).toEqual([
      {
        name: 'production',
        gitBranch: 'main',
        buildCommand: 'eleventy',
        outputDirectory: './_site',
        frameworkPreset: 'OTHER',
        environmentVariables: [],
        isStreamingEnabled: false,
      },
    ]);
    expect(stdout).toContain('✔ Environment created successfully.');
    expect(stdout).toContain('✔ Deployment is live.\nDeployment URL: https://production.example.test');
    expect(stdout).not.toContain('│');
    expect(onWire).toEqual([]);
  });

  it('exits 2 naming a --dotenv folder on a FileUpload project before anything is uploaded or created', async () => {
    const site = mkdtempSync(join(tmpdir(), 'launch-env-create-'));
    const folder = mkdtempSync(join(site, 'vars-'));
    const sent: unknown[] = [];
    writeFileSync(join(site, 'index.html'), randomBytes(4096));
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
    hub()
      .get(`/manage/projects/${PROJECT_UID}`)
      .reply(200, { project: { ...projectFixture.project, projectType: 'FILEUPLOAD' } });
    const signed = hub().get(`${ENV_PATH}/upload/signed_url`).query({}).reply(200, {});
    const create = hub()
      .post(ENV_PATH, (body: unknown) => {
        sent.push(body);
        return true;
      })
      .reply(201, { environment: { uid: ENV_UID, name: 'production' } });

    const { error, stderr } = await runCommand(
      [...withDataDir(GITHUB_ARGS, site), '--dotenv', folder],
      config,
    );
    rmSync(site, { recursive: true, force: true });

    expect(error?.oclif?.exit).toBe(2);
    expect(stderr).toBe(`error: --dotenv ${folder} is a folder. Pass the path to a dotenv file.\n`);
    expect(signed.isDone()).toBe(false);
    expect(create.isDone()).toBe(false);
    expect(sent).toEqual([]);
    expect(onWire).toEqual([]);
  });

  it('reads the --dotenv file once, so a file that can be read only once still supplies its variables', async () => {
    const file = join(DATA_DIR, `env-create-${randomBytes(4).toString('hex')}.env`);
    writeFileSync(file, 'API_URL=from-file\nFROM_FILE=1\n');
    const readFile = DEFAULT_VARIABLE_IO.readFile;
    const reads: string[] = [];
    jest.spyOn(DEFAULT_VARIABLE_IO, 'readFile').mockImplementation(async (path) => {
      reads.push(path);
      return reads.length === 1 ? readFile(path) : '';
    });
    const sent: unknown[] = [];
    stubCreate(sent);
    stubFollowUp('LIVE');

    const { error } = await runCommand([...GITHUB_ARGS, '--dotenv', file], config);
    rmSync(file, { force: true });

    expect(error).toBeUndefined();
    expect(reads).toEqual([file]);
    expect(sent).toEqual([
      expect.objectContaining({
        environmentVariables: [
          { key: 'API_URL', value: 'from-file' },
          { key: 'FROM_FILE', value: '1' },
        ],
      }),
    ]);
  });

  it('hands over the deployment url in a warning when the browser cannot be opened after the deployment is live', async () => {
    (open as unknown as jest.Mock).mockRejectedValueOnce(new Error('spawn xdg-open ENOENT'));
    stubCreate([]);
    stubFollowUp('LIVE');

    const { error, stdout } = await runCommand(GITHUB_ARGS, config);

    expect(error).toBeUndefined();
    expect(open).toHaveBeenCalledWith('https://production.example.test');
    expect(stdout).toContain(
      'Deployment URL: https://production.example.test\nwarn: Could not open a browser. Open this URL: https://production.example.test\n',
    );
    expect(onWire).toEqual([]);
  });

  it('prints the Deployment URL but not the live confirmation when the deployment ends as DEPLOYED', async () => {
    stubCreate([]);
    stubFollowUp('DEPLOYED');

    const { error, stdout } = await runCommand(GITHUB_ARGS, config);

    expect(error).toBeUndefined();
    expect(stdout).toContain('Deployment URL: https://production.example.test');
    expect(stdout).not.toContain('Deployment is live');
    expect(onWire).toEqual([]);
  });

  it('confirms the deployment is live, and prints no url line, when no site url is known', async () => {
    stubCreate([]);
    stubFollowUp('LIVE', '');

    const { error, stdout } = await runCommand(GITHUB_ARGS, config);

    expect(error).toBeUndefined();
    expect(stdout).toContain('✔ Deployment is live.');
    expect(stdout).not.toContain('Deployment URL');
    expect(onWire).toEqual([]);
  });

  describe('picking variable sources at the prompt', () => {
    const STACK_TOKEN = randomBytes(16).toString('hex');
    const WITH_AUTH = [...GITHUB_ARGS, '--cs-auth', 'enable', '--server-cmd', 'serve'];

    function stubStackPickers(): nock.Scope[] {
      const cma = nock('https://cma.integration.test');

      return [
        cma
          .get('/v3/stacks')
          .matchHeader('organization_uid', ORG_UID)
          .query({ limit: '100', skip: '0', query: JSON.stringify({ org_uid: ORG_UID }) })
          .reply(200, { stacks: [{ name: 'Shop', api_key: 'blt9stackkey' }] }),
        cma
          .get('/v3/stacks')
          .matchHeader('organization_uid', ORG_UID)
          .query({ limit: '100', skip: '1', query: JSON.stringify({ org_uid: ORG_UID }) })
          .reply(200, { stacks: [] }),
        cma
          .get('/v3/stacks/delivery_tokens')
          .query({ limit: '100', skip: '0' })
          .matchHeader('api_key', 'blt9stackkey')
          .reply(200, {
            tokens: [{ name: 'prod-token', token: STACK_TOKEN, scope: [{ environments: [{ name: 'staging' }] }] }],
          }),
        cma
          .get('/v3/stacks/delivery_tokens')
          .query({ limit: '100', skip: '1' })
          .matchHeader('api_key', 'blt9stackkey')
          .reply(200, { tokens: [] }),
        nock(LAUNCH_HUB_URL)
          .matchHeader('x-organization-uid', ORG_UID)
          .get('/manage/cms/environment-variables')
          .reply(200, [
            { keyName: 'CONTENTSTACK_API_HOST', key: 'CONTENTSTACK_API_HOST', value: 'api.integration.test' },
            { keyName: 'CONTENTSTACK_API_KEY', key: 'CONTENTSTACK_API_KEY' },
          ]),
      ];
    }

    it('merges a dotenv file and typed pairs in that order, the typed pair winning', async () => {
      const file = join(DATA_DIR, `env-create-${randomBytes(4).toString('hex')}.env`);
      writeFileSync(file, 'API_URL=from-file\nFROM_FILE=1\n');
      const prompts = answerPrompts({
        'Add environment variables': ['Import variables from a dotenv file', 'Manually add custom variables'],
        'Path to the dotenv file': file,
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'API_URL=typed DEBUG=true',
      });
      const sent: { environmentVariables?: unknown }[] = [];
      stubCreate(sent);
      stubFollowUp('LIVE');

      const { error, stdout } = await onTerminal(() => runCommand(WITH_AUTH, config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual([
        'Add environment variables',
        'Path to the dotenv file',
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")',
      ]);
      expect(sent[0].environmentVariables).toEqual([
        { key: 'API_URL', value: 'typed' },
        { key: 'FROM_FILE', value: '1' },
        { key: 'DEBUG', value: 'true' },
      ]);
      expect(stdout).toContain('3 variables ready to set');
      expect(stdout).not.toContain('from-file');
      expect(onWire).toEqual([]);
    });

    it('merges all three sources, stack first, then the file, then the typed pairs, without printing the token', async () => {
      const file = join(DATA_DIR, `env-create-${randomBytes(4).toString('hex')}.env`);
      writeFileSync(file, 'CONTENTSTACK_ENVIRONMENT=from-file\nFROM_FILE=1\n');
      const prompts = answerPrompts({
        'Add environment variables': [
          'Import variables from a stack',
          'Import variables from a dotenv file',
          'Manually add custom variables',
        ],
        Stack: '0',
        'Delivery token': '0',
        'Path to the dotenv file': file,
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'FROM_FILE=typed EXTRA=1',
      });
      const sent: { environmentVariables?: unknown }[] = [];
      stubCreate(sent);
      const lookups = stubStackPickers();
      stubFollowUp('LIVE');

      const { error, stdout } = await onTerminal(() => runCommand(WITH_AUTH, config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual([
        'Add environment variables',
        'Stack',
        'Delivery token',
        'Path to the dotenv file',
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")',
      ]);
      expect(lookups.every((scope) => scope.isDone())).toBe(true);
      expect(sent[0].environmentVariables).toEqual([
        { key: 'CONTENTSTACK_API_HOST', value: 'api.integration.test' },
        { key: 'CONTENTSTACK_API_KEY', value: 'blt9stackkey' },
        { key: 'CONTENTSTACK_DELIVERY_TOKEN', value: STACK_TOKEN },
        { key: 'CONTENTSTACK_ENVIRONMENT', value: 'from-file' },
        { key: 'FROM_FILE', value: 'typed' },
        { key: 'EXTRA', value: '1' },
      ]);
      expect(stdout).toContain('6 variables ready to set');
      expect(stdout).not.toContain(STACK_TOKEN);
      expect(onWire).toEqual([]);
    });

    it('creates with no variables when Skip is chosen', async () => {
      answerPrompts({ 'Add environment variables': ['Skip adding environment variables'] });
      const sent: { environmentVariables?: unknown }[] = [];
      stubCreate(sent);
      stubFollowUp('LIVE');

      const { error } = await onTerminal(() => runCommand(WITH_AUTH, config));

      expect(error).toBeUndefined();
      expect(sent[0].environmentVariables).toEqual([]);
    });

    it('creates with no variables when Enter is pressed with nothing selected', async () => {
      const prompts = answerPrompts({ 'Add environment variables': [] });
      const sent: { environmentVariables?: unknown }[] = [];
      stubCreate(sent);
      stubFollowUp('LIVE');

      const { error, stdout } = await onTerminal(() => runCommand(WITH_AUTH, config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual(['Add environment variables']);
      expect(stdout).toContain('Skipped adding environment variables.');
      expect(sent[0].environmentVariables).toEqual([]);
    });

    it('T21 offers Add secrets (write-only), asks for the keys and then each value masked, and sends them as secrets', async () => {
      const value = gluedValue();
      const prompts = answerPrompts({
        'Add environment variables': ['Add secrets (write-only)'],
        'Enter secret key names only, separated by spaces, no values (e.g. KEY1 KEY2)': 'A',
        'Value for A': value,
      });
      const sent: { environmentVariables?: unknown; secrets?: unknown }[] = [];
      stubCreate(sent);
      stubFollowUp('LIVE');

      const { error, stdout } = await onTerminal(() => runCommand(WITH_AUTH, config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual([
        'Add environment variables',
        'Enter secret key names only, separated by spaces, no values (e.g. KEY1 KEY2)',
        'Value for A',
      ]);
      expect((prompts.payloads[0].choices as { name: string }[]).map((choice) => choice.name)).toContain(
        'Add secrets (write-only)',
      );
      expect(prompts.payloads[2]).toMatchObject({ type: 'password' });
      expect(sent[0].secrets).toEqual([{ key: 'A', value }]);
      expect(sent[0].environmentVariables).toEqual([]);
      expect(stdout).not.toContain(value);
      expect(onWire).toEqual([]);
    });

    it('refuses Skip combined with another source before creating anything', async () => {
      answerPrompts({ 'Add environment variables': ['Skip adding environment variables', 'Manually add custom variables'] });
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error } = await onTerminal(() => runCommand(WITH_AUTH, config));

      expect(error?.message).toContain('"Skip adding environment variables" can\'t be combined with other options.');
      expect(sent).toEqual([]);
    });
  });

  it('exits 1 naming the surviving environment when the first deployment fails', async () => {
    stubCreate([]);
    stubFollowUp('FAILED');

    const { error, stdout } = await runCommand(GITHUB_ARGS, config);

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toContain('✔ Environment created successfully.');
    expect(error?.message).toContain(
      'Environment "production" was created.\n' +
        `To see the cause, run:\n  csdx launch:logs:get --org ${ORG_UID} --project ${PROJECT_UID} --env ${ENV_UID}`,
    );
  });

  it.each([
    [
      'launch.GIT_PROVIDER.NOT_FOUND',
      'External git provider not found.',
      'Git provider connection not found. Reconnect the Git provider app in the Launch UI, then try again.',
    ],
    [
      'launch.GIT_PROVIDER.FORBIDDEN',
      'Access to git provider is forbidden.',
      'Git provider connection could not be used. Check it in the Launch UI, then try again.',
    ],
  ])('prints one sentence for %s when the branch list is refused, and creates nothing', async (code, apiText, sentence) => {
    const sent: unknown[] = [];
    stubCreate(sent);
    const branches = nock(LAUNCH_HUB_URL)
      .matchHeader('x-organization-uid', ORG_UID)
      .get('/manage/git-branches')
      .query(true)
      .reply(404, { errors: [{ code, message: apiText }], status: 404 });

    const { error, stderr } = await onTerminal(() => runCommand(WITHOUT_BRANCH, config));

    expect(branches.isDone()).toBe(true);
    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe(sentence);
    expect(stderr).toBe(`error: ${sentence}\n`);
    expect(stderr).not.toContain('launch.GIT_PROVIDER');
    expect(sent).toEqual([]);
  });

  it.each([
    ['launch.GIT_PROVIDER.NOT_FOUND', 'Git provider connection not found. Reconnect the Git provider app in the Launch UI, then try again.'],
    ['launch.GIT_PROVIDER.SOMETHING', 'Git provider connection could not be used. Check it in the Launch UI, then try again.'],
  ])('prints one sentence for the message-only %s when the branch list is refused', async (code, sentence) => {
    const sent: unknown[] = [];
    stubCreate(sent);
    const branches = nock(LAUNCH_HUB_URL)
      .matchHeader('x-organization-uid', ORG_UID)
      .get('/manage/git-branches')
      .query(true)
      .reply(404, { errors: [{ message: code }], status: 404 });

    const { error, stderr } = await onTerminal(() => runCommand(WITHOUT_BRANCH, config));

    expect(branches.isDone()).toBe(true);
    expect(error?.oclif?.exit).toBe(1);
    expect(stderr).toBe(`error: ${sentence}\n`);
    expect(stderr).not.toContain('launch.GIT_PROVIDER');
    expect(sent).toEqual([]);
  });

  it.each([
    ['launch.GIT_PROVIDER.NOT_FOUND', 'Git provider connection not found. Reconnect the Git provider app in the Launch UI, then try again.'],
    ['launch.GIT_PROVIDER.SOMETHING', 'Git provider connection could not be used. Check it in the Launch UI, then try again.'],
  ])('prints one sentence for the message-only %s when the create itself is refused', async (code, sentence) => {
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
    hub().get(`/manage/projects/${PROJECT_UID}`).reply(200, projectFixture);
    nock(LAUNCH_HUB_URL)
      .matchHeader('x-organization-uid', ORG_UID)
      .get('/manage/projects/framework')
      .query(true)
      .reply(200, { framework: 'OTHER', buildCommand: 'npx @11ty/eleventy', outputDirectory: './_site' });
    const create = hub().post(ENV_PATH).reply(404, { errors: [{ message: code }] });

    const { error, stderr } = await runCommand(GITHUB_ARGS, config);

    expect(create.isDone()).toBe(true);
    expect(error?.oclif?.exit).toBe(1);
    expect(stderr).toBe(`error: ${sentence}\n`);
  });

  it('prints the not-found sentence when the create itself is refused for the Git provider', async () => {
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
    hub().get(`/manage/projects/${PROJECT_UID}`).reply(200, projectFixture);
    nock(LAUNCH_HUB_URL)
      .matchHeader('x-organization-uid', ORG_UID)
      .get('/manage/projects/framework')
      .query(true)
      .reply(200, { framework: 'OTHER', buildCommand: 'npx @11ty/eleventy', outputDirectory: './_site' });
    const create = hub()
      .post(ENV_PATH)
      .reply(404, { errors: [{ code: 'launch.GIT_PROVIDER.NOT_FOUND', message: 'External git provider not found.' }] });

    const { error, stderr } = await runCommand(GITHUB_ARGS, config);

    expect(create.isDone()).toBe(true);
    expect(error?.oclif?.exit).toBe(1);
    expect(stderr).toBe(
      'error: Git provider connection not found. Reconnect the Git provider app in the Launch UI, then try again.\n',
    );
  });

  describe('with --secret', () => {
    function nothingWasCreated(sent: unknown[]): void {
      const pending = nock.pendingMocks();

      expect(sent).toEqual([]);
      expect(onWire).toEqual([]);
      expect(pending.some((mock) => mock.startsWith('POST ') && mock.endsWith(ENV_PATH))).toBe(true);
      expect(pending.some((mock) => mock.includes('/manage/projects/framework'))).toBe(true);
    }

    it('T1 asks a masked prompt per secret on a terminal and sends both in secrets next to the variables, printing neither', async () => {
      const [valueA, valueB] = [gluedValue(), gluedValue()];
      const prompts = answerPrompts({ 'Value for A (1/2)': valueA, 'Value for B (2/2)': valueB });
      const sent: unknown[] = [];
      stubCreate(sent);
      stubFollowUp('LIVE');

      const { error, stdout, stderr } = await onTerminal(() =>
        runCommand([...FULLY_FLAGGED, '--secret', 'A', '--secret', 'B'], config),
      );

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual(['Value for A (1/2)', 'Value for B (2/2)']);
      expect(prompts.payloads.map((payload) => payload.type)).toEqual(['password', 'password']);
      expect(sent).toEqual([
        expect.objectContaining({
          environmentVariables: [],
          secrets: [
            { key: 'A', value: valueA },
            { key: 'B', value: valueB },
          ],
        }),
      ]);
      expect(stdout).toContain('✔ Environment created successfully.');
      expect(stdout).toContain('✔ 2 secrets (A, B) ready to set');
      expect(onWire).toEqual([]);
      expect(`${stdout}${stderr}`).not.toContain(valueA);
      expect(`${stdout}${stderr}`).not.toContain(valueB);
    });

    it('T1 takes --secret A,B as the same two keys', async () => {
      const prompts = answerPrompts({ 'Value for A (1/2)': gluedValue(), 'Value for B (2/2)': gluedValue() });
      const sent: { secrets?: { key: string }[] }[] = [];
      stubCreate(sent);
      stubFollowUp('LIVE');

      const { error } = await onTerminal(() => runCommand([...FULLY_FLAGGED, '--secret', 'A,B'], config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual(['Value for A (1/2)', 'Value for B (2/2)']);
      expect(sent[0].secrets?.map((secret) => secret.key)).toEqual(['A', 'B']);
    });

    it('T9 reads the one piped value without a terminal and asks nothing', async () => {
      const value = gluedValue();
      pipe(`${value}\n`);
      const sent: unknown[] = [];
      stubCreate(sent);
      stubFollowUp('LIVE');

      const { error, stdout, stderr } = await runCommand([...GITHUB_ARGS, '--secret', 'A'], config);

      expect(error).toBeUndefined();
      expect(terminalUx.inquire).not.toHaveBeenCalled();
      expect(sent).toEqual([expect.objectContaining({ environmentVariables: [], secrets: [{ key: 'A', value }] })]);
      expect(onWire).toEqual([]);
      expect(`${stdout}${stderr}`).not.toContain(value);
    });

    it('T6 sends every key of the dotenv file as a variable, never as a secret, and the piped value as the secret', async () => {
      const value = gluedValue();
      const file = join(DATA_DIR, `env-create-${randomBytes(4).toString('hex')}.env`);
      writeFileSync(file, 'API_URL=from-file\nFROM_FILE=1\n');
      pipe(value);
      const sent: unknown[] = [];
      stubCreate(sent);
      stubFollowUp('LIVE');

      const { error, stdout } = await runCommand([...GITHUB_ARGS, '--dotenv', file, '--secret', 'A'], config);

      expect(error).toBeUndefined();
      expect(sent).toEqual([
        expect.objectContaining({
          environmentVariables: [
            { key: 'API_URL', value: 'from-file' },
            { key: 'FROM_FILE', value: '1' },
          ],
          secrets: [{ key: 'A', value }],
        }),
      ]);
      expect(stdout).toMatch(/✔ 2 variables \(2 from [^)]+\) and 1 secret \(A\) ready to set/);
    });

    it('T7 refuses a key in both the dotenv file and --secret with exit 2 before any request, reading no stdin', async () => {
      const value = gluedValue();
      const file = join(DATA_DIR, `env-create-${randomBytes(4).toString('hex')}.env`);
      writeFileSync(file, `${keyEqualsValue('A', value)}\n`);
      const reads = stdinThatRecordsReads();
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error, stdout, stderr } = await runCommand([...GITHUB_ARGS, '--dotenv', file, '--secret', 'A'], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('A is given both in --dotenv and in --secret');
      expect(`${error?.message}${stdout}${stderr}`).not.toContain(value);
      expect(reads).toEqual([]);
      expect(terminalUx.inquire).not.toHaveBeenCalled();
      nothingWasCreated(sent);
    });

    it('T10 refuses a key and value joined by an equals sign on --secret with exit 2 saying it takes a key only, never echoing the value', async () => {
      const value = gluedValue();
      const reads = stdinThatRecordsReads();
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error, stdout, stderr } = await runCommand(
        [...GITHUB_ARGS, '--secret', keyEqualsValue('KEY', value)],
        config,
      );

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('--secret takes a key only');
      expect(`${error?.message}${error?.stack ?? ''}${stdout}${stderr}`).not.toContain(value);
      expect(reads).toEqual([]);
      nothingWasCreated(sent);
    });

    it('refuses a value given as its own argument after --secret KEY with exit 2, saving and printing it nowhere', async () => {
      const value = gluedValue();
      const reads = stdinThatRecordsReads();
      const sent: unknown[] = [];
      stubCreate(sent);
      const prompts = answerPrompts({});

      const { error, stdout, stderr } = await onTerminal(() =>
        runCommand([...GITHUB_ARGS, '--secret', 'STRIPE_KEY', value], config),
      );

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toBe('Run csdx launch:env:create --help to see its flags.');
      expect(`${error?.message}${error?.stack ?? ''}${stdout}${stderr}`).not.toContain(value);
      expect(`${error?.message}${stdout}${stderr}`).not.toContain('Value for');
      expect(prompts.messages).toEqual([]);
      expect(reads).toEqual([]);
      nothingWasCreated(sent);
    });

    it.each([
      ['an empty string', ['--secret', '""']],
      ['a whitespace string', ['--secret', '" "']],
      ['a trailing comma', ['--secret', 'A,']],
      ['an empty entry beside a key', ['--secret', 'A', '--secret', '""']],
    ])('refuses a blank --secret from %s with exit 2 before any request, instead of dropping it', async (_label, secretArgs) => {
      const reads = stdinThatRecordsReads();
      const sent: unknown[] = [];
      stubCreate(sent);
      const prompts = answerPrompts({});

      const { error, stdout, stderr } = await onTerminal(() => runCommand([...GITHUB_ARGS, ...secretArgs], config));

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('--secret cannot be blank');
      expect(stdout).not.toContain('ready to set');
      expect(`${stdout}${stderr}`).not.toContain('created successfully');
      expect(prompts.messages).toEqual([]);
      expect(reads).toEqual([]);
      nothingWasCreated(sent);
    });

    it('T10 refuses --secret KEY:value like KEY=value, echoing none of the value', async () => {
      const value = gluedValue();
      const reads = stdinThatRecordsReads();
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error, stdout, stderr } = await runCommand([...GITHUB_ARGS, '--secret', `KEY:${value}`], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('--secret takes a key only');
      expect(`${error?.message}${error?.stack ?? ''}${stdout}${stderr}`).not.toContain(value);
      expect(reads).toEqual([]);
      nothingWasCreated(sent);
    });

    it('creates from the piped --secret example as written, with only the placeholders filled in', async () => {
      const value = gluedValue();
      pipe(`${value}\n`);
      const sent: unknown[] = [];
      stubCreate(sent);
      stubFollowUp('LIVE');

      const { error } = await runCommand(
        [
          'launch:env:create',
          '--org',
          ORG_UID,
          '--project',
          PROJECT_UID,
          '--name',
          'staging',
          '--branch',
          'main',
          '--framework',
          'NextJs',
          '--secret',
          'STRIPE_KEY',
          '--data-dir',
          DATA_DIR,
        ],
        config,
      );

      expect(error).toBeUndefined();
      expect(sent).toEqual([expect.objectContaining({ name: 'staging', secrets: [{ key: 'STRIPE_KEY', value }] })]);
      expect(onWire).toEqual([]);
    });

    it('refuses a key in both --var and --secret with exit 2 before any request, never echoing the --var value', async () => {
      const value = gluedValue();
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error, stdout, stderr } = await runCommand(
        [...GITHUB_ARGS, '--var', keyEqualsValue('KEY', value), '--secret', 'KEY'],
        config,
      );

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('KEY is given both in --var and in --secret');
      expect(`${error?.message}${stdout}${stderr}`).not.toContain(value);
      nothingWasCreated(sent);
    });

    it('refuses the same key twice with exit 2 before any request', async () => {
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error } = await runCommand([...GITHUB_ARGS, '--secret', 'A', '--secret', 'A'], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('--secret A was given more than once');
      nothingWasCreated(sent);
    });

    it('T14 refuses an empty piped value with exit 2 and sends nothing', async () => {
      pipe('');
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error } = await runCommand([...GITHUB_ARGS, '--secret', 'A'], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toBe('The value for A is empty. A secret needs a non-empty value; nothing was changed.');
      nothingWasCreated(sent);
    });

    it('refuses a piped value with a line break with exit 2 and sends nothing, echoing neither line', async () => {
      const [first, second] = [gluedValue(), gluedValue()];
      pipe(`${first}\n${second}\n`);
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error, stdout, stderr } = await runCommand([...GITHUB_ARGS, '--secret', 'A'], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('The value for A has a line break.');
      expect(`${error?.message}${stdout}${stderr}`).not.toContain(first);
      expect(`${error?.message}${stdout}${stderr}`).not.toContain(second);
      nothingWasCreated(sent);
    });

    it('refuses more than one secret without a terminal, saying to create it first, reading no stdin', async () => {
      const reads = stdinThatRecordsReads();
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error } = await runCommand([...GITHUB_ARGS, '--secret', 'A,B'], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('Create it first with a single --secret');
      expect(error?.message).not.toContain('Create the environment first');
      expect(error?.message).toContain('then run csdx launch:variables:set --secret <KEY> for each remaining key.');
      expect(error?.message).not.toContain('launch:secrets');
      expect(reads).toEqual([]);
      nothingWasCreated(sent);
    });

    it('refuses --secret next to a bare --var KEY without a terminal, reading no stdin', async () => {
      const reads = stdinThatRecordsReads();
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error } = await runCommand([...GITHUB_ARGS, '--var', 'TOKEN', '--secret', 'A'], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('--var TOKEN and --secret A both read standard input');
      expect(reads).toEqual([]);
      nothingWasCreated(sent);
    });

    it.each([['.'], ['..']])('refuses the key %j with exit 2 before reading anything', async (key) => {
      const reads = stdinThatRecordsReads();
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error } = await runCommand([...GITHUB_ARGS, '--secret', key], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain(`"${key}" cannot be used as a secret key`);
      expect(reads).toEqual([]);
      nothingWasCreated(sent);
    });

    it('T18 exits 3 and creates nothing when Ctrl-C is pressed at the secret prompt', async () => {
      answerPrompts({ 'Value for A': CTRL_C });
      const sent: unknown[] = [];
      stubCreate(sent);

      const { error, stdout } = await onTerminal(() => runCommand([...FULLY_FLAGGED, '--secret', 'A'], config));

      expect(error?.oclif?.exit).toBe(3);
      expect(sent).toEqual([]);
      expect(stdout).not.toContain('✔ Environment created successfully.');
    });

    it.each([['NEXT_PUBLIC_API'], ['NUXT_PUBLIC_API'], ['VITE_API'], ['GATSBY_API'], ['PUBLIC_API']])(
      'T23 warns that %s is exposed to the client and still creates the environment',
      async (key) => {
        pipe(gluedValue());
        const sent: unknown[] = [];
        stubCreate(sent);
        stubFollowUp('LIVE');

        const { error, stdout } = await runCommand([...GITHUB_ARGS, '--secret', key], config);

        expect(error).toBeUndefined();
        expect(stdout).toContain(`Warning: ${key} starts with`);
        expect(stdout).toContain('inlined into client JavaScript at build time');
        expect(sent).toHaveLength(1);
      },
    );

    it.each([
      ['a key conflict', 409, `${SECRET_CODES}.KEY.CONFLICT`, 'A secret or a variable with that key already exists in this environment.'],
      ['a multi-line value', 400, `${SECRET_CODES}.VALUE.MULTILINE`, 'A secret value must be a single line.'],
      [
        'the variable count limit',
        400,
        'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.MAX_COUNT_REACHED',
        'This environment has reached its limit of 128 variables and secrets together.',
      ],
      [
        'the size limit',
        400,
        'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.BYTE_SIZE_LIMIT_REACHED',
        'The variables and secrets together are larger than the 14 KB Launch allows. Remove some of them or shorten their values.',
      ],
    ])('T27 words %s with the secrets wording and exits 1, printing no value', async (_label, status, code, message) => {
      const value = gluedValue();
      const workDir = mkdtempSync(join(tmpdir(), 'launch-env-create-'));
      pipe(value);
      projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
      hub().get(`/manage/projects/${PROJECT_UID}`).reply(200, projectFixture);
      nock(LAUNCH_HUB_URL)
        .matchHeader('x-organization-uid', ORG_UID)
        .get('/manage/projects/framework')
        .query(true)
        .reply(200, { framework: 'OTHER', buildCommand: 'npx @11ty/eleventy', outputDirectory: './_site' });
      hub()
        .post(ENV_PATH)
        .reply(status, { errors: [{ code, message: `bad value ${value}` }] });

      try {
        const { error, stdout, stderr } = await runCommand(
          withDataDir([...GITHUB_ARGS, '--secret', 'A'], workDir),
          config,
        );

        expect(error?.oclif?.exit).toBe(1);
        expect(error?.message).toBe(message);
        expect(`${error?.message}${error?.stack ?? ''}${stdout}${stderr}${filesIn(workDir)}`).not.toContain(value);
        expect(stdout).not.toContain('✔ Environment created successfully.');
      } finally {
        rmSync(workDir, { recursive: true, force: true });
      }
    });

    it('T27 shows REDACTED where the server echoes the value in a message the CLI has no wording for', async () => {
      const value = gluedValue();
      pipe(value);
      projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
      hub().get(`/manage/projects/${PROJECT_UID}`).reply(200, projectFixture);
      nock(LAUNCH_HUB_URL)
        .matchHeader('x-organization-uid', ORG_UID)
        .get('/manage/projects/framework')
        .query(true)
        .reply(200, { framework: 'OTHER', buildCommand: 'npx @11ty/eleventy', outputDirectory: './_site' });
      hub()
        .post(ENV_PATH)
        .reply(400, { errors: [{ code: 'launch.ENVIRONMENT.VALUE.INVALID', message: `value ${value} is not allowed` }] });

      const { error, stdout, stderr } = await runCommand([...GITHUB_ARGS, '--secret', 'A'], config);

      expect(error?.oclif?.exit).toBe(1);
      expect(error?.message).toBe('value •••••• is not allowed');
      expect(`${error?.message}${error?.stack ?? ''}${stdout}${stderr}`).not.toContain(value);
    });

    it('T19 ends with a clear error and sends nothing when standard input never ends', async () => {
      const original = DEFAULT_SECRET_IO.stdinTimeoutMs;
      restoreStdin = pipedStdin(new Readable({ read() {} }));
      DEFAULT_SECRET_IO.stdinTimeoutMs = 50;
      const sent: unknown[] = [];
      stubCreate(sent);

      try {
        const { error } = await runCommand([...GITHUB_ARGS, '--secret', 'A'], config);

        expect(error?.oclif?.exit).toBe(1);
        expect(error?.message).toContain('No value arrived on standard input');
        expect(error?.message).toContain('csdx launch:env:create <same flags> --secret <KEY>');
        expect(error?.message).not.toContain('launch:secrets');
        nothingWasCreated(sent);
      } finally {
        DEFAULT_SECRET_IO.stdinTimeoutMs = original;
      }
    });
  });
});
