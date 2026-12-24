import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';

import { authHandler, configHandler } from '@contentstack/cli-utilities';
import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import nock from 'nock';

import open from 'open';

import { DEPLOYMENT_LOG_LOOKBACK_MS } from '../../src/deployments/deployment.log-tail';
import * as watcher from '../../src/deployments/deployment.watcher';
import { terminalUx } from '../../src/core/terminal-ux';
import { DEFAULT_VARIABLE_IO } from '../../src/variables/variable.io';
import { gluedValue } from '../support/glued-value';
import { keyEqualsValue } from '../support/key-value';
import { CTRL_C, answerPrompts, onTerminal } from '../support/terminal';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';

// Random, so it zips past the 1 KB Launch's storage providers accept as the smallest upload.
const SITE_PAGE = `<h1>site</h1><!-- ${randomBytes(2048).toString('hex')} -->`;

jest.mock('open', () => jest.fn().mockResolvedValue(undefined));
jest.mock('../../src/core/browser', () => jest.requireActual('../support/browser'));

// Waiting is faked like the browser is: the real timing runs, but a wait returns at once and is recorded,
// so the six seconds create waits before opening the site neither slows the suite nor goes unasserted.
const realWatchTiming = watcher.defaultWatchTiming;
let slept: number[] = [];

const LAUNCH_HUB_URL = 'https://launch-api.integration.test';
const UPLOAD_HOST = 'https://uploads.integration.test';
const ORG_UID = `blt${randomBytes(8).toString('hex')}`;
const PROJECT_UID = randomBytes(12).toString('hex');
const ENVIRONMENT_UID = randomBytes(12).toString('hex');
const DEPLOYMENT_UID = randomBytes(12).toString('hex');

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

const CREATED_PROJECT = { uid: PROJECT_UID, name: 'My Site', projectType: 'GITPROVIDER' };

const S3_FORM_FIELD_KEYS = [
  'bucket',
  'X-Amz-Algorithm',
  'X-Amz-Credential',
  'X-Amz-Date',
  'X-Amz-Security-Token',
  'key',
  'Policy',
  'X-Amz-Signature',
];

function awsSignedUpload() {
  return {
    uploadUrl: `${UPLOAD_HOST}/bucket`,
    expiresIn: 600,
    uploadUid: 'upload-uid',
    method: 'POST',
    fields: S3_FORM_FIELD_KEYS.map((formFieldKey) => ({
      formFieldKey,
      formFieldValue: randomBytes(6).toString('hex'),
    })),
  };
}

function azureSignedUpload() {
  return {
    uploadUrl: `${UPLOAD_HOST}/bucket`,
    expiresIn: Date.now() + 600_000,
    uploadUid: 'upload-uid',
    method: 'PUT',
    headers: [
      { key: 'x-ms-blob-type', value: 'BlockBlob' },
      { key: 'Content-Type', value: 'application/zip' },
    ],
  };
}

function asSent(body: unknown): string {
  const text = String(body);

  return /^[0-9a-f]+$/.test(text) ? Buffer.from(text, 'hex').toString('binary') : text;
}

function carriesEveryFormField(signed: ReturnType<typeof awsSignedUpload>, body: unknown): boolean {
  const sent = asSent(body);

  return (
    signed.fields.every(
      ({ formFieldKey, formFieldValue }) =>
        sent.includes(`name="${formFieldKey}"\r\n\r\n${formFieldValue}\r\n`),
    ) && sent.includes('name="file"; filename="project.zip"')
  );
}

let config: Interfaces.Config;
let onWire: string[];
let dataDir: string;
let restoreStdin: (() => void) | undefined;

function pipedStdin(stream: Readable): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin');

  Object.defineProperty(process, 'stdin', { value: stream, configurable: true });

  return () => {
    Object.defineProperty(process, 'stdin', original as PropertyDescriptor);
  };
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

function hub(): nock.Scope {
  return nock(LAUNCH_HUB_URL).matchHeader('x-organization-uid', ORG_UID);
}

function recordWire(): void {
  onWire = [];
  nock.emitter.on('no match', (request: { method?: string; path?: string }) => {
    onWire.push(`${request.method ?? 'UNKNOWN'} ${request.path ?? ''}`);
  });
}

function gitFlags(): string[] {
  return [
    'launch:projects:create',
    '--org',
    ORG_UID,
    '--type',
    'GitHub',
    '--name',
    '"My Site"',
    '--env-name',
    'Default',
    '--branch',
    'main',
    '--framework',
    'NextJs',
    '--build-cmd',
    '"npm run build"',
    '--output-dir',
    '.next',
    '--res-mode',
    'buffered',
    '--cs-auth',
    'enable',
    '--data-dir',
    dataDir,
  ];
}

const MY_REPO = {
  id: '24567',
  name: 'my-repo',
  fullName: 'my-org/my-repo',
  url: 'https://github.com/my-org/my-repo',
  defaultBranch: 'main',
  updatedAt: '2026-06-20T10:00:00.000Z',
  isPrivate: false,
};

function stubConnection(namespaces: unknown[] = [{ name: 'my-org', type: 'User', provider: 'GitHub' }]): nock.Scope {
  return hub()
    .get('/manage/git-namespaces')
    .query({ limit: 100, skip: 0 })
    .reply(200, { pagination: { count: namespaces.length, limit: 100, skip: null }, namespaces });
}

function stubGitLookups(): void {
  stubConnection();
  hub()
    .get('/manage/git-repositories')
    .query({ provider: 'GitHub', namespace: 'my-org', search: 'my-repo', limit: 100, skip: 0 })
    .reply(200, { pagination: { count: 1, limit: 100, skip: null }, repositories: [MY_REPO] });

  hub()
    .get('/manage/projects/framework')
    .query({ provider: 'GitHub', repoName: 'my-org/my-repo', branchName: 'main', namespace: 'my-org' })
    .reply(200, { framework: 'NEXTJS', buildCommand: 'npm run build', outputDirectory: '.next' });
}

function stubFollowUp(status: string, deploymentLogs: unknown[] = []): nock.Scope {
  hub()
    .get(`/manage/projects/${PROJECT_UID}/environments`)
    .query({ limit: 1, skip: 0 })
    .reply(200, {
      pagination: { count: 1, limit: 1, skip: null },
      environments: [{ uid: ENVIRONMENT_UID, name: 'Default', domains: [{ url: 'my-site.example.test' }] }],
    });

  hub()
    .get(`/manage/projects/${PROJECT_UID}/environments/${ENVIRONMENT_UID}/deployments`)
    .query({ limit: 1, skip: 0 })
    .reply(200, {
      pagination: { count: 1, limit: 1, skip: null },
      deployments: [{ uid: DEPLOYMENT_UID, deploymentNumber: 1, status: 'QUEUED' }],
    });

  hub()
    .get(`/manage/projects/${PROJECT_UID}/environments/${ENVIRONMENT_UID}/deployments/${DEPLOYMENT_UID}`)
    .query({})
    .reply(200, {
      deployment: { uid: DEPLOYMENT_UID, deploymentNumber: 1, status, deploymentUrl: 'my-site.example.test' },
    });

  const logsPath = `/logs/projects/${PROJECT_UID}/environments/${ENVIRONMENT_UID}/deployments/${DEPLOYMENT_UID}/logs/deployment-logs`;
  const first = hub()
    .get(logsPath)
    .matchHeader('x-project-uid', PROJECT_UID)
    .query({ timestamp: '1970-01-01T00:00:00.000Z' })
    .reply(200, { deploymentLogs });

  const last = (deploymentLogs.at(-1) as { timestamp?: string } | undefined)?.timestamp;

  if (last !== undefined) {
    hub()
      .get(logsPath)
      .matchHeader('x-project-uid', PROJECT_UID)
      .query({ timestamp: new Date(Date.parse(last) - DEPLOYMENT_LOG_LOOKBACK_MS).toISOString() })
      .reply(200, { deploymentLogs: [] });
  }

  return first;
}

function withoutFlags(args: string[], ...names: string[]): string[] {
  const kept: string[] = [];

  for (let index = 0; index < args.length; index += 1) {
    if (names.includes(args[index])) {
      index += 1;
      continue;
    }

    kept.push(args[index]);
  }

  return kept;
}

function cloneOf(repoName: string): void {
  mkdirSync(join(dataDir, '.git'), { recursive: true });
  writeFileSync(join(dataDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  writeFileSync(join(dataDir, '.git', 'config'), `[remote "origin"]\n\turl = git@github.com:${repoName}.git\n`);
}

function stubRepositoryLookup(): void {
  stubConnection();
  hub()
    .get('/manage/git-repositories')
    .query({ provider: 'GitHub', namespace: 'my-org', search: 'my-repo', limit: 100, skip: 0 })
    .reply(200, { pagination: { count: 1, limit: 100, skip: null }, repositories: [MY_REPO] });
}

function stubDetection(detected: Record<string, unknown>): void {
  hub()
    .get('/manage/projects/framework')
    .query({ provider: 'GitHub', repoName: 'my-org/my-repo', branchName: 'main', namespace: 'my-org' })
    .reply(200, detected);
}

function captureCreate(): { scope: nock.Scope; body: () => unknown } {
  let sent: unknown;
  const scope = hub()
    .post('/manage/projects', (body: unknown) => {
      sent = body;
      return true;
    })
    .query({})
    .reply(201, { project: CREATED_PROJECT });

  return { scope, body: () => sent };
}

describe('integration: launch:projects:create on the wire', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
    nock.disableNetConnect();
  });

  beforeEach(() => {
    process.exitCode = 0;
    dataDir = mkdtempSync(join(tmpdir(), 'launch-create-wire-'));
    cloneOf('my-org/my-repo');
    writeFileSync(join(dataDir, 'index.html'), SITE_PAGE);
    recordWire();
    routeConsoleLogToStdout();
    jest.spyOn(configHandler, 'get').mockImplementation((key: string) => CONFIG[key]);
    jest.spyOn(authHandler, 'compareOAuthExpiry').mockResolvedValue(undefined);
    slept = [];
    jest.spyOn(watcher, 'defaultWatchTiming').mockImplementation(() => ({
      ...realWatchTiming(),
      logSettleMs: 0,
      sleep: async (ms: number) => {
        slept.push(ms);
      },
    }));
  });

  afterEach(() => {
    process.exitCode = 0;
    restoreStdin?.();
    restoreStdin = undefined;
    rmSync(dataDir, { recursive: true, force: true });
    nock.emitter.removeAllListeners('no match');
    nock.cleanAll();
  });

  afterAll(() => {
    nock.enableNetConnect();
    nock.restore();
  });

  it('posts the create body to /manage/projects, waits for LIVE and exits 0 printing the site url', async () => {
    let body: unknown;
    stubGitLookups();
    const create = hub()
      .post('/manage/projects', (sent: unknown) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: CREATED_PROJECT });
    stubFollowUp('LIVE');

    const { error, stdout } = await runCommand(gitFlags(), config);

    expect(error).toBeUndefined();
    expect(create.isDone()).toBe(true);
    expect(body).toEqual({
      name: 'My Site',
      projectType: 'GITPROVIDER',
      environment: {
        name: 'Default',
        gitBranch: 'main',
        buildCommand: 'npm run build',
        outputDirectory: '.next',
        frameworkPreset: 'NEXTJS',
        environmentVariables: [],
        isStreamingEnabled: false,
        isContentstackAuthenticationEnabled: true,
      },
      repository: {
        repositoryName: 'my-org/my-repo',
        username: 'my-org',
        repositoryUrl: 'https://github.com/my-org/my-repo',
        gitProviderMetadata: { gitProvider: 'GitHub' },
      },
    });
    expect(stdout).toContain('info: GitHub connection identified.\n');
    expect(stdout).toContain('\u2714 Project created successfully.\n');
    expect(stdout).toContain('Deployment URL: https://my-site.example.test\n');
    expect(stdout).not.toContain('Deployment #1 is');
    expect(open).toHaveBeenCalledWith('https://my-site.example.test');
    expect(slept[slept.length - 1]).toBe(6000);
    expect(stdout).not.toContain('\u001b');
    expect(stdout).not.toContain(`uid   ${PROJECT_UID}`);
    expect(stdout).not.toContain('test-authtoken');
    expect(onWire).toEqual([]);
  });

  it('finds the clone from a monorepo app folder run without --data-dir, and says where it found it', async () => {
    const app = join(dataDir, 'apps', 'web');
    mkdirSync(app, { recursive: true });
    jest.spyOn(process, 'cwd').mockReturnValue(app);
    const { scope, body } = captureCreate();
    stubGitLookups();
    stubFollowUp('LIVE');

    const { error, stdout } = await runCommand(withoutFlags(gitFlags(), '--data-dir'), config);

    expect(error).toBeUndefined();
    expect(scope.isDone()).toBe(true);
    expect(body()).toMatchObject({ repository: { repositoryName: 'my-org/my-repo', username: 'my-org' } });
    expect(stdout).toContain(`Using the GitHub repository my-org/my-repo from ${dataDir}.\n`);
  });

  it('streams the deployment logs from the logs service before reporting the terminal status', async () => {
    stubGitLookups();
    hub().post('/manage/projects').query({}).reply(201, { project: CREATED_PROJECT });
    const logs = stubFollowUp('LIVE', [
      { deploymentUid: DEPLOYMENT_UID, message: 'Installing dependencies...', timestamp: '2026-09-25T10:00:00.123Z' },
      { deploymentUid: DEPLOYMENT_UID, message: 'Deployed successfully', timestamp: '2026-09-25T10:00:09.000Z' },
    ]);

    const { error, stdout } = await runCommand(gitFlags(), config);

    expect(error).toBeUndefined();
    expect(logs.isDone()).toBe(true);
    const lines = stdout.split('\n');
    const first = lines.indexOf('2026-09-25 10:00:00.123:  Installing dependencies...');
    expect(first).toBeGreaterThan(-1);
    expect(lines[first + 1]).toBe('2026-09-25 10:00:09.000:  Deployed successfully');
    expect(lines[first + 2]).toBe('\u2714 Deployment is live.');
    expect(lines[first + 3]).toBe('Deployment URL: https://my-site.example.test');
    expect(stdout).not.toContain('Could not read the deployment logs');
    expect(onWire).toEqual([]);
  });

  it('exits 1 on a failed deployment, saying the project survived and naming both follow-up commands', async () => {
    stubGitLookups();
    hub().post('/manage/projects').query({}).reply(201, { project: CREATED_PROJECT });
    stubFollowUp('FAILED');

    const { error } = await runCommand(gitFlags(), config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toContain('failed.');
    expect(error?.message).toContain('Project "My Site" and environment');
    expect(error?.message).toContain('were created.');
    expect(error?.message).toContain(
      `csdx launch:logs:get --org ${ORG_UID} --project ${PROJECT_UID} --env ${ENVIRONMENT_UID}`,
    );
    expect(error?.message).toContain(`--deployment ${DEPLOYMENT_UID}`);
    expect(onWire).toEqual([]);
  });

  it('refuses --server-cmd on an unsupported framework with exit 2 before any request', async () => {
    const create = hub().post('/manage/projects').query({}).reply(201, { project: CREATED_PROJECT });

    const { error } = await runCommand([...gitFlags(), '--server-cmd', 'npm-start'], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(
      '--server-cmd cannot be used with --framework NextJs. Use one of Analog, Angular, Nuxt, Astro, Remix, Other.',
    );
    expect(create.isDone()).toBe(false);
    expect(onWire).toEqual([]);
  });

  it('refuses a framework outside the documented set with exit 2 before any request', async () => {
    const create = hub().post('/manage/projects').query({}).reply(201, { project: CREATED_PROJECT });
    const args = gitFlags();
    args[args.indexOf('NextJs')] = 'Svelte';

    const { error } = await runCommand(args, config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toContain('--framework must be one of');
    expect(create.isDone()).toBe(false);
  });

  it('uploads the zipped data dir and creates a FILEUPLOAD project from the upload uid', async () => {
    let body: unknown;
    const signedUpload = awsSignedUpload();
    const signed = hub().get('/manage/projects/upload/signed_url').query({}).reply(200, signedUpload);
    const upload = nock(UPLOAD_HOST)
      .matchHeader('content-type', /^multipart\/form-data; boundary=\S+$/)
      .post('/bucket', (sent: unknown) => carriesEveryFormField(signedUpload, sent))
      .reply(204);
    const detect = hub()
      .get('/manage/projects/file-framework')
      .query({ uploadUid: 'upload-uid' })
      .reply(200, { framework: 'OTHER' });
    const create = hub()
      .post('/manage/projects', (sent: unknown) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: { ...CREATED_PROJECT, projectType: 'FILEUPLOAD' } });
    stubFollowUp('DEPLOYED');

    const { error, stdout } = await runCommand(
      [
        'launch:projects:create',
        '--org',
        ORG_UID,
        '--type',
        'FileUpload',
        '--name',
        '"My Site"',
        '--env-name',
        'Default',
        '--framework',
        'Other',
        '--build-cmd',
        '"npm run build"',
        '--output-dir',
        './',
        '--res-mode',
        'buffered',
        '--data-dir',
        dataDir,
      ],
      config,
    );

    expect(error).toBeUndefined();
    expect([signed.isDone(), upload.isDone(), detect.isDone(), create.isDone()]).toEqual([true, true, true, true]);
    expect(body).toMatchObject({
      projectType: 'FILEUPLOAD',
      fileUpload: { uploadUid: 'upload-uid' },
      environment: { uploadUid: 'upload-uid', frameworkPreset: 'OTHER', environmentVariables: [] },
    });
    expect(body).not.toHaveProperty('repository');
    expect(stdout).toContain('Deployment URL');
    expect(onWire).toEqual([]);
  });

  it('exits 2 naming --data-dir when there is no local project directory to upload', async () => {
    const signed = hub().get('/manage/projects/upload/signed_url').query({}).reply(200, awsSignedUpload());

    const { error } = await runCommand(
      [
        'launch:projects:create',
        '--org',
        ORG_UID,
        '--type',
        'FileUpload',
        '--name',
        '"My Site"',
        '--env-name',
        'Default',
        '--framework',
        'Other',
        '--build-cmd',
        '"npm run build"',
        '--output-dir',
        './',
        '--res-mode',
        'buffered',
        '--data-dir',
        join(dataDir, 'no-such-folder'),
      ],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toContain('--data-dir');
    expect(signed.isDone()).toBe(false);
    expect(onWire).toEqual([]);
  });

  it('exits 2 naming a --dotenv folder before anything is uploaded or created', async () => {
    const folder = mkdtempSync(join(dataDir, 'vars-'));
    const signed = hub().get('/manage/projects/upload/signed_url').query({}).reply(200, awsSignedUpload());
    const create = hub().post('/manage/projects').query({}).reply(201, { project: CREATED_PROJECT });

    const { error, stderr } = await runCommand(
      [
        'launch:projects:create',
        '--org',
        ORG_UID,
        '--type',
        'FileUpload',
        '--name',
        '"My Site"',
        '--env-name',
        'Default',
        '--framework',
        'Other',
        '--build-cmd',
        '"npm run build"',
        '--output-dir',
        './',
        '--res-mode',
        'buffered',
        '--dotenv',
        folder,
        '--data-dir',
        dataDir,
      ],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(stderr).toBe(`error: --dotenv ${folder} is a folder. Pass the path to a dotenv file.\n`);
    expect(signed.isDone()).toBe(false);
    expect(create.isDone()).toBe(false);
    expect(onWire).toEqual([]);
    expect(existsSync(join(dataDir, '.cs-launch.json'))).toBe(false);
  });

  it('asks on a terminal in the pinned order: type, organization, project name, environment name, then the build and Contentstack Authentication', async () => {
    const prompts = answerPrompts({
      'Choose a project type': 'FileUpload',
      'Choose an organization': ORG_UID,
      'Project name': 'My Site',
      'Environment name': 'Default',
      'Framework preset': 'Gatsby',
      'Build command': 'npm run build',
      'Output directory': './public',
      'Response mode': 'buffered',
      'Contentstack authentication': 'enable',
      'Add environment variables': ['Skip adding environment variables'],
    });
    const organizations = nock('https://cma.integration.test')
      .get('/v3/organizations')
      .query({ limit: '100', asc: 'name', include_count: 'true', skip: '0' })
      .reply(200, { organizations: [{ uid: ORG_UID, name: 'Acme' }], count: 1 });
    hub().get('/manage/projects/upload/signed_url').query({}).reply(200, azureSignedUpload());
    nock(UPLOAD_HOST)
      .matchHeader('x-ms-blob-type', 'BlockBlob')
      .matchHeader('content-type', 'application/zip')
      .put('/bucket')
      .reply(201, '');
    hub()
      .get('/manage/projects/file-framework')
      .query({ uploadUid: 'upload-uid' })
      .reply(200, { framework: 'GATSBY' });
    const create = hub()
      .post('/manage/projects')
      .query({})
      .reply(201, { project: { ...CREATED_PROJECT, projectType: 'FILEUPLOAD' } });
    stubFollowUp('DEPLOYED');

    const { error } = await onTerminal(() => runCommand(['launch:projects:create', '--data-dir', dataDir], config));

    expect(error).toBeUndefined();
    expect(organizations.isDone()).toBe(true);
    expect(create.isDone()).toBe(true);
    expect(prompts.messages).toEqual([
      'Choose a project type',
      'Choose an organization',
      'Project name',
      'Environment name',
      'Framework preset',
      'Build command',
      'Output directory',
      'Response mode',
      'Contentstack authentication',
      'Add environment variables',
    ]);
    expect(prompts.payloads[2].default).toBe(basename(dataDir));
    expect(onWire).toEqual([]);
  });

  it('exits 3 as cancelled, not 130, and creates nothing when Ctrl-C is pressed at the last create prompt', async () => {
    const prompts = answerPrompts({
      'Choose a project type': 'FileUpload',
      'Choose an organization': ORG_UID,
      'Project name': 'My Site',
      'Environment name': 'Default',
      'Framework preset': 'Gatsby',
      'Build command': 'npm run build',
      'Output directory': './public',
      'Response mode': 'buffered',
      'Contentstack authentication': CTRL_C,
    });
    nock('https://cma.integration.test')
      .get('/v3/organizations')
      .query({ limit: '100', asc: 'name', include_count: 'true', skip: '0' })
      .reply(200, { organizations: [{ uid: ORG_UID, name: 'Acme' }], count: 1 });
    hub().get('/manage/projects/upload/signed_url').query({}).reply(200, azureSignedUpload());
    nock(UPLOAD_HOST).put('/bucket').reply(201, '');
    hub()
      .get('/manage/projects/file-framework')
      .query({ uploadUid: 'upload-uid' })
      .reply(200, { framework: 'GATSBY' });
    const create = hub()
      .post('/manage/projects')
      .query({})
      .reply(201, { project: { ...CREATED_PROJECT, projectType: 'FILEUPLOAD' } });

    const { error } = await onTerminal(() => runCommand(['launch:projects:create', '--data-dir', dataDir], config));

    expect(error?.oclif?.exit).toBe(3);
    expect(error?.message).toBe('Canceled. Nothing was changed.');
    expect(prompts.messages.at(-1)).toBe('Contentstack authentication');
    expect(create.isDone()).toBe(false);
    expect(onWire).toEqual([]);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it('asks all eleven GitHub prompts in the pinned order and submits exactly what was answered', async () => {
    let body: unknown;
    const prompts = answerPrompts({
      'Choose a project type': 'GitHub',
      'Choose an organization': ORG_UID,
      'Project name': 'My Site',
      'Environment name': 'Default',
      'Choose a branch': 'main',
      'Framework preset': 'NextJs',
      'Build command': 'npm run build',
      'Output directory': '.next',
      'Response mode': 'streaming',
      'Contentstack authentication': 'disable',
      'Add environment variables': ['Skip adding environment variables'],
    });
    nock('https://cma.integration.test')
      .get('/v3/organizations')
      .query({ limit: '100', asc: 'name', include_count: 'true', skip: '0' })
      .reply(200, { organizations: [{ uid: ORG_UID, name: 'Acme' }], count: 1 });
    stubRepositoryLookup();
    const branches = hub()
      .get('/manage/git-branches')
      .query({ provider: 'GitHub', repoName: 'my-org/my-repo', namespace: 'my-org', limit: 100, skip: 0 })
      .reply(200, { pagination: { count: 1, limit: 100, skip: null }, branches: [{ name: 'main' }] });
    hub()
      .get('/manage/projects/framework')
      .query({ provider: 'GitHub', repoName: 'my-org/my-repo', branchName: 'main', namespace: 'my-org' })
      .reply(200, { framework: 'NEXTJS', buildCommand: 'npm run build', outputDirectory: '.next' });
    const create = hub()
      .post('/manage/projects', (sent: unknown) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: CREATED_PROJECT });
    stubFollowUp('LIVE');

    const { error } = await onTerminal(() => runCommand(['launch:projects:create', '--data-dir', dataDir], config));

    expect(error).toBeUndefined();
    expect([branches.isDone(), create.isDone()]).toEqual([true, true]);
    expect(prompts.messages).toEqual([
      'Choose a project type',
      'Choose an organization',
      'Project name',
      'Environment name',
      'Choose a branch',
      'Framework preset',
      'Build command',
      'Output directory',
      'Response mode',
      'Contentstack authentication',
      'Add environment variables',
    ]);
    expect(prompts.payloads.map((payload) => payload.default)).toEqual([
      undefined,
      undefined,
      'my-repo',
      'Default',
      'main',
      'NextJs',
      'npm run build',
      '.next',
      'buffered',
      'enable',
      undefined,
    ]);
    expect(body).toEqual({
      name: 'My Site',
      projectType: 'GITPROVIDER',
      environment: {
        name: 'Default',
        gitBranch: 'main',
        buildCommand: 'npm run build',
        outputDirectory: '.next',
        frameworkPreset: 'NEXTJS',
        environmentVariables: [],
        isStreamingEnabled: true,
        isContentstackAuthenticationEnabled: false,
      },
      repository: {
        repositoryName: 'my-org/my-repo',
        username: 'my-org',
        repositoryUrl: 'https://github.com/my-org/my-repo',
        gitProviderMetadata: { gitProvider: 'GitHub' },
      },
    });
    expect(onWire).toEqual([]);
  });

  it('skips the namespace and repository prompts when the data dir is a GitHub clone', async () => {
    cloneOf('my-org/my-repo');
    let body: unknown;
    const prompts = answerPrompts({
      'Choose a project type': 'GitHub',
      'Project name': 'My Site',
      'Environment name': 'Default',
      'Choose a branch': 'main',
      'Framework preset': 'NextJs',
      'Build command': 'npm run build',
      'Output directory': '.next',
      'Response mode': 'buffered',
      'Contentstack authentication': 'enable',
      'Add environment variables': ['Skip adding environment variables'],
    });
    stubRepositoryLookup();
    const branches = hub()
      .get('/manage/git-branches')
      .query({ provider: 'GitHub', repoName: 'my-org/my-repo', namespace: 'my-org', limit: 100, skip: 0 })
      .reply(200, { pagination: { count: 1, limit: 100, skip: null }, branches: [{ name: 'main' }] });
    stubDetection({ framework: 'NEXTJS', buildCommand: 'npm run build', outputDirectory: '.next' });
    const create = hub()
      .post('/manage/projects', (sent: unknown) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: CREATED_PROJECT });
    stubFollowUp('LIVE');

    const { error } = await onTerminal(() =>
      runCommand(['launch:projects:create', '--org', ORG_UID, '--data-dir', dataDir], config),
    );

    expect(error).toBeUndefined();
    expect(prompts.messages).toEqual([
      'Choose a project type',
      'Project name',
      'Environment name',
      'Choose a branch',
      'Framework preset',
      'Build command',
      'Output directory',
      'Response mode',
      'Contentstack authentication',
      'Add environment variables',
    ]);
    expect([branches.isDone(), create.isDone()]).toEqual([true, true]);
    expect((body as { repository: unknown }).repository).toEqual({
      repositoryName: 'my-org/my-repo',
      username: 'my-org',
      repositoryUrl: 'https://github.com/my-org/my-repo',
      gitProviderMetadata: { gitProvider: 'GitHub' },
    });
    expect(onWire).toEqual([]);
  });

  it('asks on a terminal only for what argv left out, and nothing that a flag supplied', async () => {
    const prompts = answerPrompts({
      'Framework preset': 'NextJs',
      'Add environment variables': ['Skip adding environment variables'],
    });
    stubGitLookups();
    const create = hub().post('/manage/projects').query({}).reply(201, { project: CREATED_PROJECT });
    stubFollowUp('LIVE');
    const args = gitFlags().filter((arg) => arg !== '--framework' && arg !== 'NextJs');

    const { error } = await onTerminal(() => runCommand(args, config));

    expect(error).toBeUndefined();
    expect(prompts.messages).toEqual(['Framework preset', 'Add environment variables']);
    expect(create.isDone()).toBe(true);
    expect(onWire).toEqual([]);
  });

  it('asks only for variables on a terminal when every other value is a flag, and a bare Enter skips them', async () => {
    let body: { environment?: { environmentVariables?: unknown } } | undefined;
    const prompts = answerPrompts({ 'Add environment variables': [] });
    stubGitLookups();
    const create = hub()
      .post('/manage/projects', (sent: typeof body) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: CREATED_PROJECT });
    stubFollowUp('LIVE');

    const { error } = await onTerminal(() => runCommand(gitFlags(), config));

    expect(error).toBeUndefined();
    expect(prompts.messages).toEqual(['Add environment variables']);
    expect(create.isDone()).toBe(true);
    expect(body?.environment?.environmentVariables).toEqual([]);
    expect(onWire).toEqual([]);
  });

  it('refuses the removed --no-vars as an unknown flag with exit 2 before any request', async () => {
    const { error } = await runCommand([...gitFlags(), '--no-vars'], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('Run csdx launch:projects:create --help to see its flags.');
    expect(onWire).toEqual([]);
  });

  it('sends the variables from --var and --dotenv in the create body and prints no value', async () => {
    let body: { environment?: { environmentVariables?: unknown } } | undefined;
    stubGitLookups();
    const file = join(dataDir, 'staging.env');
    writeFileSync(file, 'API_URL=from-file\nFROM_FILE=1\n');
    const create = hub()
      .post('/manage/projects', (sent: typeof body) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: CREATED_PROJECT });
    stubFollowUp('LIVE');

    const { error, stdout } = await runCommand(
      [...gitFlags(), '--dotenv', file, '--var', 'API_URL=never-printed-typed', 'DEBUG=true'],
      config,
    );

    expect(error).toBeUndefined();
    expect(create.isDone()).toBe(true);
    expect(body?.environment?.environmentVariables).toEqual([
      { key: 'API_URL', value: 'never-printed-typed' },
      { key: 'FROM_FILE', value: '1' },
      { key: 'DEBUG', value: 'true' },
    ]);
    expect(stdout).toContain('3 variables ready to set');
    expect(stdout).not.toContain('never-printed-typed');
    expect(onWire).toEqual([]);
  });

  it('reads the --dotenv file once, so a file that can be read only once still supplies its variables', async () => {
    let body: { environment?: { environmentVariables?: unknown } } | undefined;
    stubGitLookups();
    const file = join(dataDir, 'once.env');
    writeFileSync(file, 'API_URL=from-file\nFROM_FILE=1\n');
    const readFile = DEFAULT_VARIABLE_IO.readFile;
    const reads: string[] = [];
    jest.spyOn(DEFAULT_VARIABLE_IO, 'readFile').mockImplementation(async (path) => {
      reads.push(path);
      return reads.length === 1 ? readFile(path) : '';
    });
    const create = hub()
      .post('/manage/projects', (sent: typeof body) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: CREATED_PROJECT });
    stubFollowUp('LIVE');

    const { error } = await runCommand([...gitFlags(), '--dotenv', file], config);

    expect(error).toBeUndefined();
    expect(create.isDone()).toBe(true);
    expect(reads).toEqual([file]);
    expect(body?.environment?.environmentVariables).toEqual([
      { key: 'API_URL', value: 'from-file' },
      { key: 'FROM_FILE', value: '1' },
    ]);
  });

  it('imports a stack through --from-stack and --alias into the create body without printing the token', async () => {
    const savedToken = randomBytes(16).toString('hex');
    CONFIG.tokens = { 'my-prod': { token: savedToken, apiKey: 'blt9stackkey', environment: 'staging', type: 'delivery' } };
    let body: { environment?: { environmentVariables?: unknown } } | undefined;
    stubGitLookups();
    const cms = hub()
      .get('/manage/cms/environment-variables')
      .reply(200, [
        { keyName: 'CONTENTSTACK_API_HOST', key: 'CONTENTSTACK_API_HOST', value: 'api.integration.test' },
        { keyName: 'CONTENTSTACK_API_KEY', key: 'CONTENTSTACK_API_KEY' },
      ]);
    const create = hub()
      .post('/manage/projects', (sent: typeof body) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: CREATED_PROJECT });
    stubFollowUp('LIVE');

    try {
      const { error, stdout } = await runCommand([...gitFlags(), '--from-stack', '--alias', 'my-prod'], config);

      expect(error).toBeUndefined();
      expect(cms.isDone()).toBe(true);
      expect(create.isDone()).toBe(true);
      expect(body?.environment?.environmentVariables).toEqual([
        { key: 'CONTENTSTACK_API_HOST', value: 'api.integration.test' },
        { key: 'CONTENTSTACK_API_KEY', value: 'blt9stackkey' },
        { key: 'CONTENTSTACK_DELIVERY_TOKEN', value: savedToken },
        { key: 'CONTENTSTACK_ENVIRONMENT', value: 'staging' },
      ]);
      expect(stdout).toContain('4 variables ready to set');
      expect(stdout).not.toContain(savedToken);
    } finally {
      delete CONFIG.tokens;
    }
  });

  describe('picking variable sources at the prompt', () => {
    const STACK_TOKEN = randomBytes(16).toString('hex');
    interface CreateBody {
      environment?: { environmentVariables?: unknown };
    }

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
        hub()
          .get('/manage/cms/environment-variables')
          .reply(200, [
            { keyName: 'CONTENTSTACK_API_HOST', key: 'CONTENTSTACK_API_HOST', value: 'api.integration.test' },
            { keyName: 'CONTENTSTACK_API_KEY', key: 'CONTENTSTACK_API_KEY' },
          ]),
      ];
    }

    function captureBody(): { scope: nock.Scope; body: () => CreateBody | undefined } {
      let sent: CreateBody | undefined;
      const scope = hub()
        .post('/manage/projects', (body: CreateBody) => {
          sent = body;
          return true;
        })
        .query({})
        .reply(201, { project: CREATED_PROJECT });

      return { scope, body: () => sent };
    }

    it('merges a dotenv file and typed pairs in that order, the typed pair winning, and asks the sub-prompts in order', async () => {
      const file = join(dataDir, 'picked.env');
      writeFileSync(file, 'API_URL=from-file\nFROM_FILE=1\n');
      const prompts = answerPrompts({
        'Add environment variables': ['Import variables from a dotenv file', 'Manually add custom variables'],
        'Path to the dotenv file': file,
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'API_URL=typed DEBUG=true',
      });
      stubGitLookups();
      const create = captureBody();
      stubFollowUp('LIVE');

      const { error, stdout } = await onTerminal(() => runCommand(gitFlags(), config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual([
        'Add environment variables',
        'Path to the dotenv file',
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")',
      ]);
      expect(create.scope.isDone()).toBe(true);
      expect(create.body()?.environment?.environmentVariables).toEqual([
        { key: 'API_URL', value: 'typed' },
        { key: 'FROM_FILE', value: '1' },
        { key: 'DEBUG', value: 'true' },
      ]);
      expect(stdout).toContain('3 variables ready to set');
      expect(stdout).not.toContain('from-file');
      expect(onWire).toEqual([]);
    });

    it('merges all three sources, stack first, then the file, then the typed pairs, without printing the token', async () => {
      const file = join(dataDir, 'picked.env');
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
      stubGitLookups();
      const lookups = stubStackPickers();
      const create = captureBody();
      stubFollowUp('LIVE');

      const { error, stdout } = await onTerminal(() => runCommand(gitFlags(), config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual([
        'Add environment variables',
        'Stack',
        'Delivery token',
        'Path to the dotenv file',
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")',
      ]);
      expect(lookups.every((scope) => scope.isDone())).toBe(true);
      expect(create.body()?.environment?.environmentVariables).toEqual([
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

    it('refuses Skip combined with another source before creating anything', async () => {
      answerPrompts({
        'Add environment variables': ['Skip adding environment variables', 'Manually add custom variables'],
      });
      stubGitLookups();
      const create = captureBody();

      const { error } = await onTerminal(() => runCommand(gitFlags(), config));

      expect(error?.message).toContain('"Skip adding environment variables" can\'t be combined with other options.');
      expect(create.scope.isDone()).toBe(false);
    });
  });

  describe('with --secret', () => {
    it('T4 asks the masked prompt for a Git project and sends the secret in environment.secrets, printing no value', async () => {
      const value = gluedValue();
      const prompts = answerPrompts({ 'Value for A': value });
      stubGitLookups();
      const created = captureCreate();
      stubFollowUp('LIVE');

      const { error, stdout, stderr } = await onTerminal(() => runCommand([...gitFlags(), '--secret', 'A'], config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual(['Value for A']);
      expect(prompts.payloads[0]).toMatchObject({ type: 'password' });
      expect(created.body()).toMatchObject({ environment: { environmentVariables: [], secrets: [{ key: 'A', value }] } });
      expect(stdout).toContain('✔ 1 secret (A) ready to set');
      expect(`${stdout}${stderr}`).not.toContain(value);
      expect(onWire).toEqual([]);
    });

    it('refuses a value given as its own argument after --secret KEY with exit 2, saving and printing it nowhere', async () => {
      const value = gluedValue();
      const reads = stdinThatRecordsReads();
      const prompts = answerPrompts({});
      stubGitLookups();
      const created = captureCreate();

      const { error, stdout, stderr } = await onTerminal(() =>
        runCommand([...gitFlags(), '--secret', 'STRIPE_KEY', value], config),
      );

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toBe('Run csdx launch:projects:create --help to see its flags.');
      expect(`${error?.message}${error?.stack ?? ''}${stdout}${stderr}`).not.toContain(value);
      expect(`${error?.message}${stdout}${stderr}`).not.toContain('Value for');
      expect(prompts.messages).toEqual([]);
      expect(reads).toEqual([]);
      expect(created.scope.isDone()).toBe(false);
      expect(nock.pendingMocks().some((mock) => mock.startsWith('POST ') && mock.endsWith('/manage/projects'))).toBe(true);
      expect(onWire).toEqual([]);
    });

    it.each([
      ['an empty string', ['--secret', '""']],
      ['a whitespace string', ['--secret', '" "']],
      ['a trailing comma', ['--secret', 'A,']],
      ['an empty entry beside a key', ['--secret', 'A', '--secret', '""']],
    ])('refuses a blank --secret from %s with exit 2 before any request, instead of dropping it', async (_label, secretArgs) => {
      const reads = stdinThatRecordsReads();
      const prompts = answerPrompts({});
      stubGitLookups();
      const created = captureCreate();

      const { error, stdout, stderr } = await onTerminal(() => runCommand([...gitFlags(), ...secretArgs], config));

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('--secret cannot be blank');
      expect(stdout).not.toContain('ready to set');
      expect(`${stdout}${stderr}`).not.toContain('created successfully');
      expect(prompts.messages).toEqual([]);
      expect(reads).toEqual([]);
      expect(created.scope.isDone()).toBe(false);
      expect(onWire).toEqual([]);
    });

    it('T5 sends the secret in the environment of a FileUpload project, beside the upload uid and out of the archive', async () => {
      const value = gluedValue();
      const prompts = answerPrompts({ 'Value for A': value });
      const signedUpload = awsSignedUpload();
      let uploaded: unknown;
      hub().get('/manage/projects/upload/signed_url').query({}).reply(200, signedUpload);
      nock(UPLOAD_HOST)
        .post('/bucket', (sent: unknown) => {
          uploaded = sent;
          return true;
        })
        .reply(204);
      hub().get('/manage/projects/file-framework').query({ uploadUid: 'upload-uid' }).reply(200, { framework: 'OTHER' });
      const created = captureCreate();
      stubFollowUp('DEPLOYED');

      const { error, stdout, stderr } = await onTerminal(() =>
        runCommand(
          [
            'launch:projects:create',
            '--org',
            ORG_UID,
            '--type',
            'FileUpload',
            '--name',
            '"My Site"',
            '--env-name',
            'Default',
            '--framework',
            'Other',
            '--build-cmd',
            '"npm run build"',
            '--output-dir',
            './',
            '--res-mode',
            'buffered',
            '--server-cmd',
            'serve',
            '--cs-auth',
            'enable',
            '--secret',
            'A',
            '--data-dir',
            dataDir,
          ],
          config,
        ),
      );

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual(['Value for A']);
      expect(created.body()).toMatchObject({
        environment: { uploadUid: 'upload-uid', secrets: [{ key: 'A', value }] },
      });
      expect(created.body()).not.toHaveProperty('repository');
      expect(asSent(uploaded)).not.toContain(value);
      expect(`${stdout}${stderr}`).not.toContain(value);
      expect(onWire).toEqual([]);
    });

    it('T15 refuses more than one secret without a terminal, saying to create it first, before any request', async () => {
      const reads = stdinThatRecordsReads();
      stubGitLookups();
      captureCreate();

      const { error } = await runCommand([...gitFlags(), '--secret', 'A,B'], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('Create it first with a single --secret');
      expect(error?.message).not.toContain('Create the environment first');
      expect(error?.message).toContain('then run csdx launch:variables:set --secret <KEY> for each remaining key.');
      expect(error?.message).not.toContain('launch:secrets');
      expect(reads).toEqual([]);
      expect(terminalUx.inquire).not.toHaveBeenCalled();
      expect(nock.pendingMocks().filter((mock) => mock.includes('/manage/git-namespaces') || mock.includes('POST'))).toHaveLength(2);
      expect(onWire).toEqual([]);
    });

    it('reads the one piped value without a terminal and sends it as the secret, apart from the dotenv variables', async () => {
      const value = gluedValue();
      const file = join(dataDir, 'staging.env');
      writeFileSync(file, 'API_URL=from-file\n');
      restoreStdin = pipedStdin(Readable.from([`${value}\n`]));
      stubGitLookups();
      const created = captureCreate();
      stubFollowUp('LIVE');

      const { error, stdout, stderr } = await runCommand([...gitFlags(), '--dotenv', file, '--secret', 'A'], config);

      expect(error).toBeUndefined();
      expect(terminalUx.inquire).not.toHaveBeenCalled();
      expect(created.body()).toMatchObject({
        environment: {
          environmentVariables: [{ key: 'API_URL', value: 'from-file' }],
          secrets: [{ key: 'A', value }],
        },
      });
      expect(`${stdout}${stderr}`).not.toContain(value);
    });

    it('creates from the piped --secret example as written, with only the placeholders filled in', async () => {
      const value = gluedValue();
      restoreStdin = pipedStdin(Readable.from([`${value}\n`]));
      stubGitLookups();
      const created = captureCreate();
      stubFollowUp('LIVE');

      const { error } = await runCommand(
        [
          'launch:projects:create',
          '--org',
          ORG_UID,
          '--type',
          'GitHub',
          '--name',
          '"My Site"',
          '--env-name',
          'Default',
          '--branch',
          'main',
          '--framework',
          'NextJs',
          '--secret',
          'STRIPE_KEY',
          '--data-dir',
          dataDir,
        ],
        config,
      );

      expect(error).toBeUndefined();
      expect(created.body()).toMatchObject({ environment: { secrets: [{ key: 'STRIPE_KEY', value }] } });
      expect(onWire).toEqual([]);
    });

    it('refuses a key in both the dotenv file and --secret with exit 2 before any request', async () => {
      const file = join(dataDir, 'staging.env');
      writeFileSync(file, `${keyEqualsValue('A', gluedValue())}\n`);
      const reads = stdinThatRecordsReads();
      stubGitLookups();
      captureCreate();

      const { error } = await runCommand([...gitFlags(), '--dotenv', file, '--secret', 'A'], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('A is given both in --dotenv and in --secret');
      expect(reads).toEqual([]);
      expect(onWire).toEqual([]);
    });

    it('words an API refusal of the secrets with the secrets wording, printing no value', async () => {
      const value = gluedValue();
      restoreStdin = pipedStdin(Readable.from([value]));
      stubGitLookups();
      hub()
        .post('/manage/projects')
        .query({})
        .reply(409, {
          errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT', message: `conflict ${value}` }],
        });

      const { error, stdout, stderr } = await runCommand([...gitFlags(), '--secret', 'A'], config);

      expect(error?.oclif?.exit).toBe(1);
      expect(`${stdout}${stderr}`).toContain('A secret or a variable with that key already exists in this environment.');
      expect(`${error?.message}${stdout}${stderr}`).not.toContain(value);
    });
  });

  it('sends an empty variable list and asks nothing about variables without a terminal and without flags', async () => {
    let body: { environment?: { environmentVariables?: unknown } } | undefined;
    stubGitLookups();
    const create = hub()
      .post('/manage/projects', (sent: typeof body) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: CREATED_PROJECT });
    stubFollowUp('LIVE');

    const { error, stdout } = await runCommand(gitFlags(), config);

    expect(error).toBeUndefined();
    expect(create.isDone()).toBe(true);
    expect(body?.environment?.environmentVariables).toEqual([]);
    expect(stdout).not.toContain('variables ready to set');
  });

  it('reports a GitHub authorisation failure as a GitHub problem, never as an expired Contentstack login, and posts once', async () => {
    stubGitLookups();
    const create = hub()
      .post('/manage/projects')
      .query({})
      .reply(401, {
        errors: [{ code: 'launch.GIT_PROVIDER.UNAUTHORIZED_ACCESS', message: 'Unauthorized access to git provider.' }],
        status: 401,
      });
    const resent = hub().post('/manage/projects').query({}).reply(201, { project: CREATED_PROJECT });

    const { error, stdout } = await runCommand(gitFlags(), config);

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toContain(
      'error: New project creation failed.\n' +
        'error: Launch could not access your GitHub account. Reconnect GitHub in the Launch app, then try again.\n',
    );
    expect(stdout).not.toContain('auth:login');
    expect(create.isDone()).toBe(true);
    expect(resent.isDone()).toBe(false);
  });

  it('sends a missing GitHub connection to the connected-accounts page and opens it, as V1 did', async () => {
    (open as unknown as jest.Mock).mockClear();
    const connection = stubConnection([]);

    const { error, stdout } = await runCommand(gitFlags(), config);

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toContain('error: GitHub connection not found.\n');
    expect(stdout).toContain(
      'info: To connect a GitHub account, open:\n' +
        'https://app.integration.test/#!/launch/settings/connected-accounts\n',
    );
    expect(open).toHaveBeenCalledWith('https://app.integration.test/#!/launch/settings/connected-accounts');
    expect(connection.isDone()).toBe(true);
    expect(stdout).not.toContain('connection identified');
    expect(onWire).toEqual([]);
  });

  it('shows the message of a field-named validation error instead of a bare status', async () => {
    stubGitLookups();
    hub()
      .post('/manage/projects')
      .query({})
      .reply(400, {
        errors: [{ name: { code: 'launch.PROJECTS.NAME.INVALID', message: 'Project name contains characters that are not allowed.' } }],
        status: 400,
      });

    const { error, stdout } = await runCommand(gitFlags(), config);

    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toContain(
      'error: New project creation failed.\nerror: Project name contains characters that are not allowed.\n',
    );
  });

  it('prints the V1 duplicate-name lines and exits 1 without prompting when there is no terminal', async () => {
    stubGitLookups();
    const create = hub()
      .post('/manage/projects')
      .query({})
      .reply(409, { errors: [{ code: 'launch.PROJECT.DUPLICATE_NAME' }], status: 409 });

    const { error, stdout } = await runCommand(gitFlags(), config);

    expect(create.isDone()).toBe(true);
    expect(error?.oclif?.exit).toBe(1);
    expect(stdout).toContain(
      'error: New project creation failed.\n' +
        'error: A project with this name already exists.\n' +
        'info: Change the project name and re-run the command.\n',
    );
  });

  it('uses the detected framework, build command and output directory and the buffered default when there is no terminal', async () => {
    stubGitLookups();
    const create = captureCreate();
    stubFollowUp('LIVE');

    const { error, stdout } = await runCommand(
      withoutFlags(gitFlags(), '--framework', '--build-cmd', '--output-dir', '--res-mode'),
      config,
    );

    expect(error).toBeUndefined();
    expect(create.body()).toMatchObject({
      environment: {
        frameworkPreset: 'NEXTJS',
        buildCommand: 'npm run build',
        outputDirectory: '.next',
        isStreamingEnabled: false,
      },
    });
    expect(stdout).toContain('Using the detected framework NEXTJS. Pass --framework to choose another.');
    expect(stdout).toContain('Using the detected build command "npm run build". Pass --build-cmd to change it.');
    expect(stdout).toContain('Using the detected output directory ".next". Pass --output-dir to change it.');
    expect(stdout).toContain('Using the buffered response mode. Pass --res-mode streaming to stream responses.');
  });

  it("falls back to the framework's V1 output directory and sends no build command when detection found neither", async () => {
    stubRepositoryLookup();
    stubDetection({ framework: 'NEXTJS' });
    const create = captureCreate();
    stubFollowUp('LIVE');

    const { error, stdout } = await runCommand(
      withoutFlags(gitFlags(), '--framework', '--build-cmd', '--output-dir', '--res-mode'),
      config,
    );

    expect(error).toBeUndefined();
    expect((create.body() as { environment: Record<string, unknown> }).environment.outputDirectory).toBe('./.next');
    expect((create.body() as { environment: Record<string, unknown> }).environment).not.toHaveProperty('buildCommand');
    expect(stdout).toContain('Using the default output directory "./.next" for NEXTJS. Pass --output-dir to change it.');
  });

  it('exits 2 naming --framework when there is no terminal and nothing was detected', async () => {
    stubRepositoryLookup();
    stubDetection({});
    const create = captureCreate();

    const { error } = await runCommand(withoutFlags(gitFlags(), '--framework'), config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toContain('--framework');
    expect(create.scope.isDone()).toBe(false);
  });

  it('uses a detected server command for a server framework when there is no terminal', async () => {
    stubRepositoryLookup();
    stubDetection({ framework: 'NUXT', buildCommand: 'npm run build', outputDirectory: './.output', serverCommand: 'node .output/server/index.mjs' });
    const create = captureCreate();
    stubFollowUp('LIVE');

    const { error } = await runCommand(
      withoutFlags(gitFlags(), '--framework', '--build-cmd', '--output-dir', '--res-mode'),
      config,
    );

    expect(error).toBeUndefined();
    expect((create.body() as { environment: Record<string, unknown> }).environment).toMatchObject({
      frameworkPreset: 'NUXT',
      serverCommand: 'node .output/server/index.mjs',
    });
  });

  it('accepts --server-cmd without --framework when the framework it lands on supports one', async () => {
    stubRepositoryLookup();
    stubDetection({ framework: 'NUXT' });
    const create = captureCreate();
    stubFollowUp('LIVE');

    const { error } = await runCommand(
      [...withoutFlags(gitFlags(), '--framework'), '--server-cmd', '"node server.mjs"'],
      config,
    );

    expect(error).toBeUndefined();
    expect((create.body() as { environment: Record<string, unknown> }).environment.serverCommand).toBe('node server.mjs');
  });

  it('refuses --server-cmd before creating anything when the framework it lands on does not support one', async () => {
    stubRepositoryLookup();
    stubDetection({ framework: 'NEXTJS', buildCommand: 'npm run build', outputDirectory: '.next' });
    const create = captureCreate();

    const { error } = await runCommand(
      [...withoutFlags(gitFlags(), '--framework'), '--server-cmd', 'npm-start'],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(
      '--server-cmd cannot be used with --framework NextJs. Use one of Analog, Angular, Nuxt, Astro, Remix, Other.',
    );
    expect(create.scope.isDone()).toBe(false);
  });

  it('warns that --branch and --auto-deploy are not supported with --type FileUpload and creates the project without them', async () => {
    let body: unknown;
    const signedUpload = awsSignedUpload();
    hub().get('/manage/projects/upload/signed_url').query({}).reply(200, signedUpload);
    nock(UPLOAD_HOST).post('/bucket').reply(204);
    hub().get('/manage/projects/file-framework').query({ uploadUid: 'upload-uid' }).reply(200, { framework: 'OTHER' });
    const create = hub()
      .post('/manage/projects', (sent: unknown) => {
        body = sent;
        return true;
      })
      .query({})
      .reply(201, { project: { ...CREATED_PROJECT, projectType: 'FILEUPLOAD' } });
    stubFollowUp('DEPLOYED');

    const { error, stdout } = await runCommand(
      [
        'launch:projects:create',
        '--org',
        ORG_UID,
        '--type',
        'FileUpload',
        '--name',
        'Site',
        '--env-name',
        'Default',
        '--framework',
        'Other',
        '--build-cmd',
        '"npm run build"',
        '--output-dir',
        './',
        '--res-mode',
        'buffered',
        '--data-dir',
        dataDir,
        '--branch',
        'main',
        '--auto-deploy',
        'enable',
      ],
      config,
    );

    expect(error).toBeUndefined();
    expect(stdout).toContain('warn: --branch is not supported for FileUpload projects.');
    expect(stdout).toContain('warn: --auto-deploy is not supported for FileUpload projects.');
    expect(create.isDone()).toBe(true);
    expect((body as { environment: Record<string, unknown> }).environment).not.toHaveProperty('autoDeployOnPush');
    expect((body as { environment: Record<string, unknown> }).environment).not.toHaveProperty('gitBranch');
  });

  it('refuses before uploading or creating anything when the folder is already linked to another project', async () => {
    const other = randomBytes(12).toString('hex');
    writeFileSync(
      join(dataDir, '.cs-launch.json'),
      JSON.stringify({ project: { uid: other, organizationUid: ORG_UID } }),
    );
    const signed = hub().get('/manage/projects/upload/signed_url').query({}).reply(200, awsSignedUpload());
    const create = captureCreate();

    const { error } = await runCommand(
      [
        'launch:projects:create',
        '--org',
        ORG_UID,
        '--type',
        'FileUpload',
        '--name',
        'Site',
        '--env-name',
        'Default',
        '--framework',
        'Other',
        '--data-dir',
        dataDir,
      ],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(
      `Config file ${join(dataDir, '.cs-launch.json')} already links this folder to project ${other}. ` +
        'Remove that file to create a new project.',
    );
    expect(error?.message).not.toContain('--config');
    expect(signed.isDone()).toBe(false);
    expect(create.scope.isDone()).toBe(false);
  });

  it('exits 2 naming the first missing value when there is no terminal to prompt on', async () => {
    const { error } = await runCommand(['launch:projects:create', '--org', ORG_UID, '--data-dir', dataDir], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('Missing required value for --type. Pass --type.');
    expect(onWire).toEqual([]);
  });
});
