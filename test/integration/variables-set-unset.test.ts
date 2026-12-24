import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { authHandler, configHandler } from '@contentstack/cli-utilities';
import { settings } from '@oclif/core';
import type { Interfaces } from '@oclif/core';
import { runCommand } from '@oclif/test';
import nock from 'nock';

import cmsFixture from '../fixtures/cms-environment-variables.json';
import getFixture from '../fixtures/environment-get.json';
import { CTRL_C, answerPrompts, onTerminal } from '../support/terminal';
import { loadCliConfig, routeConsoleLogToStdout } from '../support/oclif';
import { gluedValue } from '../support/glued-value';
import { projectOwnership } from '../support/project-ownership';

const LAUNCH_HUB_URL = 'https://launch-api.integration.test';
const ORG_UID = 'blt4d9e2a7c1f6b3085';
const PROJECT_UID = 'a1b2c3d4e5f60718293a4b5c';
const ENV_UID = 'd4e5f60718293a4b5c6d7e8f';
const ENV_PATH = `/manage/projects/${PROJECT_UID}/environments/${ENV_UID}`;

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

const SCOPE = ['--org', ORG_UID, '--project', PROJECT_UID, '--env', ENV_UID];

interface Wire {
  order: string[];
  patch: unknown[];
  moved: unknown[];
  deleted: { body: string; contentType: unknown }[];
}

function scopedHub() {
  return nock(LAUNCH_HUB_URL)
    .matchHeader('x-organization-uid', ORG_UID)
    .matchHeader('x-project-uid', PROJECT_UID)
    .matchHeader('x-cs-api-version', '1.0');
}

function patchEndpoint(wire: Wire, status = 200, body: unknown = undefined) {
  return scopedHub()
    .patch(`${ENV_PATH}/variables`, (sent) => {
      wire.order.push('patch');
      wire.patch.push(sent);
      return true;
    })
    .reply(status, () => {
      if (body !== undefined) {
        return body;
      }

      const sent = wire.patch[wire.patch.length - 1] as { set?: { key: string }[] };

      return {
        environment: {
          uid: ENV_UID,
          updatedAt: getFixture.environment.updatedAt,
          environmentVariables: (sent.set ?? []).map(({ key }) => ({ key })),
        },
      };
    });
}

function moveEndpoint(sent: Wire, status = 200, body: unknown = undefined) {
  return scopedHub()
    .post(`${ENV_PATH}/secrets/from-variables`, (requestBody) => {
      sent.order.push('move');
      sent.moved.push(requestBody);
      return true;
    })
    .reply(status, () => {
      if (body !== undefined) {
        return body;
      }

      const { keys } = sent.moved[sent.moved.length - 1] as { keys: string[] };

      return { secrets: keys.map((key) => ({ key, updatedAt: '2026-12-03T07:53:26.577Z' })), count: keys.length };
    });
}

function unsetReads(wire: Wire, variableKeys: string[], secretKeys: string[], secretsRead = true) {
  scopedHub()
    .get(ENV_PATH)
    .reply(200, () => {
      wire.order.push('get');
      return {
        environment: { ...getFixture.environment, environmentVariables: variableKeys.map((key) => ({ key, value: 'value1' })) },
      };
    });

  if (!secretsRead) {
    return;
  }

  scopedHub()
    .get(`${ENV_PATH}/secrets`)
    .reply(200, () => {
      wire.order.push('secrets');
      return {
        secrets: secretKeys.map((key) => ({ key, updatedAt: '2026-12-03T07:53:26.577Z' })),
        count: secretKeys.length,
      };
    });
}

function unsetEndpoints(wire: Wire, status = 200, body: unknown = undefined) {
  unsetReads(wire, ['key1'], [], false);

  return patchEndpoint(wire, status, body);
}

function secretDeletion(wire: Wire, key: string, status = 204) {
  return scopedHub()
    .delete(`${ENV_PATH}/secrets/${key}`)
    .reply(status, function reply(_uri, requestBody) {
      wire.order.push(`delete ${key}`);
      wire.deleted.push({ body: String(requestBody), contentType: this.req.headers['content-type'] });

      return status === 204 ? '' : { errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.WRITE_FORBIDDEN' }], status };
    });
}

function secretsEndpoint(keys: string[], status = 200) {
  return scopedHub()
    .get(`${ENV_PATH}/secrets`)
    .reply(status, () =>
      status === 200
        ? { secrets: keys.map((key) => ({ key, updatedAt: '2026-12-03T07:53:26.577Z' })), count: keys.length }
        : { errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.READ_FORBIDDEN' }], status },
    );
}

const SECRET_KEY_CONFLICT = {
  errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT' }],
  status: 409,
};

function cmsEndpoint(sent: Wire) {
  return nock(LAUNCH_HUB_URL)
    .matchHeader('x-organization-uid', ORG_UID)
    .get('/manage/cms/environment-variables')
    .reply(200, () => {
      sent.order.push('cms');
      return cmsFixture;
    });
}

function envEndpoint(variableKeys: string[], stored: Record<string, string> = {}) {
  return scopedHub()
    .get(ENV_PATH)
    .reply(200, {
      environment: {
        ...getFixture.environment,
        environmentVariables: variableKeys.map((key) => ({ key, ...(key in stored ? { value: stored[key] } : {}) })),
      },
    });
}

function pipedStdin(stream: Readable): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'stdin');

  Object.defineProperty(process, 'stdin', { value: stream, configurable: true });

  return () => {
    Object.defineProperty(process, 'stdin', original as PropertyDescriptor);
  };
}

function filesIn(directory: string, except: string[] = []): string {
  return readdirSync(directory)
    .filter((name) => !except.includes(name))
    .map((name) => readFileSync(join(directory, name), 'utf8'))
    .join('\n');
}

function wire(): Wire {
  return { order: [], patch: [], moved: [], deleted: [] };
}

describe('integration: launch:variables:set and :unset driven through oclif runCommand', () => {
  let workDir: string;

  beforeAll(async () => {
    config = await loadCliConfig();
  });

  beforeEach(() => {
    process.exitCode = 0;
    workDir = mkdtempSync(join(tmpdir(), 'launch-variables-'));
    routeConsoleLogToStdout();
    jest.spyOn(configHandler, 'get').mockImplementation((key: string) => CONFIG[key]);
    jest.spyOn(authHandler, 'compareOAuthExpiry').mockResolvedValue(undefined);
    projectOwnership(LAUNCH_HUB_URL, ORG_UID, PROJECT_UID).persist();
  });

  afterEach(() => {
    process.exitCode = 0;
    rmSync(workDir, { recursive: true, force: true });
    nock.cleanAll();
  });

  afterAll(() => {
    process.exitCode = 0;
    nock.restore();
  });

  it('patches only the variables it was given, without reading the environment first', async () => {
    const sent = wire();
    const scope = patchEndpoint(sent);

    const { error, stdout } = await runCommand(
      ['launch:variables:set', ...SCOPE, '--var', 'API_URL=https://example.test', 'DEBUG=true', '--data-dir', workDir],
      config,
    );

    expect(error).toBeUndefined();
    expect(scope.isDone()).toBe(true);
    expect(sent.order).toEqual(['patch']);
    expect(sent.patch).toEqual([
      { set: [{ key: 'API_URL', value: 'https://example.test' },
        { key: 'DEBUG', value: 'true' },
      ],
      },
    ]);
    expect(stdout).toContain('\u2714 2 variables set: 2 from --var.');
    expect(stdout).not.toContain('https://example.test');
    expect(stdout).not.toContain('value1');
  });

  it('keeps every other variable when a single key is set and replaces a key that already exists', async () => {
    const sent = wire();
    patchEndpoint(sent);

    const { error } = await runCommand(['launch:variables:set', ...SCOPE, '--var', 'key1=changed', '--data-dir', workDir], config);

    expect(error).toBeUndefined();
    expect(sent.patch).toEqual([{ set: [{ key: 'key1', value: 'changed' }] }]);
  });

  it('stops --var at the next flag so --project is not swallowed as a value', async () => {
    const sent = wire();
    patchEndpoint(sent);

    const { error } = await runCommand(
      ['launch:variables:set', '--org', ORG_UID, '--var', 'A=1', 'B=2', '--project', PROJECT_UID, '--env', ENV_UID, '--data-dir', workDir],
      config,
    );

    expect(error).toBeUndefined();
    expect(sent.patch).toEqual([
      { set: [{ key: 'A', value: '1' }, { key: 'B', value: '2' }] },
    ]);
  });

  it('splits on the first equals sign and keeps a quoted value with a space whole', async () => {
    const sent = wire();
    patchEndpoint(sent);

    const { error } = await runCommand(['launch:variables:set', ...SCOPE, '--var', 'TOKEN=a=b', '"MSG=hello world"', '--data-dir', workDir], config);

    expect(error).toBeUndefined();
    expect(sent.patch).toEqual([
      { set: [{ key: 'TOKEN', value: 'a=b' },
        { key: 'MSG', value: 'hello world' },
      ],
      },
    ]);
  });

  it('reads a named dotenv file, lets --var win a collision and names the override', async () => {
    const sent = wire();
    patchEndpoint(sent);
    const file = join(workDir, 'staging.env');
    writeFileSync(file, 'API_URL=from-file\nFROM_FILE=1\n');

    const { error, stdout } = await runCommand(
      ['launch:variables:set', ...SCOPE, '--dotenv', file, '--var', 'API_URL=typed', '--data-dir', workDir],
      config,
    );

    expect(error).toBeUndefined();
    expect(sent.patch).toEqual([
      { set: [{ key: 'API_URL', value: 'typed' },
        { key: 'FROM_FILE', value: '1' },
      ],
      },
    ]);
    expect(stdout).toContain(`2 variables set: 2 from ${file}, API_URL overridden by --var.`);
  });

  it('sends a # with no space before it as part of a dotenv value and drops a comment after a space', async () => {
    const sent = wire();
    patchEndpoint(sent);
    const file = join(workDir, 'hash.env');
    writeFileSync(file, 'COLOR=#ff0000\nURL=https://x.test/#/home\nPW=p@ss#word1\nNOTE=kept # dropped\n');

    const { error } = await runCommand(['launch:variables:set', ...SCOPE, '--dotenv', file, '--data-dir', workDir], config);

    expect(error).toBeUndefined();
    expect(sent.patch).toEqual([
      { set: [{ key: 'COLOR', value: '#ff0000' },
        { key: 'URL', value: 'https://x.test/#/home' },
        { key: 'PW', value: 'p@ss#word1' },
        { key: 'NOTE', value: 'kept' },
      ],
      },
    ]);
  });

  it('exits 2 naming the file and line of a malformed dotenv line, sending no request', async () => {
    const sent = wire();
    const scope = patchEndpoint(sent);
    const file = join(workDir, 'bad.env');
    writeFileSync(file, 'A=1\nAPI_URL https://x\n');

    const { error } = await runCommand(['launch:variables:set', ...SCOPE, '--dotenv', file, '--data-dir', workDir], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toContain(`The dotenv file ${file} has an invalid format. Check that each line is KEY=value.`);
    expect(sent.order).toEqual([]);
    expect(scope.isDone()).toBe(false);
  });

  it.each([
    ['a folder', () => mkdtempSync(join(workDir, 'site-')), (path: string) => `--dotenv ${path} is a folder. Pass the path to a dotenv file.`],
    ['a path that does not exist', () => join(workDir, 'missing.env'), (path: string) => `--dotenv ${path} was not found.`],
  ])('exits 2 with one error line for --dotenv naming %s, sending no request', async (_name, makePath, wording) => {
    const sent = wire();
    const scope = patchEndpoint(sent);
    const path = makePath();

    const { error, stderr } = await runCommand(['launch:variables:set', ...SCOPE, '--dotenv', path, '--data-dir', workDir], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(stderr).toBe(`error: ${wording(path)}\n`);
    expect(stderr).not.toContain('EISDIR');
    expect(sent.order).toEqual([]);
    expect(scope.isDone()).toBe(false);
  });

  it('auto-detects .env.local under --data-dir with no source flag and names the file it chose', async () => {
    const sent = wire();
    patchEndpoint(sent);
    writeFileSync(join(workDir, '.env.local'), 'LOCAL=1\n');
    writeFileSync(join(workDir, '.env'), 'OTHER=2\n');

    const { error, stdout } = await runCommand(['launch:variables:set', ...SCOPE, '--data-dir', workDir], config);

    expect(error).toBeUndefined();
    expect(stdout).toContain(`Using variables from ${join(workDir, '.env.local')}.`);
    expect(sent.patch).toEqual([{ set: [{ key: 'LOCAL', value: '1' }] }]);
  });

  it('skips a folder named .env.local when auto-detecting and uses the .env file beside it', async () => {
    const sent = wire();
    patchEndpoint(sent);
    mkdirSync(join(workDir, '.env.local'));
    writeFileSync(join(workDir, '.env'), 'OTHER=2\n');

    const { error, stdout } = await runCommand(['launch:variables:set', ...SCOPE, '--data-dir', workDir], config);

    expect(error).toBeUndefined();
    expect(stdout).toContain(`Using variables from ${join(workDir, '.env')}.`);
    expect(stdout).not.toContain(`Using variables from ${join(workDir, '.env.local')}.`);
    expect(sent.patch).toEqual([{ set: [{ key: 'OTHER', value: '2' }] }]);
  });

  it('exits 2 saying nothing was detected when the only .env under --data-dir is a folder, sending no request', async () => {
    const sent = wire();
    const scope = patchEndpoint(sent);
    mkdirSync(join(workDir, '.env'));

    const { error, stdout } = await runCommand(['launch:variables:set', ...SCOPE, '--data-dir', workDir], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('No variables to set. Pass --var, --dotenv or --from-stack.');
    expect(stdout).not.toContain('Using variables from');
    expect(sent.order).toEqual([]);
    expect(scope.isDone()).toBe(false);
  });

  it('exits 2 naming --var, --dotenv and --from-stack when nothing is given and nothing is detected, sending no request', async () => {
    const sent = wire();
    const scope = patchEndpoint(sent);

    const { error } = await runCommand(['launch:variables:set', ...SCOPE, '--data-dir', workDir], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('No variables to set. Pass --var, --dotenv or --from-stack.');
    expect(sent.order).toEqual([]);
    expect(scope.isDone()).toBe(false);
  });

  it('exits 0 with no changes made and sends no request when the file holds nothing', async () => {
    const sent = wire();
    patchEndpoint(sent);
    const file = join(workDir, 'empty.env');
    writeFileSync(file, '# nothing\n');

    const { error, stdout } = await runCommand(['launch:variables:set', ...SCOPE, '--dotenv', file, '--data-dir', workDir], config);

    expect(error).toBeUndefined();
    expect(stdout).toContain('No changes made.');
    expect(sent.order).toEqual([]);
  });

  it('asks which sources to use on a terminal when none was given, then sets what was typed', async () => {
    const sent = wire();
    const scope = patchEndpoint(sent);
    const prompts = answerPrompts({
      'Add variables from': ['Manually add custom variables'],
      'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'API_URL=typed-value DEBUG=true',
    });

    const { error, stdout } = await onTerminal(() =>
      runCommand(['launch:variables:set', ...SCOPE, '--data-dir', workDir], config),
    );

    expect(error).toBeUndefined();
    expect(prompts.messages).toEqual(['Add variables from', 'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")']);
    expect(prompts.payloads[0]).toMatchObject({ type: 'checkbox' });
    expect((prompts.payloads[0].choices as { value: string }[]).map((choice) => choice.value)).toEqual([
      'Import variables from a stack',
      'Import variables from a dotenv file',
      'Manually add custom variables',
    ]);
    expect(scope.isDone()).toBe(true);
    expect(sent.patch).toEqual([
      { set: [{ key: 'API_URL', value: 'typed-value' },
        { key: 'DEBUG', value: 'true' },
      ],
      },
    ]);
    expect(stdout).toContain('2 variables set: 2 from manual entry.');
    expect(stdout).not.toContain('--var');
    expect(stdout).not.toContain('typed-value');
  });

  it('names the detected dotenv file in the checklist and reads the path it is given', async () => {
    const sent = wire();
    patchEndpoint(sent);
    writeFileSync(join(workDir, '.env.local'), 'FROM_FILE=1\n');
    const prompts = answerPrompts({
      'Add variables from': ['Import variables from a dotenv file'],
      'Path to the dotenv file': join(workDir, '.env.local'),
    });

    const { error } = await onTerminal(() =>
      runCommand(['launch:variables:set', ...SCOPE, '--data-dir', workDir], config),
    );

    expect(error).toBeUndefined();
    expect((prompts.payloads[0].choices as { name: string }[])[1].name).toBe(
      'Import variables from a dotenv file (.env.local found)',
    );
    expect(sent.patch).toEqual([
      { set: [{ key: 'FROM_FILE', value: '1' }] },
    ]);
  });

  it('exits 0 saying it skipped adding variables, and sends no request, when nothing is ticked on a terminal', async () => {
    const sent = wire();
    const scope = patchEndpoint(sent);
    answerPrompts({ 'Add variables from': [] });

    const { error, stdout } = await onTerminal(() =>
      runCommand(['launch:variables:set', ...SCOPE, '--data-dir', workDir], config),
    );

    expect(error).toBeUndefined();
    expect(stdout).toContain('Skipped adding variables.');
    expect(sent.order).toEqual([]);
    expect(scope.isDone()).toBe(false);
  });

  it('does not ask on a terminal when a source flag was given', async () => {
    const sent = wire();
    patchEndpoint(sent);
    const prompts = answerPrompts({});

    const { error } = await onTerminal(() =>
      runCommand(['launch:variables:set', ...SCOPE, '--var', 'A=1', '--data-dir', workDir], config),
    );

    expect(error).toBeUndefined();
    expect(prompts.messages).toEqual([]);
  });

  it('exits 2 for two bare keys without a terminal, naming --dotenv <path>, and sends no request', async () => {
    const sent = wire();
    patchEndpoint(sent);

    const { error } = await runCommand(['launch:variables:set', ...SCOPE, '--var', 'A', 'B', '--data-dir', workDir], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toContain('--dotenv <path>');
    expect(sent.order).toEqual([]);
  });

  it('asks a hidden prompt for a bare key on a terminal and never prints what was typed', async () => {
    const sent = wire();
    patchEndpoint(sent);
    const prompts = answerPrompts({ 'Value for API_KEY': 'never-printed-typed-value' });

    const { error, stdout } = await onTerminal(() =>
      runCommand(['launch:variables:set', ...SCOPE, '--var', 'API_KEY', '--data-dir', workDir], config),
    );

    expect(error).toBeUndefined();
    expect(prompts.messages).toEqual(['Value for API_KEY']);
    expect(prompts.payloads[0]).toMatchObject({ type: 'password', mask: '*' });
    expect(sent.patch).toEqual([
      { set: [{ key: 'API_KEY', value: 'never-printed-typed-value' }] },
    ]);
    expect(stdout).not.toContain('never-printed-typed-value');
  });

  it('exits 2 for an empty value before any request is sent', async () => {
    const sent = wire();
    patchEndpoint(sent);

    const { error } = await runCommand(['launch:variables:set', ...SCOPE, '--var', 'KEY=', '--data-dir', workDir], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('KEY has an empty value. Pass KEY=<value>, or remove "=" to enter the value in the terminal.');
    expect(sent.order).toEqual([]);
  });

  it('exits 1 with the CLI wording and echoes neither the request body nor any value when the PATCH is refused', async () => {
    const sent = wire();
    patchEndpoint(sent, 400, {
      errors: [
        {
          code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.BYTE_SIZE_LIMIT_REACHED',
          message: 'API_URL=never-printed-value exceeds the size limit',
        },
      ],
      status: 400,
    });

    const { error, stdout } = await runCommand(
      ['launch:variables:set', ...SCOPE, '--var', 'API_URL=never-printed-value', '--data-dir', workDir],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe(
      'The environment variables are larger than Launch allows. Remove some variables or shorten their values.',
    );
    expect(`${error?.message}${error?.stack ?? ''}${stdout}`).not.toContain('never-printed-value');
    expect(stdout).not.toContain('variables set');
  });

  it('exits 1 telling the user to run set again when another writer changed the variables first', async () => {
    const sent = wire();
    patchEndpoint(sent, 409, {
      errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }],
      status: 409,
    });

    const { error, stdout } = await runCommand(['launch:variables:set', ...SCOPE, '--var', 'A=1', '--data-dir', workDir], config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe(
      'The change was not saved because another update to this environment was in progress. Run the command again.',
    );
    expect(stdout).not.toContain('variables set');
  });

  it('exits 1 with the same advice when unset loses the race, and does not report the key as removed', async () => {
    const sent = wire();
    unsetEndpoints(sent, 409, {
      errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }],
      status: 409,
    });

    const { error, stdout } = await runCommand(['launch:variables:unset', ...SCOPE, '--key', 'key1', '--yes'], config);

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toContain('Run the command again.');
    expect(stdout).toContain('Variable key1 was not removed.');
    expect(stdout).not.toContain('Run the command again.');
    expect(stdout).not.toContain('\u2714');
  });

  it('says a permission refusal once when two variables are refused, not once per variable and again as the error', async () => {
    const sent = wire();
    unsetReads(sent, ['key1', 'key2'], [], false);
    patchEndpoint(sent, 403, { errors: [], status: 403 });

    const { error, stdout, stderr } = await runCommand(
      ['launch:variables:unset', ...SCOPE, '--key', 'key1', '--key', 'key2', '--yes'],
      config,
    );
    const reason = 'Permission denied. Ask an organization admin for access.';

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe(reason);
    expect(stdout).toContain('Variable key1 was not removed.');
    expect(stdout).toContain('Variable key2 was not removed.');
    expect(`${stdout}${stderr}`.split(reason)).toHaveLength(2);
  });

  it('exits 2 with the not-set wording when the key is gone by the time the PATCH lands', async () => {
    const sent = wire();
    unsetEndpoints(sent, 404, {
      errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND' }],
      status: 404,
    });

    const { error, stdout } = await runCommand(['launch:variables:unset', ...SCOPE, '--key', 'key1', '--yes'], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('key1 is not set in this environment.');
    expect(stdout).toContain('Variable key1 was not removed.');
    expect(stdout).not.toContain('is not set in this environment.');
    expect(stdout).not.toContain('\u2714');
  });

  it('exits 1 naming the variables and the secrets left in place when the PATCH and a DELETE both fail', async () => {
    const sent = wire();
    unsetReads(sent, ['DEBUG'], ['DB_PASSWORD']);
    patchEndpoint(sent, 404, {
      errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND' }],
      status: 404,
    });
    secretDeletion(sent, 'DB_PASSWORD', 403);

    const { error } = await runCommand(
      ['launch:variables:unset', ...SCOPE, '--key', 'DEBUG', '--key', 'DB_PASSWORD', '--yes'],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toContain('Variables left in place: DEBUG');
    expect(error?.message).toContain('Secrets left in place: DB_PASSWORD.');
  });

  it('removes only the named key with --yes, patching out only that key', async () => {
    const sent = wire();
    unsetEndpoints(sent);

    const { error, stdout } = await runCommand(['launch:variables:unset', ...SCOPE, '--key', 'key1', '--yes'], config);

    expect(error).toBeUndefined();
    expect(sent.order).toEqual(['get', 'patch']);
    expect(sent.patch).toEqual([{ unset: ['key1'] }]);
    expect(stdout).toContain('\u2714 Variable key1 removed from the "production" environment.');
    expect(stdout).not.toContain('value1');
  });

  it('works out each key kind, sending one PATCH for the variable and a bodyless DELETE for the secret', async () => {
    const sent = wire();
    const unmatched: string[] = [];
    const record = (request: { method?: string; path?: string }) => unmatched.push(`${request.method} ${request.path}`);
    nock.emitter.on('no match', record);
    unsetReads(sent, ['DEBUG'], ['DB_PASSWORD']);
    const patch = patchEndpoint(sent);
    const deletion = secretDeletion(sent, 'DB_PASSWORD');

    try {
      const { error, stdout } = await runCommand(
        ['launch:variables:unset', ...SCOPE, '--key', 'DEBUG', '--key', 'DB_PASSWORD', '--yes'],
        config,
      );

      expect(error).toBeUndefined();
      expect([patch.isDone(), deletion.isDone()]).toEqual([true, true]);
      expect(sent.order).toEqual(['get', 'secrets', 'patch', 'delete DB_PASSWORD']);
      expect(sent.patch).toEqual([{ unset: ['DEBUG'] }]);
      expect(sent.deleted).toEqual([{ body: '', contentType: undefined }]);
      expect(unmatched).toEqual([]);
      expect(stdout).toContain('\u2714 Variable DEBUG removed from the "production" environment.');
      expect(stdout).toContain('\u2714 Secret DB_PASSWORD removed from the "production" environment.');
      expect(stdout.split('\n').filter((line) => line.includes('removed'))).toHaveLength(2);
    } finally {
      nock.emitter.removeListener('no match', record);
    }
  });

  it('exits 1 naming the secret the server refused to delete, and still reports the variable removed', async () => {
    const sent = wire();
    unsetReads(sent, ['DEBUG'], ['DB_PASSWORD']);
    patchEndpoint(sent);
    secretDeletion(sent, 'DB_PASSWORD', 403);

    const { error, stdout } = await runCommand(
      ['launch:variables:unset', ...SCOPE, '--key', 'DEBUG', '--key', 'DB_PASSWORD', '--yes'],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toBe('1 of 1 secret was not removed: DB_PASSWORD.');
    expect(stdout).toContain('\u2714 Variable DEBUG removed from the "production" environment.');
    expect(stdout).toContain('Secret DB_PASSWORD was not removed: Permission is needed to change the secrets of this environment.');
    expect(sent.order).toEqual(['get', 'secrets', 'patch', 'delete DB_PASSWORD']);
  });

  it('names the variable the refused PATCH left in place, and still deletes the secret', async () => {
    const sent = wire();
    unsetReads(sent, ['DEBUG'], ['DB_PASSWORD']);
    patchEndpoint(sent, 409, {
      errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }],
      status: 409,
    });
    const deletion = secretDeletion(sent, 'DB_PASSWORD');

    const { error, stdout } = await runCommand(
      ['launch:variables:unset', ...SCOPE, '--key', 'DEBUG', '--key', 'DB_PASSWORD', '--yes'],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toContain('Run the command again.');
    expect(stdout).toContain('Variable DEBUG was not removed.');
    expect(stdout).not.toContain('The change was not saved');
    expect(stdout).toContain('\u2714 Secret DB_PASSWORD removed from the "production" environment.');
    expect(deletion.isDone()).toBe(true);
    expect(sent.order).toEqual(['get', 'secrets', 'patch', 'delete DB_PASSWORD']);
  });

  it('stops before deleting any secret when the variables PATCH gets no API answer, naming where it stopped', async () => {
    const sent = wire();
    unsetReads(sent, ['DEBUG'], ['DB_PASSWORD', 'STRIPE_KEY']);
    scopedHub().patch(`${ENV_PATH}/variables`).replyWithError({ code: 'ECONNRESET', message: 'socket hang up' });
    const deletions = [secretDeletion(sent, 'DB_PASSWORD'), secretDeletion(sent, 'STRIPE_KEY')];

    const { error, stdout } = await runCommand(
      ['launch:variables:unset', ...SCOPE, '--key', 'DEBUG', '--key', 'DB_PASSWORD', '--key', 'STRIPE_KEY', '--yes'],
      config,
    );

    expect(error?.oclif?.exit).toBe(1);
    expect(error?.message).toContain('Stopped at the variables: ');
    expect(error?.message).toContain('Removed: none.\nFailed: DEBUG.\nNot attempted: DB_PASSWORD, STRIPE_KEY.');
    expect(deletions.map((deletion) => deletion.isDone())).toEqual([false, false]);
    expect(sent.order).toEqual(['get', 'secrets']);
    expect(stdout).not.toContain('\u2714');
  });

  it('deletes only secrets without sending a variables PATCH when every key is a secret', async () => {
    const sent = wire();
    unsetReads(sent, ['DEBUG'], ['DB_PASSWORD', 'STRIPE_KEY']);
    secretDeletion(sent, 'DB_PASSWORD');
    secretDeletion(sent, 'STRIPE_KEY');

    const { error, stdout } = await runCommand(
      ['launch:variables:unset', ...SCOPE, '--key', 'DB_PASSWORD', '--key', 'STRIPE_KEY', '--yes'],
      config,
    );

    expect(error).toBeUndefined();
    expect(sent.order).toEqual(['get', 'secrets', 'delete DB_PASSWORD', 'delete STRIPE_KEY']);
    expect(sent.patch).toEqual([]);
    expect(stdout).toContain('\u2714 Secret DB_PASSWORD removed');
    expect(stdout).toContain('\u2714 Secret STRIPE_KEY removed');
  });

  it('exits 2 for a key that is neither a variable nor a secret and writes nothing, even beside a held secret', async () => {
    const sent = wire();
    unsetReads(sent, ['DEBUG'], ['DB_PASSWORD']);

    const { error } = await runCommand(
      ['launch:variables:unset', ...SCOPE, '--key', 'DB_PASSWORD', '--key', 'NOPE', '--yes'],
      config,
    );

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('NOPE is not set in this environment.');
    expect(sent.order).toEqual(['get', 'secrets']);
  });

  it('asks one question naming the variable and the secret and removes neither when the user declines', async () => {
    const sent = wire();
    unsetReads(sent, ['DEBUG'], ['DB_PASSWORD']);
    answerPrompts({
      'Are you sure you want to remove the variable DEBUG and the secret DB_PASSWORD from the "production" environment?':
        false,
    });

    const { error, stdout } = await onTerminal(() =>
      runCommand(['launch:variables:unset', ...SCOPE, '--key', 'DEBUG', '--key', 'DB_PASSWORD'], config),
    );

    expect(error?.oclif?.exit).toBe(3);
    expect(stdout).toContain('Variable DEBUG and secret DB_PASSWORD not removed.');
    expect(sent.order).toEqual(['get', 'secrets']);
  });

  it('exits 2 saying the key is not set and writes nothing when a key needs the secrets that cannot be read', async () => {
    const sent = wire();
    scopedHub().get(ENV_PATH).reply(200, getFixture);
    secretsEndpoint([], 403);
    const patch = patchEndpoint(sent);

    const { error } = await runCommand(['launch:variables:unset', ...SCOPE, '--key', 'DB_PASSWORD', '--yes'], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('DB_PASSWORD is not set in this environment.');
    expect(patch.isDone()).toBe(false);
  });

  it('removes a variable without reading the secrets, so a refused secrets read cannot block it', async () => {
    const sent = wire();
    scopedHub().get(ENV_PATH).reply(200, () => {
      sent.order.push('get');
      return getFixture;
    });
    const secrets = secretsEndpoint([], 403);
    patchEndpoint(sent);

    const { error, stdout } = await runCommand(['launch:variables:unset', ...SCOPE, '--key', 'key1', '--yes'], config);

    expect(error).toBeUndefined();
    expect(secrets.isDone()).toBe(false);
    expect(sent.order).toEqual(['get', 'patch']);
    expect(stdout).toContain('\u2714 Variable key1 removed from the "production" environment.');
  });

  it('exits 2 for a key that is not set and sends no PATCH', async () => {
    const sent = wire();
    unsetReads(sent, ['key1'], []);

    const { error } = await runCommand(['launch:variables:unset', ...SCOPE, '--key', 'NOPE', '--yes'], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe('NOPE is not set in this environment.');
    expect(sent.order).toEqual(['get', 'secrets']);
  });

  it('exits 2 naming --yes without a terminal and sends no PATCH', async () => {
    const sent = wire();
    unsetEndpoints(sent);

    const { error } = await runCommand(['launch:variables:unset', ...SCOPE, '--key', 'key1'], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toBe(
      'Removing the variable key1 from the "production" environment needs confirmation. ' +
        'Pass --yes to confirm without an interactive terminal.',
    );
    expect(sent.order).toEqual(['get']);
  });

  it('exits 3 and sends no PATCH when the user declines', async () => {
    const sent = wire();
    unsetEndpoints(sent);
    answerPrompts({ 'Are you sure you want to remove the variable key1 from the "production" environment?': false });

    const { error, stdout } = await onTerminal(() =>
      runCommand(['launch:variables:unset', ...SCOPE, '--key', 'key1'], config),
    );

    expect(error?.oclif?.exit).toBe(3);
    expect(stdout).toContain('Variable key1 not removed.');
    expect(sent.order).toEqual(['get']);
  });

  describe('with --from-stack', () => {
    const SAVED_TOKEN = randomBytes(16).toString('hex');

    beforeEach(() => {
      CONFIG.tokens = { 'my-prod': { token: SAVED_TOKEN, apiKey: 'blt9stackkey', environment: 'staging', type: 'delivery' } };
    });

    afterEach(() => {
      delete CONFIG.tokens;
    });

    it('imports through the saved alias, then patches the stack variables in', async () => {
      const sent = wire();
      cmsEndpoint(sent);
      patchEndpoint(sent);

      const { error, stdout } = await runCommand(
        ['launch:variables:set', ...SCOPE, '--from-stack', '-a', 'my-prod', '--data-dir', workDir],
        config,
      );

      expect(error).toBeUndefined();
      expect(sent.order).toEqual(['cms', 'patch']);
      expect(sent.patch).toEqual([
        { set: [{ key: 'CONTENTSTACK_API_HOST', value: 'api.integration.test' },
          { key: 'CONTENTSTACK_CDN', value: 'cdn.integration.test' },
          { key: 'CONTENTSTACK_API_KEY', value: 'blt9stackkey' },
          { key: 'CONTENTSTACK_DELIVERY_TOKEN', value: SAVED_TOKEN },
          { key: 'CONTENTSTACK_ENVIRONMENT', value: 'staging' },
        ],
        },
      ]);
      expect(stdout).toContain('Using the saved delivery token "my-prod" (environment staging).');
      expect(stdout).toContain('5 variables set: 5 from stack.');
      expect(stdout).not.toContain(SAVED_TOKEN);
    });

    it('lets a typed --var override a stack value and names the override', async () => {
      const sent = wire();
      cmsEndpoint(sent);
      patchEndpoint(sent);

      const { error, stdout } = await runCommand(
        ['launch:variables:set', ...SCOPE, '--from-stack', '--alias', 'my-prod', '--var', 'CONTENTSTACK_ENVIRONMENT=production', '--data-dir', workDir],
        config,
      );

      expect(error).toBeUndefined();
      expect((sent.patch[0] as { set: { key: string; value: string }[] }).set.at(-1)).toEqual({
        key: 'CONTENTSTACK_ENVIRONMENT',
        value: 'production',
      });
      expect(stdout).toContain('CONTENTSTACK_ENVIRONMENT overridden by --var');
    });

    it('exits 2 naming --alias when there is no terminal and no alias, sending no request', async () => {
      const sent = wire();
      cmsEndpoint(sent);
      patchEndpoint(sent);

      const { error } = await runCommand(['launch:variables:set', ...SCOPE, '--from-stack', '--data-dir', workDir], config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toBe('--alias is required with --from-stack.');
      expect(sent.order).toEqual([]);
    });

    it('exits 2 for an alias nothing is saved under, sending no request', async () => {
      const sent = wire();
      cmsEndpoint(sent);
      patchEndpoint(sent);

      const { error } = await runCommand(
        ['launch:variables:set', ...SCOPE, '--from-stack', '--alias', 'gone', '--data-dir', workDir],
        config,
      );

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('No delivery token is saved as "gone".');
      expect(sent.order).toEqual([]);
    });

    it('exits 2 when --alias is given without --from-stack, sending no request', async () => {
      const sent = wire();
      cmsEndpoint(sent);
      patchEndpoint(sent);

      const { error } = await runCommand(
        ['launch:variables:set', ...SCOPE, '--alias', 'my-prod', '--var', 'A=1', '--data-dir', workDir],
        config,
      );

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toBe('--alias is only used with --from-stack.');
      expect(sent.order).toEqual([]);
    });
  });

  describe('with --secret', () => {
    let onWire: string[];
    let restoreStdin: (() => void) | undefined;
    let debugBefore: boolean;

    function setArgs(...args: string[]): string[] {
      return ['launch:variables:set', ...SCOPE, ...args, '--data-dir', workDir];
    }

    function pipe(text: string): void {
      restoreStdin = pipedStdin(Readable.from([text]));
    }

    function pipeCountingReads(): string[] {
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

    function endpoints(
      options: { variables?: string[]; secrets?: string[]; patch?: Wire; stored?: Record<string, string> } = {},
    ) {
      const sent = options.patch ?? wire();

      return {
        sent,
        environment: envEndpoint(options.variables ?? [], options.stored),
        secrets: secretsEndpoint(options.secrets ?? []),
        patch: patchEndpoint(sent),
        move: moveEndpoint(sent),
      };
    }

    function leaked(value: string, result: { error?: Error; stdout: string; stderr: string }): boolean {
      return `${result.error?.message ?? ''}${result.error?.stack ?? ''}${result.stdout}${result.stderr}`.includes(
        value,
      );
    }

    beforeEach(() => {
      onWire = [];
      debugBefore = settings.debug === true;
      nock.emitter.on('no match', (request: { method?: string; path?: string }) => {
        onWire.push(`${request.method ?? 'UNKNOWN'} ${request.path ?? ''}`);
      });
    });

    afterEach(() => {
      restoreStdin?.();
      restoreStdin = undefined;
      settings.debug = debugBefore;
      nock.emitter.removeAllListeners('no match');
    });

    it('documents the move and --yes in the help of launch:variables:set', async () => {
      const { error, stdout } = await runCommand(['launch:variables:set', '--help'], config);
      const help = stdout.replace(/\s+/g, ' ');

      expect(error).toBeUndefined();
      expect(help).toContain(
        "write-only, the value can't be read back. Replaces the value if KEY is already a secret. " +
          'Moves KEY to secrets if it is a variable.',
      );
      expect(help).toContain('--yes');
      expect(help).toContain('Move variables to secrets without a prompt');
      expect(help).not.toContain('Skip the confirmation prompt');
    });

    it.each([['launch:projects:create'], ['launch:env:create']])(
      'keeps the move out of the --secret help of %s',
      async (command) => {
        const { error, stdout } = await runCommand([command, '--help'], config);
        const help = stdout.replace(/\s+/g, ' ');

        expect(error).toBeUndefined();
        expect(help).toContain('--secret');
        expect(help).not.toContain('Moves KEY to secrets');
        expect(help).not.toContain('move variables to secrets');
      },
    );

    it('leaves the --yes help of launch:projects:delete as it was', async () => {
      const { error, stdout } = await runCommand(['launch:projects:delete', '--help'], config);
      const help = stdout.replace(/\s+/g, ' ');

      expect(error).toBeUndefined();
      expect(help).toContain('--yes');
      expect(help).toContain('Skip the confirmation prompt');
      expect(help).not.toContain('move variables to secrets');
    });

    it('names the held secret and exits 1 when an auto-detected .env holds its key, printing no value', async () => {
      const value = gluedValue();
      const sent = wire();
      const patch = patchEndpoint(sent, 409, SECRET_KEY_CONFLICT);
      const secrets = secretsEndpoint(['STRIPE_KEY', 'DB_PASSWORD']);
      writeFileSync(join(workDir, '.env'), `API_URL=https://example.test\nSTRIPE_KEY=${value}\n`);

      const { error, stdout, stderr } = await runCommand(['launch:variables:set', ...SCOPE, '--data-dir', workDir], config);

      expect(error?.oclif?.exit).toBe(1);
      expect(error?.message).toBe('STRIPE_KEY is a secret. Use --secret STRIPE_KEY to replace its value.');
      expect(sent.patch).toEqual([
        { set: [{ key: 'API_URL', value: 'https://example.test' }, { key: 'STRIPE_KEY', value }] },
      ]);
      expect(patch.isDone()).toBe(true);
      expect(secrets.isDone()).toBe(true);
      expect(`${error?.message}${error?.stack ?? ''}${stdout}${stderr}`).not.toContain(value);
      expect(stdout).not.toContain('variables set');
    });

    it('names the held secret and exits 1 when --var holds its key, printing no value', async () => {
      const value = gluedValue();
      const sent = wire();
      patchEndpoint(sent, 409, SECRET_KEY_CONFLICT);
      const secrets = secretsEndpoint(['STRIPE_KEY']);

      const { error, stdout, stderr } = await runCommand(
        ['launch:variables:set', ...SCOPE, '--var', `STRIPE_KEY=${value}`, '--data-dir', workDir],
        config,
      );

      expect(error?.oclif?.exit).toBe(1);
      expect(error?.message).toBe('STRIPE_KEY is a secret. Use --secret STRIPE_KEY to replace its value.');
      expect(secrets.isDone()).toBe(true);
      expect(`${error?.message}${error?.stack ?? ''}${stdout}${stderr}`).not.toContain(value);
    });

    it('keeps the API message for a conflict that no set key explains, without reading the environment again', async () => {
      const value = gluedValue();
      const sent = wire();
      pipe(`${value}\n`);
      envEndpoint([]);
      secretsEndpoint([]);
      patchEndpoint(sent, 409, {
        errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT', message: 'That key already exists.' }],
        status: 409,
      });
      const reread = envEndpoint(['UNRELATED']);

      const result = await runCommand(setArgs('--secret', 'STRIPE_KEY'), config);

      expect(result.error?.oclif?.exit).toBe(1);
      expect(result.error?.message).toBe('That key already exists.');
      expect(reread.isDone()).toBe(false);
      expect(leaked(value, result)).toBe(false);
    });

    it('shows the API message when the secrets cannot be read after the conflict', async () => {
      const value = gluedValue();
      const sent = wire();
      patchEndpoint(sent, 409, {
        errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT', message: 'That key is held as a secret.' }],
        status: 409,
      });
      const secrets = secretsEndpoint([], 403);

      const { error, stdout, stderr } = await runCommand(
        ['launch:variables:set', ...SCOPE, '--var', `STRIPE_KEY=${value}`, '--data-dir', workDir],
        config,
      );

      expect(error?.oclif?.exit).toBe(1);
      expect(error?.message).toBe('That key is held as a secret.');
      expect(secrets.isDone()).toBe(true);
      expect(`${error?.message}${error?.stack ?? ''}${stdout}${stderr}`).not.toContain(value);
    });

    it('keeps the run-again wording for a concurrent update and reads no secrets', async () => {
      const sent = wire();
      patchEndpoint(sent, 409, {
        errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }],
        status: 409,
      });
      const secrets = secretsEndpoint(['STRIPE_KEY']);

      const { error } = await runCommand(['launch:variables:set', ...SCOPE, '--var', 'A=1', '--data-dir', workDir], config);

      expect(error?.oclif?.exit).toBe(1);
      expect(error?.message).toBe(
        'The change was not saved because another update to this environment was in progress. Run the command again.',
      );
      expect(secrets.isDone()).toBe(false);
    });

    it.each([
      ['on a terminal', true],
      ['without a terminal', false],
    ])('exits 2 when the secret flag is given a key with a value attached %s, echoing no value, asking nothing and sending nothing', async (_label, terminal) => {
      const value = gluedValue();
      const prompts = answerPrompts({});
      const wired = endpoints();

      const run = () => runCommand(setArgs('--secret', `STRIPE_KEY=${value}`), config);
      const result = terminal ? await onTerminal(run) : await run();

      expect(result.error?.oclif?.exit).toBe(2);
      expect(result.error?.message).toBe(
        '--secret takes a key only. Give the value at the prompt, on standard input or with --dotenv.',
      );
      expect(leaked(value, result)).toBe(false);
      expect(prompts.messages).toEqual([]);
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone()]).toEqual([false, false, false]);
      expect(onWire).toEqual([]);
    });

    it('exits 2 for a --secret token with a value after a space, naming neither the key nor the value, sending nothing', async () => {
      const value = gluedValue();
      const prompts = answerPrompts({});
      const wired = endpoints();

      const result = await onTerminal(() => runCommand(setArgs('--secret', `"DB_PASSWORD ${value}"`), config));

      expect(result.error?.oclif?.exit).toBe(2);
      expect(result.error?.message).toBe(
        '--secret takes a key made of letters, digits, _, . and -, starting with a letter or _. ' +
          'Give the value at the prompt, on standard input or with --dotenv.',
      );
      expect(leaked(value, result)).toBe(false);
      expect(leaked('DB_PASSWORD', result)).toBe(false);
      expect(prompts.messages).toEqual([]);
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone()]).toEqual([false, false, false]);
      expect(onWire).toEqual([]);
    });

    it('exits 2 for --dotenv - on a terminal, asking to pipe the dotenv text in, reading and sending nothing', async () => {
      const prompts = answerPrompts({});
      const wired = endpoints();

      const { error } = await onTerminal(() => runCommand(setArgs('--dotenv', '-', '--secret', 'STRIPE_KEY'), config));

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('--dotenv - reads the dotenv text from standard input, and this is a terminal.');
      expect(error?.message).toContain('Pipe it in');
      expect(prompts.messages).toEqual([]);
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone()]).toEqual([false, false, false]);
      expect(onWire).toEqual([]);
    });

    it('exits 1 naming a --var key that is a held secret before any prompt, sending no PATCH', async () => {
      const value = gluedValue();
      const prompts = answerPrompts({});
      const wired = endpoints({ secrets: ['STRIPE_KEY'] });

      const result = await onTerminal(() =>
        runCommand(setArgs('--var', `STRIPE_KEY=${value}`, '--secret', 'DB_PASSWORD'), config),
      );

      expect(result.error?.oclif?.exit).toBe(1);
      expect(result.error?.message).toBe('STRIPE_KEY is a secret. Use --secret STRIPE_KEY to replace its value.');
      expect(leaked(value, result)).toBe(false);
      expect(prompts.messages).toEqual([]);
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone()]).toEqual([true, true, false]);
      expect(onWire).toEqual([]);
    });

    it('exits 2 for a value typed after the --secret key, not taking it for a second key, echoing it nowhere', async () => {
      const value = gluedValue();
      const prompts = answerPrompts({});
      const wired = endpoints();

      const result = await onTerminal(() => runCommand(setArgs('--secret', 'STRIPE_KEY', value), config));

      expect(result.error?.oclif?.exit).toBe(2);
      expect(leaked(value, result)).toBe(false);
      expect(prompts.messages).toEqual([]);
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone()]).toEqual([false, false, false]);
      expect(onWire).toEqual([]);
    });

    it('reads one piped value without a terminal, drops its newline and sends one PATCH with only secrets', async () => {
      const value = gluedValue();
      pipe(`${value}\n`);
      const wired = endpoints();

      const { error, stdout, stderr } = await runCommand(setArgs('--secret', 'STRIPE_KEY'), config);

      expect(error).toBeUndefined();
      expect(wired.sent.order).toEqual(['patch']);
      expect(wired.sent.patch).toEqual([{ secrets: [{ key: 'STRIPE_KEY', value }] }]);
      expect(stdout).toContain('✔ 1 secret added: STRIPE_KEY');
      expect(`${stdout}${stderr}`).not.toContain(value);
      expect(onWire).toEqual([]);
    });

    it('replaces a held secret on a terminal with no confirmation', async () => {
      const typed = gluedValue();
      const prompts = answerPrompts({ 'Value for STRIPE_KEY': typed });
      const wired = endpoints({ secrets: ['STRIPE_KEY'] });

      const { error, stdout } = await onTerminal(() => runCommand(setArgs('--secret', 'STRIPE_KEY'), config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual(['Value for STRIPE_KEY']);
      expect(wired.sent.patch).toEqual([{ secrets: [{ key: 'STRIPE_KEY', value: typed }] }]);
      expect(stdout).toContain('✔ 1 secret updated: STRIPE_KEY');
      expect(onWire).toEqual([]);
    });

    it('replaces a held secret piped without a terminal and without --yes', async () => {
      const piped = gluedValue();
      pipe(piped);
      const wired = endpoints({ secrets: ['STRIPE_KEY'] });

      const { error, stdout } = await runCommand(setArgs('--secret', 'STRIPE_KEY'), config);

      expect(error).toBeUndefined();
      expect(wired.sent.patch).toEqual([{ secrets: [{ key: 'STRIPE_KEY', value: piped }] }]);
      expect(stdout).toContain('✔ 1 secret updated: STRIPE_KEY');
      expect(onWire).toEqual([]);
    });

    it('sets every secret of one run from a --dotenv - stream, with no prompt and no variable', async () => {
      const stripe = gluedValue();
      const password = gluedValue();
      pipe(`STRIPE_KEY=${stripe}\nDB_PASSWORD=${password}\n`);
      const wired = endpoints();

      const { error, stdout } = await runCommand(
        setArgs('--dotenv', '-', '--secret', 'STRIPE_KEY,DB_PASSWORD'),
        config,
      );

      expect(error).toBeUndefined();
      expect(wired.sent.patch).toEqual([
        {
          secrets: [
            { key: 'STRIPE_KEY', value: stripe },
            { key: 'DB_PASSWORD', value: password },
          ],
        },
      ]);
      expect(stdout).toContain('✔ 2 secrets added: STRIPE_KEY, DB_PASSWORD');
      expect(onWire).toEqual([]);
    });

    it('exits 2 naming a --dotenv - key that --secret does not name, writing nothing and printing no value', async () => {
      const stripe = gluedValue();
      const password = gluedValue();
      pipe(`STRIPE_KEY=${stripe}\nDB_PASSWORD=${password}\n`);
      const wired = endpoints();

      const result = await runCommand(setArgs('--dotenv', '-', '--secret', 'STRIPE_KEY'), config);

      expect(result.error?.oclif?.exit).toBe(2);
      expect(result.error?.message).toContain('holds DB_PASSWORD, which is not named in --secret');
      expect(result.error?.message).not.toContain('STRIPE_KEY,');
      expect(leaked(stripe, result)).toBe(false);
      expect(leaked(password, result)).toBe(false);
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone()]).toEqual([true, true, false]);
      expect(wired.sent.patch).toEqual([]);
      expect(onWire).toEqual([]);
    });

    it('takes secrets from a --dotenv file and leaves the secret keys out of set', async () => {
      const stripe = gluedValue();
      const password = gluedValue();
      const path = join(workDir, 'ci.env');
      writeFileSync(path, `API_URL=https://x\nSTRIPE_KEY=${stripe}\nDB_PASSWORD=${password}\n`);
      const wired = endpoints();

      const { error } = await runCommand(setArgs('--dotenv', path, '--secret', 'STRIPE_KEY,DB_PASSWORD'), config);

      expect(error).toBeUndefined();
      expect(wired.sent.patch).toEqual([
        {
          set: [{ key: 'API_URL', value: 'https://x' }],
          secrets: [
            { key: 'STRIPE_KEY', value: stripe },
            { key: 'DB_PASSWORD', value: password },
          ],
        },
      ]);
    });

    it('exits 2 naming --dotenv - when a second key needs stdin, reading no stdin and writing nothing', async () => {
      const reads = pipeCountingReads();
      const wired = endpoints();

      const { error } = await runCommand(setArgs('--secret', 'STRIPE_KEY,DB_PASSWORD'), config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('--dotenv -');
      expect(reads).toEqual([]);
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone()]).toEqual([true, true, false]);
      expect(onWire).toEqual([]);
    });

    it('exits 2 for --secret with a bare --var KEY without a terminal, reading nothing and sending nothing', async () => {
      const reads = pipeCountingReads();
      const wired = endpoints();

      const { error } = await runCommand(setArgs('--secret', 'STRIPE_KEY', '--var', 'API_TOKEN'), config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('API_TOKEN has no value');
      expect(reads).toEqual([]);
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone()]).toEqual([false, false, false]);
      expect(onWire).toEqual([]);
    });

    it.each([
      ['on a terminal', true],
      ['without a terminal', false],
    ])('exits 2 for a key in both --var KEY=value and --secret %s, naming the key and not the value', async (_label, terminal) => {
      const value = gluedValue();
      const prompts = answerPrompts({});
      const wired = endpoints();

      const run = () => runCommand(setArgs('--var', `STRIPE_KEY=${value}`, '--secret', 'STRIPE_KEY'), config);
      const result = terminal ? await onTerminal(run) : await run();

      expect(result.error?.oclif?.exit).toBe(2);
      expect(result.error?.message).toContain('STRIPE_KEY is in both --var and --secret');
      expect(leaked(value, result)).toBe(false);
      expect(prompts.messages).toEqual([]);
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone()]).toEqual([false, false, false]);
      expect(onWire).toEqual([]);
    });

    it('exits 2 naming the key and --yes for a move without a terminal and without --yes, before any write or stdin read', async () => {
      const reads = pipeCountingReads();
      const wired = endpoints({ variables: ['LEGACY_TOKEN'] });

      const { error } = await runCommand(setArgs('--secret', 'LEGACY_TOKEN'), config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toContain('LEGACY_TOKEN');
      expect(error?.message).toContain('--yes');
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone(), wired.move.isDone()]).toEqual([
        true,
        true,
        false,
        false,
      ]);
      expect(reads).toEqual([]);
      expect(onWire).toEqual([]);
    });

    it('exits 2 for a move without --yes even when a --dotenv file gives the key a value', async () => {
      const value = gluedValue();
      const path = join(workDir, 'ci.env');
      writeFileSync(path, `LEGACY_TOKEN=${value}\n`);
      const reads = pipeCountingReads();
      const wired = endpoints({ variables: ['LEGACY_TOKEN'] });

      const result = await runCommand(setArgs('--dotenv', path, '--secret', 'LEGACY_TOKEN'), config);

      expect(result.error?.oclif?.exit).toBe(2);
      expect(result.error?.message).toContain('LEGACY_TOKEN');
      expect(result.error?.message).toContain('--yes');
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone(), wired.move.isDone()]).toEqual([
        true,
        true,
        false,
        false,
      ]);
      expect(reads).toEqual([]);
      expect(leaked(value, result)).toBe(false);
      expect(onWire).toEqual([]);
    });

    it('moves a variable with --yes without a terminal, never reading stdin and keeping its stored value', async () => {
      const reads = pipeCountingReads();
      const wired = endpoints({ variables: ['LEGACY_TOKEN'] });

      const { error, stdout } = await runCommand(setArgs('--secret', 'LEGACY_TOKEN', '--yes'), config);

      expect(error).toBeUndefined();
      expect(reads).toEqual([]);
      expect(wired.patch.isDone()).toBe(false);
      expect(wired.sent.order).toEqual(['move']);
      expect(wired.sent.moved).toEqual([{ keys: ['LEGACY_TOKEN'] }]);
      expect(stdout).toContain('✔ 1 variable moved to secrets: LEGACY_TOKEN');
      expect(onWire).toEqual([]);
    });

    it('moves a variable on a terminal keeping its value: one PATCH, then one POST with the key only, one line per kind', async () => {
      const stripe = gluedValue();
      const password = gluedValue();
      const question = "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.";
      const prompts = answerPrompts({
        'Value for STRIPE_KEY (1/2)': stripe,
        'Value for DB_PASSWORD (2/2)': password,
        [question]: 'keep',
      });
      const wired = endpoints({ variables: ['LEGACY_TOKEN'], secrets: ['DB_PASSWORD'] });

      const { error, stdout, stderr } = await onTerminal(() =>
        runCommand(setArgs('--var', 'API_URL=https://x', '--secret', 'STRIPE_KEY,DB_PASSWORD,LEGACY_TOKEN'), config),
      );

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual([question, 'Value for STRIPE_KEY (1/2)', 'Value for DB_PASSWORD (2/2)']);
      expect(wired.sent.order).toEqual(['patch', 'move']);
      expect(wired.sent.patch).toEqual([
        {
          set: [{ key: 'API_URL', value: 'https://x' }],
          secrets: [
            { key: 'STRIPE_KEY', value: stripe },
            { key: 'DB_PASSWORD', value: password },
          ],
        },
      ]);
      expect(wired.sent.moved).toEqual([{ keys: ['LEGACY_TOKEN'] }]);
      expect(stdout).toContain('✔ 1 variable set: API_URL\n');
      expect(stdout).toContain('✔ 1 secret added: STRIPE_KEY\n');
      expect(stdout).toContain('✔ 1 secret updated: DB_PASSWORD\n');
      expect(stdout).toContain('✔ 1 variable moved to secrets: LEGACY_TOKEN\n');
      expect(`${stdout}${stderr}`).not.toContain(stripe);
      expect(`${stdout}${stderr}`).not.toContain(password);
      expect(onWire).toEqual([]);
    });

    it('keeps a move out of the PATCH and moves it afterwards when a --dotenv - stream lacks its key', async () => {
      const stripe = gluedValue();
      const password = gluedValue();
      pipe(`STRIPE_KEY=${stripe}\nDB_PASSWORD=${password}\n`);
      const wired = endpoints({ variables: ['LEGACY_TOKEN'] });

      const result = await runCommand(
        setArgs('--var', 'API_URL=https://x', '--dotenv', '-', '--secret', 'STRIPE_KEY,DB_PASSWORD,LEGACY_TOKEN', '--yes'),
        config,
      );

      expect(result.error).toBeUndefined();
      expect(result.error?.message).toBeUndefined();
      expect(wired.sent.order).toEqual(['patch', 'move']);
      expect(wired.sent.patch).toEqual([
        {
          set: [{ key: 'API_URL', value: 'https://x' }],
          secrets: [
            { key: 'STRIPE_KEY', value: stripe },
            { key: 'DB_PASSWORD', value: password },
          ],
        },
      ]);
      expect(wired.sent.moved).toEqual([{ keys: ['LEGACY_TOKEN'] }]);
      expect(leaked(stripe, result)).toBe(false);
      expect(leaked(password, result)).toBe(false);
      expect(onWire).toEqual([]);
    });

    it('exits 1 after the PATCH when the move is refused, printing what was saved and the key that stayed a variable', async () => {
      const value = gluedValue();
      pipe(`${value}\n`);
      const sent = wire();
      envEndpoint(['LEGACY_TOKEN']);
      secretsEndpoint([]);
      patchEndpoint(sent);
      moveEndpoint(sent, 403, { errors: [{ code: 'launch.FORBIDDEN_RESOURCE' }], status: 403 });

      const result = await runCommand(
        setArgs('--var', 'API_URL=https://x', '--secret', 'NEW_KEY,LEGACY_TOKEN', '--yes'),
        config,
      );
      const reason = 'Permission is needed to change the secrets of this environment.';

      expect(sent.order).toEqual(['patch', 'move']);
      expect(result.error?.oclif?.exit).toBe(1);
      expect(result.error?.message).toBe(reason);
      expect(result.stdout).toContain('✔ 1 variable set: API_URL');
      expect(result.stdout).toContain('✔ 1 secret added: NEW_KEY');
      expect(result.stdout).toContain('LEGACY_TOKEN was not moved to secrets.');
      expect(result.stdout).not.toContain('✔ 1 variable moved to secrets');
      expect(`${result.stdout}${result.stderr}`.split(reason)).toHaveLength(2);
      expect(leaked(value, result)).toBe(false);
      expect(onWire).toEqual([]);
    });

    it('exits 1 with the run-again wording and no move when the PATCH of a run with a move is a concurrent update', async () => {
      pipe(`${gluedValue()}\n`);
      const sent = wire();
      envEndpoint(['LEGACY_TOKEN']);
      secretsEndpoint([]);
      patchEndpoint(sent, 409, {
        errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }],
        status: 409,
      });
      const move = moveEndpoint(sent);

      const { error, stdout } = await runCommand(setArgs('--secret', 'NEW_KEY,LEGACY_TOKEN', '--yes'), config);

      expect(error?.oclif?.exit).toBe(1);
      expect(error?.message).toBe(
        'The change was not saved because another update to this environment was in progress. Run the command again.',
      );
      expect(sent.order).toEqual(['patch']);
      expect(move.isDone()).toBe(false);
      expect(stdout).not.toMatch(/ set| added| updated| moved/);
      expect(onWire).toEqual([]);
    });

    it('exits 1 with the run-again wording when the move itself is a concurrent update', async () => {
      const sent = wire();
      envEndpoint(['LEGACY_TOKEN']);
      secretsEndpoint([]);
      const patch = patchEndpoint(sent);
      moveEndpoint(sent, 409, { errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }] });

      const { error, stdout } = await runCommand(setArgs('--secret', 'LEGACY_TOKEN', '--yes'), config);

      expect(error?.oclif?.exit).toBe(1);
      expect(error?.message).toMatch(/Run the command again\.$/);
      expect(patch.isDone()).toBe(false);
      expect(sent.order).toEqual(['move']);
      expect(stdout).not.toContain('✔ 1 variable moved to secrets');
    });

    it('exits 2 naming the key when the stored value of a move is empty, before any write or stdin read', async () => {
      const reads = pipeCountingReads();
      const wired = endpoints({ variables: ['LEGACY_TOKEN'], stored: { LEGACY_TOKEN: '' } });

      const { error } = await runCommand(setArgs('--secret', 'LEGACY_TOKEN', '--yes'), config);

      expect(error?.oclif?.exit).toBe(2);
      expect(error?.message).toBe("LEGACY_TOKEN can't become a secret because its stored value is empty.");
      expect([wired.environment.isDone(), wired.secrets.isDone(), wired.patch.isDone(), wired.move.isDone()]).toEqual([
        true,
        true,
        false,
        false,
      ]);
      expect(reads).toEqual([]);
      expect(onWire).toEqual([]);
    });

    it('moves a variable whose stored value is empty in the one PATCH when a --dotenv file gives a new value', async () => {
      const value = gluedValue();
      const path = join(workDir, 'ci.env');
      writeFileSync(path, `LEGACY_TOKEN=${value}\n`);
      const wired = endpoints({ variables: ['LEGACY_TOKEN'], stored: { LEGACY_TOKEN: '' } });

      const result = await runCommand(setArgs('--dotenv', path, '--secret', 'LEGACY_TOKEN', '--yes'), config);

      expect(result.error).toBeUndefined();
      expect(wired.sent.order).toEqual(['patch']);
      expect(wired.sent.patch).toEqual([{ secrets: [{ key: 'LEGACY_TOKEN', value }] }]);
      expect(wired.move.isDone()).toBe(false);
      expect(result.stdout).toContain('✔ 1 variable moved to secrets: LEGACY_TOKEN');
      expect(leaked(value, result)).toBe(false);
      expect(onWire).toEqual([]);
    });

    it('exits 1 saying what was saved and that the move did not happen when the move is a concurrent update after the PATCH', async () => {
      pipe(`${gluedValue()}\n`);
      const sent = wire();
      envEndpoint(['LEGACY_TOKEN']);
      secretsEndpoint([]);
      patchEndpoint(sent);
      moveEndpoint(sent, 409, { errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }] });

      const { error, stdout, stderr } = await runCommand(setArgs('--secret', 'NEW_KEY,LEGACY_TOKEN', '--yes'), config);

      expect(sent.order).toEqual(['patch', 'move']);
      expect(error?.oclif?.exit).toBe(1);
      expect(error?.message).toBe(
        "Another change to this environment's variables and secrets landed at the same moment. " +
          'What this run saved stays saved, but the move to secrets did not happen. ' +
          'Run the command again for the keys that were not moved.',
      );
      expect(`${stdout}${stderr}`).not.toContain('nothing was changed');
      expect(stdout).toContain('✔ 1 secret added: NEW_KEY');
      expect(stdout).toContain('LEGACY_TOKEN was not moved to secrets.');
      expect(stdout).not.toContain('✔ 1 variable moved to secrets');
      expect(onWire).toEqual([]);
    });

    it('exits 3 when Ctrl-C answers the move question, writing nothing', async () => {
      const question = "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.";
      answerPrompts({ [question]: CTRL_C });
      const wired = endpoints({ variables: ['LEGACY_TOKEN'] });

      const { error } = await onTerminal(() => runCommand(setArgs('--secret', 'LEGACY_TOKEN'), config));

      expect(error?.oclif?.exit).toBe(3);
      expect([wired.patch.isDone(), wired.move.isDone()]).toEqual([false, false]);
      expect(onWire).toEqual([]);
    });

    it('sends one PATCH with the variables and both secrets, asks numbered prompts and prints three lines', async () => {
      const stripe = gluedValue();
      const password = gluedValue();
      const prompts = answerPrompts({
        'Value for STRIPE_KEY (1/2)': stripe,
        'Value for DB_PASSWORD (2/2)': password,
      });
      const wired = endpoints({ secrets: ['DB_PASSWORD'] });

      const { error, stdout, stderr } = await onTerminal(() =>
        runCommand(setArgs('--var', 'API_URL=https://x', '--secret', 'STRIPE_KEY,DB_PASSWORD'), config),
      );

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual(['Value for STRIPE_KEY (1/2)', 'Value for DB_PASSWORD (2/2)']);
      expect(wired.sent.order).toEqual(['patch']);
      expect(wired.sent.patch).toEqual([
        {
          set: [{ key: 'API_URL', value: 'https://x' }],
          secrets: [
            { key: 'STRIPE_KEY', value: stripe },
            { key: 'DB_PASSWORD', value: password },
          ],
        },
      ]);
      expect(stdout).toContain('✔ 1 variable set: API_URL\n');
      expect(stdout).toContain('✔ 1 secret added: STRIPE_KEY\n');
      expect(stdout).toContain('✔ 1 secret updated: DB_PASSWORD\n');
      expect(`${stdout}${stderr}`).not.toContain(stripe);
      expect(`${stdout}${stderr}`).not.toContain(password);
      expect(onWire).toEqual([]);
    });

    it('exits 1 with the run-again wording, prints no result line and tries nothing else when the one PATCH is refused', async () => {
      pipe(`${gluedValue()}\n`);
      const sent = wire();
      envEndpoint([]);
      secretsEndpoint([]);
      patchEndpoint(sent, 409, {
        errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }],
        status: 409,
      });

      const { error, stdout } = await runCommand(
        setArgs('--var', 'API_URL=https://x', '--secret', 'STRIPE_KEY'),
        config,
      );

      expect(error?.oclif?.exit).toBe(1);
      expect(error?.message).toBe(
        'The change was not saved because another update to this environment was in progress. Run the command again.',
      );
      expect(stdout).not.toMatch(/ set| added| updated/);
      expect(sent.order).toEqual(['patch']);
      expect(onWire).toEqual([]);
    });

    it('prints no value in stdout, stderr or the debug fallback when the PATCH is refused with debug on', async () => {
      const value = gluedValue();
      settings.debug = true;
      pipe(`${value}\n`);
      const sent = wire();
      envEndpoint([]);
      secretsEndpoint([]);
      patchEndpoint(sent, 400, {
        errors: [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.VALUE.INVALID', message: `rejected ${value}` }],
        status: 400,
      });

      const result = await runCommand(setArgs('--secret', 'STRIPE_KEY'), config);

      expect(result.error).toBeDefined();
      expect(result.error?.oclif?.exit).not.toBe(0);
      expect(sent.patch).toEqual([{ secrets: [{ key: 'STRIPE_KEY', value }] }]);
      expect(leaked(value, result)).toBe(false);
    });

    it('lists the --secret flag with both help sentences', async () => {
      const { error, stdout } = await runCommand(['launch:variables:set', '--help'], config);
      const help = stdout.replace(/\s+/g, ' ');

      expect(error).toBeUndefined();
      expect(help).toContain('--secret=<value>...');
      expect(help).toContain('variable, the value can be read in the UI');
      expect(help).toContain("write-only, the value can't be read back. Replaces the value if KEY is already a secret.");
      expect(help).toContain('launch:variables:set');
      expect(help).toMatch(/--secret STRIPE_KEY/);
    });

    it('does not open the source chooser or read .env on a terminal when only --secret is given', async () => {
      const value = gluedValue();
      writeFileSync(join(workDir, '.env'), 'API_URL=https://x\n');
      const prompts = answerPrompts({ 'Value for STRIPE_KEY': value });
      const wired = endpoints();

      const { error, stdout } = await onTerminal(() => runCommand(setArgs('--secret', 'STRIPE_KEY'), config));

      expect(error).toBeUndefined();
      expect(prompts.messages).toEqual(['Value for STRIPE_KEY']);
      expect(wired.sent.patch).toEqual([{ secrets: [{ key: 'STRIPE_KEY', value }] }]);
      expect(stdout).not.toContain('Using variables from');
    });

    it.each([
      ['a data dir holding .env.local', true],
      ['an empty data dir', false],
    ])('ignores .env.local and still succeeds without a terminal with %s', async (_label, hasEnvFile) => {
      const value = gluedValue();

      if (hasEnvFile) {
        writeFileSync(join(workDir, '.env.local'), 'API_URL=https://x\n');
      }

      pipe(`${value}\n`);
      const wired = endpoints();

      const { error, stdout } = await runCommand(setArgs('--secret', 'STRIPE_KEY'), config);

      expect(error).toBeUndefined();
      expect(wired.sent.patch).toEqual([{ secrets: [{ key: 'STRIPE_KEY', value }] }]);
      expect(stdout).not.toContain('Using variables from');
      expect(stdout).not.toContain('No variables to set');
    });

    it.each([
      ['a prompt', 'prompt'],
      ['standard input', 'stdin'],
      ['a dotenv file', 'dotenv'],
    ])('puts a value given by %s in no stdout, stderr, prompt or written file', async (_label, how) => {
      const value = gluedValue();
      const prompts = answerPrompts({ 'Value for STRIPE_KEY': value });
      const wired = endpoints();
      const dotenv = 'ci.env';

      if (how === 'dotenv') {
        writeFileSync(join(workDir, dotenv), `STRIPE_KEY=${value}\n`);
      }

      if (how === 'stdin') {
        pipe(`${value}\n`);
      }

      const argv = how === 'dotenv' ? setArgs('--dotenv', join(workDir, dotenv), '--secret', 'STRIPE_KEY') : setArgs('--secret', 'STRIPE_KEY');
      const result = how === 'prompt' ? await onTerminal(() => runCommand(argv, config)) : await runCommand(argv, config);

      expect(result.error).toBeUndefined();
      expect(wired.sent.patch).toEqual([{ secrets: [{ key: 'STRIPE_KEY', value }] }]);
      expect(leaked(value, result)).toBe(false);
      expect(JSON.stringify(prompts.payloads)).not.toContain(value);
      expect(prompts.messages.join('\n')).not.toContain(value);
      expect(filesIn(workDir, [dotenv])).not.toContain(value);
    });
  });

  it('exits 2 naming --key when none is given', async () => {
    const { error } = await runCommand(['launch:variables:unset', ...SCOPE, '--yes'], config);

    expect(error?.oclif?.exit).toBe(2);
    expect(error?.message).toContain('--key');
  });
});
