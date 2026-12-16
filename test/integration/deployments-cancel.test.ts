import { tmpdir } from 'node:os';

import { authHandler, configHandler } from '@contentstack/cli-utilities';
import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import nock from 'nock';

import * as watcher from '../../src/deployments/deployment.watcher';
import getFixture from '../fixtures/deployment-get.json';
import notFoundFixture from '../fixtures/deployment-not-found.json';
import { answerPrompts, CTRL_C, onTerminal, pretendTerminal, stubPrompts } from '../support/terminal';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';
import { projectOwnership } from '../support/project-ownership';

const realWatchTiming = watcher.defaultWatchTiming;

const LAUNCH_HUB_URL = 'https://launch-api.integration.test';
const ORG_UID = 'blt4d9e2a7c1f6b3085';
const PROJECT_UID = 'a1b2c3d4e5f60718293a4b5c';
const ENV_UID = 'e1f2a3b4c5d6e7f8091a2b3c';
const DEPLOYMENT_UID = 'd1e2f3a4b5c6d7e8f9012345';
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

const DEPLOYMENTS = `/manage/projects/${PROJECT_UID}/environments/${ENV_UID}/deployments`;
const QUESTION = `Are you sure you want to cancel deployment "${DEPLOYMENT_UID}"?`;
const CANCEL_PATH = `${DEPLOYMENTS}/${DEPLOYMENT_UID}/cancel`;
const POST_PENDING = `POST ${LAUNCH_HUB_URL}:443${CANCEL_PATH}`;
const BODYLESS = { badheaders: ['content-type'] };
const RAW_REFUSAL = 'This deployment has progressed beyond the point where it can be cancelled.';
const CANCEL_WORDING = `Deployment "${DEPLOYMENT_UID}" cannot be canceled because it is no longer in progress.`;
const STATUS_400_WORDING = 'The request failed. Try again; if it keeps happening, contact support.';

let config: Interfaces.Config;
let onWire: string[];

function recordWire(): void {
  onWire = [];
  nock.emitter.on('no match', (request: { method?: string; path?: string }) => {
    onWire.push(`${request.method ?? 'UNKNOWN'} ${request.path ?? ''}`);
  });
}

function hub(): nock.Scope {
  return nock(LAUNCH_HUB_URL)
    .matchHeader('x-organization-uid', ORG_UID)
    .matchHeader('x-project-uid', PROJECT_UID)
    .matchHeader('x-cs-api-version', '1.0');
}

function args(...extra: string[]): string[] {
  return [
    'launch:deployments:cancel',
    '--org',
    ORG_UID,
    '--project',
    PROJECT_UID,
    '--env',
    ENV_UID,
    ...extra,
    '--data-dir',
    DATA_DIR,
  ];
}

function cancelScope(): nock.Scope {
  return nock(LAUNCH_HUB_URL, BODYLESS)
    .matchHeader('x-organization-uid', ORG_UID)
    .matchHeader('x-project-uid', PROJECT_UID)
    .matchHeader('x-cs-api-version', '1.0');
}

const OLDER_UID = 'c0d1e2f3a4b5c6d7e8f90123';
const RUNNING_UID = 'f1e2d3c4b5a60718293a4b5c';
const QUEUED_UID = 'f2e2d3c4b5a60718293a4b5c';
const LISTED = {
  pagination: { count: 4, limit: 100 },
  deployments: [
    { uid: RUNNING_UID, status: 'DEPLOYING', commitHash: '1234567aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    { uid: QUEUED_UID, status: 'QUEUED' },
    { uid: DEPLOYMENT_UID, status: 'LIVE', commitHash: '9fceb02d0ae598e95dc970b74767f19372d61af8' },
    { uid: OLDER_UID, status: 'FAILED', createdAt: '2025-11-06T07:39:19.230Z' },
  ],
};

function listing(page: unknown = LISTED): nock.Scope {
  projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);

  return hub().get(DEPLOYMENTS).query({ limit: 100, skip: 0 }).reply(200, page as nock.Body);
}

const REQUESTED = `Cancel requested for deployment "${DEPLOYMENT_UID}". Waiting for it to stop...\n`;
const CANCELED = `✔ Deployment "${DEPLOYMENT_UID}" canceled successfully.\n`;
const CHECK_HINT =
  `  csdx launch:deployments:get --org ${ORG_UID} --project ${PROJECT_UID} --env ${ENV_UID} ` +
  `--deployment ${DEPLOYMENT_UID}`;

function afterCancel(...statuses: string[]): nock.Scope[] {
  return statuses.map((status) =>
    hub()
      .get(`${DEPLOYMENTS}/${DEPLOYMENT_UID}`)
      .reply(200, { deployment: { ...getFixture.deployment, status } }),
  );
}

const IN_FLIGHT_FIXTURE = { deployment: { ...getFixture.deployment, status: 'DEPLOYING' } };

function lookup(body: unknown = IN_FLIGHT_FIXTURE): nock.Scope {
  projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);

  return hub().get(`${DEPLOYMENTS}/${DEPLOYMENT_UID}`).reply(200, body as nock.Body);
}

describe('integration: launch:deployments:cancel on the wire', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
    nock.disableNetConnect();
  });

  beforeEach(() => {
    process.exitCode = 0;
    recordWire();
    routeConsoleLogToStdout();
    jest.spyOn(configHandler, 'get').mockImplementation((key: string) => CONFIG[key]);
    jest.spyOn(authHandler, 'compareOAuthExpiry').mockResolvedValue(undefined);
    jest.spyOn(watcher, 'defaultWatchTiming').mockImplementation(() => ({
      ...realWatchTiming(),
      sleep: async () => undefined,
    }));
  });

  afterEach(() => {
    process.exitCode = 0;
    nock.emitter.removeAllListeners('no match');
    nock.cleanAll();
  });

  afterAll(() => {
    nock.enableNetConnect();
    nock.restore();
  });

  it('looks the deployment up, then posts a bodyless cancel, when --yes is given', async () => {
    const order: string[] = [];
    const found = lookup();
    found.on('replied', () => order.push('lookup'));
    const headers: Record<string, unknown>[] = [];
    const bodies: string[] = [];
    const cancel = cancelScope()
      .post(CANCEL_PATH, (body: unknown) => {
        bodies.push(JSON.stringify(body));
        return true;
      })
      .reply(200, getFixture);
    cancel.on('request', (request: { headers: Record<string, unknown> }) => {
      order.push('cancel');
      headers.push(request.headers);
    });
    const [stopped] = afterCancel('CANCELLED');
    const prompts = answerPrompts({});

    const { error, stdout } = await runCommand(args('--deployment', DEPLOYMENT_UID, '--yes'), config);

    expect(error).toBeUndefined();
    expect(order).toEqual(['lookup', 'cancel']);
    expect(cancel.isDone()).toBe(true);
    expect(bodies).toEqual(['""']);
    expect(headers[0]['content-type']).toBeUndefined();
    expect(prompts.messages).toEqual([]);
    expect(stopped.isDone()).toBe(true);
    expect(stdout).toBe(`${REQUESTED}${CANCELED}`);
    expect(onWire).toEqual([]);
  });

  it('keeps polling while the deployment is still running and reports the cancel only once it is CANCELLED', async () => {
    lookup();
    cancelScope().post(CANCEL_PATH).reply(200, getFixture);
    const polls = afterCancel('DEPLOYING', 'DEPLOYING', 'CANCELLED');

    const { error, stdout } = await runCommand(args('--deployment', DEPLOYMENT_UID, '--yes'), config);

    expect(error).toBeUndefined();
    expect(polls.every((scope) => scope.isDone())).toBe(true);
    expect(stdout).toBe(`${REQUESTED}${CANCELED}`);
    expect(onWire).toEqual([]);
  });

  it('exits 1 pointing at deployments:get, and never claims success, when the deployment is still running as the wait ends', async () => {
    jest.spyOn(watcher, 'defaultWatchTiming').mockImplementation(() => ({
      ...realWatchTiming(),
      sleep: async () => undefined,
      timeoutMs: 1,
    }));
    lookup();
    cancelScope().post(CANCEL_PATH).reply(200, getFixture);
    afterCancel('DEPLOYING');

    const { error, stdout } = await runCommand(args('--deployment', DEPLOYMENT_UID, '--yes'), config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe(
      `Deployment "${DEPLOYMENT_UID}" is still deploying after 20 minutes.\nTo check its status, run:\n${CHECK_HINT}`,
    );
    expect(stdout).toBe(REQUESTED);
    expect(onWire).toEqual([]);
  });

  it.each([
    ['LIVE', 'live'],
    ['FAILED', 'failed'],
  ])('exits 1 saying the cancel did not take effect when the deployment finished first as %s', async (status, word) => {
    lookup();
    cancelScope().post(CANCEL_PATH).reply(200, getFixture);
    afterCancel('DEPLOYING', status);

    const { error, stdout } = await runCommand(args('--deployment', DEPLOYMENT_UID, '--yes'), config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe(`Deployment "${DEPLOYMENT_UID}" was not canceled: it finished first with status ${word}.`);
    expect(stdout).toBe(REQUESTED);
    expect(onWire).toEqual([]);
  });

  it('stops waiting on Ctrl-C, exits 3 saying the cancel continues on Launch, and never claims success', async () => {
    jest.spyOn(watcher, 'defaultWatchTiming').mockImplementation(() => ({
      ...realWatchTiming(),
      sleep: async () => {
        process.emit('SIGINT');
      },
    }));
    lookup();
    cancelScope().post(CANCEL_PATH).reply(200, getFixture);
    const [first, second] = afterCancel('DEPLOYING', 'CANCELLED');

    const { error, stdout } = await runCommand(args('--deployment', DEPLOYMENT_UID, '--yes'), config);

    expect(error?.oclif?.exit).toBe(3);
    expect(error?.message).toBe(
      `Stopped waiting. The cancel request for deployment "${DEPLOYMENT_UID}" was sent and continues on Launch.\n` +
        `To check its status, run:\n${CHECK_HINT}`,
    );
    expect(first.isDone()).toBe(true);
    expect(second.isDone()).toBe(false);
    expect(stdout).toBe(REQUESTED);
    expect(process.listenerCount('SIGINT')).toBe(0);
    expect(onWire).toEqual([]);
  });

  it('exits 2 naming --deployment and sends nothing when it is omitted, empty or whitespace', async () => {
    for (const extra of [[], ['--deployment', '""'], ['--deployment', '"   "']]) {
      projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
      const cancel = cancelScope().post(CANCEL_PATH).reply(200, {});

      const { error } = await runCommand(args(...extra, '--yes'), config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('Missing required value for --deployment');
      expect(cancel.isDone()).toBe(false);
    }

    expect(onWire).toEqual([]);
  });

  it('says the deployment was not canceled, exits 3 and never posts when the user declines', async () => {
    const found = lookup();
    const cancel = cancelScope().post(CANCEL_PATH).reply(200, {});
    const restore = pretendTerminal();
    const inquired: unknown[] = [];
    stubPrompts((payload) => {
      inquired.push(payload);
      return false as never;
    });

    try {
      const { error, stdout } = await runCommand(args('--deployment', DEPLOYMENT_UID), config);

      expect(error?.oclif?.exit).toBe(3);
      expect(stdout).toBe('Deployment not canceled.\n');
      expect(inquired).toEqual([{ type: 'confirm', name: 'confirm', message: QUESTION, default: false }]);
      expect(found.isDone()).toBe(true);
      expect(cancel.isDone()).toBe(false);
      expect(nock.pendingMocks()).toEqual([POST_PENDING]);
      expect(onWire).toEqual([]);
    } finally {
      restore();
    }
  });

  it('exits 2 naming --yes, and never posts, without a terminal and without --yes', async () => {
    const found = lookup();
    const cancel = cancelScope().post(CANCEL_PATH).reply(200, {});

    const { error } = await runCommand(args('--deployment', DEPLOYMENT_UID), config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(
      `Canceling deployment "${DEPLOYMENT_UID}" needs confirmation. Pass --yes to confirm without an interactive terminal.`,
    );
    expect(found.isDone()).toBe(true);
    expect(cancel.isDone()).toBe(false);
    expect(nock.pendingMocks()).toEqual([POST_PENDING]);
    expect(onWire).toEqual([]);
  });

  it('exits 3 and never posts when Ctrl-C is pressed at the confirmation', async () => {
    const found = lookup();
    const cancel = cancelScope().post(CANCEL_PATH).reply(200, {});
    const prompts = answerPrompts({ [QUESTION]: CTRL_C });

    const { error } = await onTerminal(() => runCommand(args('--deployment', DEPLOYMENT_UID), config));

    expect(error?.oclif?.exit).toBe(3);
    expect(error?.message).toBe('Canceled. Nothing was changed.');
    expect(prompts.messages).toEqual([QUESTION]);
    expect(found.isDone()).toBe(true);
    expect(cancel.isDone()).toBe(false);
    expect(onWire).toEqual([]);
  });

  it('posts exactly once and exits 0 when the user says yes at the prompt', async () => {
    lookup();
    const cancel = cancelScope().post(CANCEL_PATH).once().reply(200, getFixture);
    afterCancel('CANCELLED');
    const prompts = answerPrompts({ [QUESTION]: true });

    const { error, stdout } = await onTerminal(() => runCommand(args('--deployment', DEPLOYMENT_UID), config));

    expect(error).toBeUndefined();
    expect(prompts.messages).toEqual([QUESTION]);
    expect(cancel.isDone()).toBe(true);
    expect(stdout).toBe(`${REQUESTED}${CANCELED}`);
    expect(onWire).toEqual([]);
  });

  it('reports the generic not-found wording, exit 2, and never posts for an unknown or foreign deployment', async () => {
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
    const found = hub().get(`${DEPLOYMENTS}/${DEPLOYMENT_UID}`).reply(404, notFoundFixture);
    const cancel = cancelScope().post(CANCEL_PATH).reply(200, {});
    const prompts = answerPrompts({});

    const { error } = await onTerminal(() => runCommand(args('--deployment', DEPLOYMENT_UID), config));

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(`No deployment with UID "${DEPLOYMENT_UID}" found in this environment.`);
    expect(prompts.messages).toEqual([]);
    expect(found.isDone()).toBe(true);
    expect(cancel.isDone()).toBe(false);
    expect(nock.pendingMocks()).toEqual([POST_PENDING]);
    expect(onWire).toEqual([]);
  });

  it.each([
    ['the CANCEL_NOT_ALLOWED code', { code: 'launch.DEPLOYMENT.CANCEL_NOT_ALLOWED', message: 'x' }],
    ['the raw server message as the code', { code: RAW_REFUSAL, message: RAW_REFUSAL }],
    ['the raw server message alone', { message: RAW_REFUSAL }],
    ['an empty error entry', {}],
  ])('exits 1 with readable wording, posting once, when the cancel is refused with %s', async (_name, entry) => {
    lookup();
    const cancel = cancelScope()
      .post(CANCEL_PATH)
      .once()
      .reply(400, { errors: [entry], status: 400 });

    const { error } = await runCommand(args('--deployment', DEPLOYMENT_UID, '--yes'), config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe(CANCEL_WORDING);
    expect(cancel.isDone()).toBe(true);
    expect(onWire).toEqual([]);
  });

  it.each([
    ['no errors array', { status: 400 }, STATUS_400_WORDING],
    ['another message', { errors: [{ message: 'something else' }] }, 'something else'],
    ['a string entry', { errors: ['deployment_uid is required'] }, STATUS_400_WORDING],
    ['a null entry', { errors: [null] }, STATUS_400_WORDING],
    ['an array entry', { errors: [[]] }, STATUS_400_WORDING],
    ['a numeric code', { errors: [{ code: 400 }] }, STATUS_400_WORDING],
    ['an entry under other keys', { errors: [{ error_message: 'x' }] }, STATUS_400_WORDING],
    ['a field with a string value', { errors: [{ deployment_uid: 'must be a string' }] }, STATUS_400_WORDING],
  ])('keeps its own wording when the cancel is refused with a 400 carrying %s', async (_name, body, wording) => {
    lookup();
    const cancel = cancelScope().post(CANCEL_PATH).once().reply(400, body);

    const { error } = await runCommand(args('--deployment', DEPLOYMENT_UID, '--yes'), config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe(wording);
    expect(cancel.isDone()).toBe(true);
  });

  it.each([
    ['a finished deployment', getFixture],
    ['a deployment the service marks as not cancellable', { deployment: { ...IN_FLIGHT_FIXTURE.deployment, isCancellable: false } }],
  ])('asks nothing and posts nothing for %s, exiting 1 with the cancel wording', async (_name, body) => {
    const found = lookup(body);
    const cancel = cancelScope().post(CANCEL_PATH).reply(200, {});
    const prompts = answerPrompts({});

    const { error } = await onTerminal(() => runCommand(args('--deployment', DEPLOYMENT_UID), config));

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe(CANCEL_WORDING);
    expect(prompts.messages).toEqual([]);
    expect(found.isDone()).toBe(true);
    expect(cancel.isDone()).toBe(false);
    expect(nock.pendingMocks()).toEqual([POST_PENDING]);
    expect(onWire).toEqual([]);
  });

  it('exits 1 with the deployment wording when the cancel itself answers 404 NOT_FOUND', async () => {
    lookup();
    cancelScope().post(CANCEL_PATH).reply(404, notFoundFixture);

    const { error } = await runCommand(args('--deployment', DEPLOYMENT_UID, '--yes'), config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe('No deployment found with that UID.');
  });

  it('offers only the deployments in flight at a terminal when --deployment is omitted and cancels the chosen full uid', async () => {
    const listed = listing();
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
    const found = hub()
      .get(`${DEPLOYMENTS}/${QUEUED_UID}`)
      .reply(200, { deployment: { uid: QUEUED_UID, status: 'QUEUED' } });
    const cancel = cancelScope().post(`${DEPLOYMENTS}/${QUEUED_UID}/cancel`).reply(200, {});
    hub()
      .get(`${DEPLOYMENTS}/${QUEUED_UID}`)
      .reply(200, { deployment: { uid: QUEUED_UID, status: 'CANCELLED' } });
    const question = `Are you sure you want to cancel deployment "${QUEUED_UID}"?`;
    const prompts = answerPrompts({ 'Choose a deployment to cancel': QUEUED_UID, [question]: true });

    const { error, stdout } = await onTerminal(() => runCommand(args(), config));

    expect(error).toBeUndefined();
    expect(prompts.messages).toEqual(['Choose a deployment to cancel', question]);
    expect(prompts.payloads[0]).toMatchObject({
      type: 'list',
      choices: [
        { name: `${RUNNING_UID}  DEPLOYING  1234567`, value: RUNNING_UID },
        { name: `${QUEUED_UID}  QUEUED`, value: QUEUED_UID },
      ],
    });
    expect(listed.isDone()).toBe(true);
    expect(found.isDone()).toBe(true);
    expect(cancel.isDone()).toBe(true);
    expect(stdout).toBe(
      `Cancel requested for deployment "${QUEUED_UID}". Waiting for it to stop...\n` +
        `✔ Deployment "${QUEUED_UID}" canceled successfully.\n`,
    );
    expect(onWire).toEqual([]);
  });

  it('never lists or prompts for a deployment when --deployment is given, and the list interceptor stays pending', async () => {
    lookup();
    const listed = hub().get(DEPLOYMENTS).query({ limit: 100, skip: 0 }).reply(200, LISTED);
    cancelScope().post(CANCEL_PATH).reply(200, {});
    afterCancel('CANCELLED');
    const prompts = answerPrompts({ [QUESTION]: true });

    const { error } = await onTerminal(() => runCommand(args('--deployment', DEPLOYMENT_UID), config));

    expect(error).toBeUndefined();
    expect(prompts.messages).toEqual([QUESTION]);
    expect(listed.isDone()).toBe(false);
    expect(onWire).toEqual([]);
  });

  it('exits 2 saying nothing is in progress, with nothing asked, when every deployment has finished', async () => {
    listing({
      pagination: { count: 2, limit: 100 },
      deployments: [
        { uid: DEPLOYMENT_UID, status: 'LIVE' },
        { uid: OLDER_UID, status: 'FAILED' },
      ],
    });
    const prompts = answerPrompts({});

    const { error } = await onTerminal(() => runCommand(args(), config));

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('No in-progress deployments are available to cancel.');
    expect(prompts.messages).toEqual([]);
    expect(onWire).toEqual([]);
  });

  it('leaves a deployment the server marks not cancellable out of the picker', async () => {
    listing({
      pagination: { count: 2, limit: 100 },
      deployments: [
        { uid: RUNNING_UID, status: 'DEPLOYING', isCancellable: false },
        { uid: QUEUED_UID, status: 'QUEUED' },
      ],
    });
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
    hub().get(`${DEPLOYMENTS}/${QUEUED_UID}`).reply(200, { deployment: { uid: QUEUED_UID, status: 'QUEUED' } });
    cancelScope().post(`${DEPLOYMENTS}/${QUEUED_UID}/cancel`).reply(200, {});
    hub()
      .get(`${DEPLOYMENTS}/${QUEUED_UID}`)
      .reply(200, { deployment: { uid: QUEUED_UID, status: 'CANCELLED' } });
    const prompts = answerPrompts({
      'Choose a deployment to cancel': QUEUED_UID,
      [`Are you sure you want to cancel deployment "${QUEUED_UID}"?`]: true,
    });

    const { error } = await onTerminal(() => runCommand(args(), config));

    expect(error).toBeUndefined();
    expect(prompts.payloads[0]).toMatchObject({ choices: [{ name: `${QUEUED_UID}  QUEUED`, value: QUEUED_UID }] });
    expect(onWire).toEqual([]);
  });

  it('exits 3 and cancels nothing when Ctrl-C is pressed at the deployment picker', async () => {
    listing();
    const cancel = cancelScope().post(`${DEPLOYMENTS}/${RUNNING_UID}/cancel`).reply(200, {});
    const prompts = answerPrompts({ 'Choose a deployment to cancel': CTRL_C });

    const { error } = await onTerminal(() => runCommand(args(), config));

    expect(error?.oclif?.exit).toBe(3);
    expect(error?.message).toBe('Canceled. Nothing was changed.');
    expect(prompts.messages).toEqual(['Choose a deployment to cancel']);
    expect(cancel.isDone()).toBe(false);
    expect(onWire).toEqual([]);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it('exits 2 for a deployment uid of another environment, answered as 200 with a null deployment, and never cancels', async () => {
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
    const found = hub().get(`${DEPLOYMENTS}/${DEPLOYMENT_UID}`).reply(200, { deployment: null });
    const cancel = cancelScope().post(CANCEL_PATH).reply(200, {});

    const { error } = await runCommand(args('--deployment', DEPLOYMENT_UID, '--yes'), config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(`No deployment with UID "${DEPLOYMENT_UID}" found in this environment.`);
    expect(found.isDone()).toBe(true);
    expect(cancel.isDone()).toBe(false);
    expect(nock.pendingMocks()).toEqual([POST_PENDING]);
    expect(onWire).toEqual([]);
  });

  it('exits 2 for a malformed deployment uid and sends nothing at all', async () => {
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID);
    const found = hub().get(`${DEPLOYMENTS}/6accca6d34`).reply(200, getFixture);

    const { error } = await runCommand(args('--deployment', '6accca6d34', '--yes'), config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('Invalid --deployment value "6accca6d34". Provide a 24-character hexadecimal deployment UID.');
    expect(found.isDone()).toBe(false);
    expect(onWire).toEqual([]);
  });
});
