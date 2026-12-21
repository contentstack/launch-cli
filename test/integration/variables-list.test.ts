import { tmpdir } from 'node:os';

import { authHandler, configHandler } from '@contentstack/cli-utilities';
import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import nock from 'nock';

import getFixture from '../fixtures/environment-get.json';
import notFoundFixture from '../fixtures/environment-not-found.json';
import { stdoutOfWidth } from '../support/terminal';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';
import { projectOwnership } from '../support/project-ownership';

const LAUNCH_HUB_URL = 'https://launch-api.integration.test';
const ORG_UID = 'blt4d9e2a7c1f6b3085';
const PROJECT_UID = 'a1b2c3d4e5f60718293a4b5c';
const ENV_UID = 'd4e5f60718293a4b5c6d7e8f';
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

let config: Interfaces.Config;

function environmentOfProject() {
  return nock(LAUNCH_HUB_URL)
    .matchHeader('x-organization-uid', ORG_UID)
    .matchHeader('x-project-uid', PROJECT_UID)
    .matchHeader('x-cs-api-version', '1.0')
    .get(`/manage/projects/${PROJECT_UID}/environments/${ENV_UID}`)
    .reply(200, getFixture);
}

const SECRET_UPDATED_AT = '2026-12-03T07:53:26.577Z';

function secretsOfEnvironment(status = 200) {
  return nock(LAUNCH_HUB_URL)
    .matchHeader('x-organization-uid', ORG_UID)
    .matchHeader('x-project-uid', PROJECT_UID)
    .matchHeader('x-cs-api-version', '1.0')
    .get(`/manage/projects/${PROJECT_UID}/environments/${ENV_UID}/secrets`)
    .reply(
      status,
      status === 200
        ? { secrets: [{ key: 'STRIPE_KEY', updatedAt: SECRET_UPDATED_AT }], count: 1 }
        : { errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.READ_FORBIDDEN' }], status },
    );
}

const LIST = ['launch:variables:list', '--org', ORG_UID, '--project', PROJECT_UID, '--env', ENV_UID, '--data-dir', DATA_DIR];

describe('integration: launch:variables:list driven through oclif runCommand', () => {
  beforeAll(async () => {
    config = await loadCliConfig();
  });

  beforeEach(() => {
    process.exitCode = 0;
    routeConsoleLogToStdout();
    jest.spyOn(configHandler, 'get').mockImplementation((key: string) => CONFIG[key]);
    jest.spyOn(authHandler, 'compareOAuthExpiry').mockResolvedValue(undefined);
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID).persist();
  });

  afterEach(() => {
    process.exitCode = 0;
    nock.cleanAll();
  });

  afterAll(() => {
    process.exitCode = 0;
    nock.restore();
  });

  it('prints variables and secrets in one table with a type column and no value or escape code', async () => {
    const restoreWidth = stdoutOfWidth(200);

    try {
      const environment = environmentOfProject();
      const secrets = secretsOfEnvironment();

      const { error, stdout } = await runCommand(LIST, config);

      expect(error).toBeUndefined();
      expect(environment.isDone()).toBe(true);
      expect(secrets.isDone()).toBe(true);
      expect(stdout).toMatch(/KEY\s+\u2502\s+TYPE\s+\u2502\s+VALUE\s+\u2502\s+UPDATED/);
      expect(stdout).toContain(
        '\u2502  key1        \u2502  variable  \u2502  \u2022\u2022\u2022\u2022\u2022\u2022        \u2502  2025-11-06T07:39:53.582Z  \u2502',
      );
      expect(stdout).toContain(
        `\u2502  STRIPE_KEY  \u2502  secret    \u2502  (write-only)  \u2502  ${SECRET_UPDATED_AT}  \u2502`,
      );
      expect(stdout).not.toContain('value1');
      expect(stdout).not.toContain('\u001b[');
      expect(stdout.trimEnd().split('\n').pop()).toBe('Showing 1-2 of 2');
    } finally {
      restoreWidth();
    }
  });

  it('pages the variables and the secrets together with --limit and --skip', async () => {
    const restoreWidth = stdoutOfWidth(200);

    try {
      environmentOfProject();
      secretsOfEnvironment();

      const { error, stdout } = await runCommand([...LIST, '--limit', '1', '--skip', '1'], config);

      expect(error).toBeUndefined();
      expect(stdout).toContain('STRIPE_KEY');
      expect(stdout).not.toContain('key1');
      expect(stdout.trimEnd().split('\n').pop()).toBe('Showing 2-2 of 2');
    } finally {
      restoreWidth();
    }
  });

  it('prints the variables table and a warning, and exits 0, when the secrets cannot be read', async () => {
    const restoreWidth = stdoutOfWidth(200);

    try {
      environmentOfProject();
      const secrets = secretsOfEnvironment(403);

      const { error, stdout } = await runCommand(LIST, config);

      expect(error).toBeUndefined();
      expect(secrets.isDone()).toBe(true);
      expect(stdout).toContain('key1');
      expect(stdout).toContain('variable');
      expect(stdout).not.toContain('value1');
      expect(stdout).not.toContain('STRIPE_KEY');
      expect(stdout).not.toContain('\u001b[');
      expect(stdout.trimEnd().split('\n').pop()).toBe('Permission is needed to view the secrets of this environment.');
    } finally {
      restoreWidth();
    }
  });

  it('prints the variables table and the not-available warning when the region has no secrets route', async () => {
    environmentOfProject();
    nock(LAUNCH_HUB_URL)
      .get(`/manage/projects/${PROJECT_UID}/environments/${ENV_UID}/secrets`)
      .reply(404, { message: 'Cannot GET', statusCode: 404 });

    const { error, stdout } = await runCommand(LIST, config);

    expect(error).toBeUndefined();
    expect(stdout).toContain('key1');
    expect(stdout.trimEnd().split('\n').pop()).toBe('Secrets are not available for this environment.');
  });

  it('prints the variables table and the scope warning when the secrets read names a missing environment', async () => {
    environmentOfProject();
    nock(LAUNCH_HUB_URL)
      .get(`/manage/projects/${PROJECT_UID}/environments/${ENV_UID}/secrets`)
      .reply(404, { errors: [{ code: 'launch.ENVIRONMENT.NOT_FOUND' }], status: 404 });

    const { error, stdout } = await runCommand(LIST, config);

    expect(error).toBeUndefined();
    expect(stdout).toContain('key1');
    expect(stdout.trimEnd().split('\n').pop()).toBe('The project or environment was not found.');
  });

  it('exits 1 with the CLI wording and no value when the environment does not exist', async () => {
    nock(LAUNCH_HUB_URL)
      .get(`/manage/projects/${PROJECT_UID}/environments/${ENV_UID}`)
      .reply(404, notFoundFixture);

    const { error, stdout } = await runCommand(LIST, config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe('No environment found with that name or UID.');
    expect(stdout).not.toContain('value1');
  });

  it('exits 2 naming --env when it is missing and there is no terminal to prompt on', async () => {
    const { error } = await runCommand(
      ['launch:variables:list', '--org', ORG_UID, '--project', PROJECT_UID, '--data-dir', DATA_DIR],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toContain('Missing required value for --env');
  });

  it('rejects --limit 0 before any request is sent', async () => {
    const scope = environmentOfProject();

    const { error } = await runCommand([...LIST, '--limit', '0'], config);

    expect(error).toBeDefined();
    expect(scope.isDone()).toBe(false);
  });
});
