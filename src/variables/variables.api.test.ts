import { MALFORMED_CODE } from '../transport/envelope';
import { UsageError } from '../core/errors';
import { EXIT_RUNTIME } from '../core/constants';
import { REDACTED } from '../core/redact';
import { LaunchApiError, LaunchNetworkError } from '../transport/errors';
import type { RestApiClient, RestRequest } from '../transport/rest-client';
import { gluedValue } from '../../test/support/glued-value';
import { SecretKeyConflictError } from './variable.errors';
import { VariablesApi } from './variables.api';

const SCOPE = { org: 'org1', project: 'proj1', environment: 'env1' };
const PATCH_PATH = '/projects/proj1/environments/env1/variables';

function fakeRestClient(result: unknown) {
  const requests: RestRequest[] = [];
  const messages: unknown[] = [];
  const client = {
    request: async (req: RestRequest, errorMessages: unknown) => {
      requests.push(req);
      messages.push(errorMessages);
      return result;
    },
  } as unknown as RestApiClient;

  return { client, requests, messages };
}

function failureOf<T>(promise: Promise<unknown>): Promise<T> {
  return promise.then(
    () => {
      throw new Error('expected the call to reject');
    },
    (thrown: unknown) => thrown as T,
  );
}

const TEMPLATE = [
  { keyName: 'CONTENTSTACK_API_HOST', key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' },
  { keyName: 'CONTENTSTACK_CDN', key: 'CONTENTSTACK_CDN', value: 'cdn.example.test' },
  { keyName: 'CONTENTSTACK_API_KEY', key: 'CONTENTSTACK_API_KEY' },
];

describe('variables api', () => {
  it('reads the stack variable template for an organization from the CMS route and returns key and value', async () => {
    const { client, requests, messages } = fakeRestClient(TEMPLATE);

    const entries = await new VariablesApi(client).stackTemplate('org1');

    expect(requests).toEqual([{ method: 'GET', path: '/cms/environment-variables', orgUid: 'org1' }]);
    expect(messages).toHaveLength(1);
    expect(entries).toEqual([
      { key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' },
      { key: 'CONTENTSTACK_CDN', value: 'cdn.example.test' },
      { key: 'CONTENTSTACK_API_KEY', value: undefined },
    ]);
  });

  it('skips an entry with no key and treats a blank or non-text value as absent', async () => {
    const { client } = fakeRestClient([
      null,
      'text',
      { value: 'orphan' },
      { key: '  ', value: 'blank key' },
      { key: 'A', value: '   ' },
      { key: 'B', value: 5 },
      { key: 'C', value: 'ok' },
    ]);

    await expect(new VariablesApi(client).stackTemplate('org1')).resolves.toEqual([
      { key: 'A', value: undefined },
      { key: 'B', value: undefined },
      { key: 'C', value: 'ok' },
    ]);
  });

  it('returns an empty template for an empty array', async () => {
    const { client } = fakeRestClient([]);

    await expect(new VariablesApi(client).stackTemplate('org1')).resolves.toEqual([]);
  });

  it.each([[undefined], [null], [{}], [{ environmentVariables: TEMPLATE }], ['text']])(
    'raises a malformed-response error when the body is not an array (%p)',
    async (body) => {
      const { client } = fakeRestClient(body);

      const error = await new VariablesApi(client).stackTemplate('org1').catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(LaunchApiError);
      expect((error as LaunchApiError).code).toBe(MALFORMED_CODE);
      expect((error as LaunchApiError).message).toBe('Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.');
    },
  );

  it('propagates a failed request', async () => {
    const failure = new Error('cms failed');
    const client = { request: async () => Promise.reject(failure) } as unknown as RestApiClient;

    await expect(new VariablesApi(client).stackTemplate('org1')).rejects.toBe(failure);
  });

  it('patches the variables of one environment, sending only the keys to set and to unset', async () => {
    const { client, requests } = fakeRestClient({ environment: { uid: 'env1', environmentVariables: [{ key: 'A' }] } });
    const api = new VariablesApi(client);

    await api.patch({ ...SCOPE, set: [{ key: 'A', value: '1' }] });
    await api.patch({ ...SCOPE, unset: ['B'] });
    await api.patch({ ...SCOPE, set: [{ key: 'A', value: '1' }], unset: ['B'] });

    expect(requests).toEqual([
      { method: 'PATCH', path: PATCH_PATH, orgUid: 'org1', projectUid: 'proj1', body: { set: [{ key: 'A', value: '1' }] } },
      { method: 'PATCH', path: PATCH_PATH, orgUid: 'org1', projectUid: 'proj1', body: { unset: ['B'] } },
      {
        method: 'PATCH',
        path: PATCH_PATH,
        orgUid: 'org1',
        projectUid: 'proj1',
        body: { set: [{ key: 'A', value: '1' }], unset: ['B'] },
      },
    ]);
  });

  it.each([
    [['A'], 'A is not set in this environment.'],
    [['A', 'B'], 'At least one of A, B is not set in this environment.'],
  ])('words a 404 for a key that is not set as a usage error naming the keys asked for (%p)', async (unset, message) => {
    const notSet = new LaunchApiError(404, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND' }]);
    const client = { request: async () => Promise.reject(notSet) } as unknown as RestApiClient;

    const error = await new VariablesApi(client).patch({ ...SCOPE, unset }).catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(UsageError);
    expect((error as UsageError).message).toBe(message);
  });

  it.each([
    [400, 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.PATCH_EMPTY'],
    [400, 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONFLICTING_KEYS'],
  ])('says an unreachable patch rejection is an internal error (%p %s)', async (status, code) => {
    const { client, messages } = fakeRestClient({});

    await new VariablesApi(client).patch({ ...SCOPE, unset: ['A'] });

    const rejection = new LaunchApiError(status, [{ code }], messages[0] as Record<string, string>);

    expect(rejection.message).toBe('The update could not be sent correctly. Update the CLI, or contact support if this continues.');
  });

  it('tells the user to run the command again when another writer changed the variables first', async () => {
    const { client, messages } = fakeRestClient({});

    await new VariablesApi(client).patch({ ...SCOPE, unset: ['A'] });

    const conflict = new LaunchApiError(
      409,
      [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }],
      messages[0] as Record<string, string>,
    );

    expect(conflict.message).toBe(
      'The change was not saved because another update to this environment was in progress. Run the command again.',
    );
  });

  it('rethrows any other failure of the patch untouched', async () => {
    const failure = new LaunchApiError(500, [{ code: 'launch.ENVIRONMENT.UPDATE_FAILED' }]);
    const client = { request: async () => Promise.reject(failure) } as unknown as RestApiClient;

    await expect(new VariablesApi(client).patch({ ...SCOPE, unset: ['A'] })).rejects.toBe(failure);
  });

  it('leaves a 404 for a key that is not set untouched when the patch had no keys to unset', async () => {
    const notSet = new LaunchApiError(404, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND' }]);
    const client = { request: async () => Promise.reject(notSet) } as unknown as RestApiClient;

    await expect(new VariablesApi(client).patch({ ...SCOPE, set: [{ key: 'A', value: '1' }] })).rejects.toBe(notSet);
  });
  it('puts the secrets in the same PATCH body as the variables to set and returns the secrets the response names, never a value', async () => {
    const value = gluedValue();
    const updatedAt = '2026-12-03T07:53:26.577Z';
    const { client, requests } = fakeRestClient({
      count: 1,
      variables: [{ key: 'API_URL' }],
      secrets: [{ key: 'STRIPE_KEY', updatedAt, value }],
    });

    const secrets = await new VariablesApi(client).patch({
      ...SCOPE,
      set: [{ key: 'API_URL', value: 'https://example.test' }],
      secrets: [{ key: 'STRIPE_KEY', value }],
    });

    expect(requests).toEqual([
      {
        method: 'PATCH',
        path: PATCH_PATH,
        orgUid: 'org1',
        projectUid: 'proj1',
        body: { set: [{ key: 'API_URL', value: 'https://example.test' }], secrets: [{ key: 'STRIPE_KEY', value }] },
      },
    ]);
    expect(secrets).toEqual([{ key: 'STRIPE_KEY', updatedAt }]);
    expect(JSON.stringify(secrets)).not.toContain(value);
  });

  it('sends no secrets key when the patch carries only variables to set or to unset, and resolves to no secrets', async () => {
    const { client, requests } = fakeRestClient({ count: 1, variables: [{ key: 'A' }] });
    const api = new VariablesApi(client);

    const afterSet = await api.patch({ ...SCOPE, set: [{ key: 'A', value: '1' }] });
    const afterUnset = await api.patch({ ...SCOPE, unset: ['B'] });

    expect(requests.map(({ body }) => Object.keys(body as object))).toEqual([['set'], ['unset']]);
    expect(afterSet).toEqual([]);
    expect(afterUnset).toEqual([]);
  });

  it.each([
    [{ secrets: 'STRIPE_KEY' }, []],
    [{ secrets: { key: 'STRIPE_KEY' } }, []],
    [{ secrets: null }, []],
    [null, []],
    [undefined, []],
    [{ secrets: [null, 'text', { updatedAt: '2026-12-03T07:53:26.577Z' }, { key: '  ' }, { key: 5 }] }, []],
    [
      { secrets: [{ key: 'A', updatedAt: 5 }, { key: 'B' }, { key: 'C', updatedAt: '  ' }, { key: 'D', updatedAt: '2026-12-03T07:53:26.577Z' }] },
      [
        { key: 'A', updatedAt: undefined },
        { key: 'B', updatedAt: undefined },
        { key: 'C', updatedAt: undefined },
        { key: 'D', updatedAt: '2026-12-03T07:53:26.577Z' },
      ],
    ],
  ])('reads only the keyed secrets out of a response that may lack or garble the field (%j)', async (response, expected) => {
    const { client } = fakeRestClient(response);

    const secrets = await new VariablesApi(client).patch({ ...SCOPE, unset: ['B'] });

    expect(secrets).toEqual(expected);
  });

  it('redacts every secret value and its trimmed form from a rejected 400, keeping its status and code', async () => {
    const first = gluedValue();
    const second = gluedValue();
    const padded = `  ${second}  `;
    const code = 'launch.ENVIRONMENT.SOMETHING_ELSE';
    const rejection = new LaunchApiError(400, [
      { code, message: `value ${first} is not valid` },
      { field: 'secrets', code, message: `value ${second} is not valid, sent as "${padded}"` },
      { code },
    ]);
    const client = { request: async () => Promise.reject(rejection) } as unknown as RestApiClient;

    const error = await failureOf<LaunchApiError>(
      new VariablesApi(client).patch({
        ...SCOPE,
        secrets: [
          { key: 'STRIPE_KEY', value: first },
          { key: 'DB_PASSWORD', value: padded },
        ],
      }),
    );

    expect(error).toBeInstanceOf(LaunchApiError);
    expect(error.status).toBe(400);
    expect(error.code).toBe(code);
    expect(error.message).toBe(`value ${REDACTED} is not valid`);
    expect(error.errors).toEqual([
      { code, message: `value ${REDACTED} is not valid` },
      { field: 'secrets', code, message: `value ${REDACTED} is not valid, sent as "${REDACTED}"` },
      { code },
    ]);
    expect(JSON.stringify([error.message, error.errors, error.rawErrors])).not.toContain(first);
    expect(JSON.stringify([error.message, error.errors, error.rawErrors])).not.toContain(second);
  });

  it('redacts a secret value from a network failure of a patch that carried it, keeping it retryable', async () => {
    const value = gluedValue();
    const failure = new LaunchNetworkError(`socket closed while sending ${value}`, new Error(value), true);
    const client = { request: async () => Promise.reject(failure) } as unknown as RestApiClient;

    const error = await failureOf<LaunchNetworkError>(
      new VariablesApi(client).patch({ ...SCOPE, secrets: [{ key: 'STRIPE_KEY', value }] }),
    );

    expect(error).toBeInstanceOf(LaunchNetworkError);
    expect(error.message).toBe(`socket closed while sending ${REDACTED}`);
    expect(error.retryable).toBe(true);
    expect(error.cause).toBeUndefined();
  });

  it('keeps the wording of a coded failure of a patch that carried secrets', async () => {
    const value = gluedValue();
    const rejection = new LaunchApiError(409, [
      { code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE', message: value },
    ]);
    const client = { request: async () => Promise.reject(rejection) } as unknown as RestApiClient;

    const error = await failureOf<LaunchApiError>(
      new VariablesApi(client).patch({ ...SCOPE, secrets: [{ key: 'STRIPE_KEY', value }] }),
    );

    expect(error.status).toBe(409);
    expect(error.message).toBe(
      'The change was not saved because another update to this environment was in progress. Run the command again.',
    );
    expect(error.errors).toEqual([
      { code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE', message: REDACTED },
    ]);
  });

  it('replaces a foreign error that carries the request body with a plain error holding no value when secrets were sent', async () => {
    const first = gluedValue();
    const second = gluedValue();
    const padded = `  ${second}  `;
    const failure = Object.assign(new Error(`write failed for ${first} and "${padded}" and ${second}`), {
      config: { data: JSON.stringify({ secrets: [{ key: 'STRIPE_KEY', value: first }] }) },
      request: { body: first },
    });
    const client = { request: async () => Promise.reject(failure) } as unknown as RestApiClient;

    const error = await failureOf<Error & { config?: unknown; request?: unknown }>(
      new VariablesApi(client).patch({
        ...SCOPE,
        secrets: [
          { key: 'STRIPE_KEY', value: first },
          { key: 'DB_PASSWORD', value: padded },
        ],
      }),
    );

    expect(error).not.toBe(failure);
    expect(Object.getPrototypeOf(error)).toBe(Error.prototype);
    expect(error.message).toBe(`write failed for ${REDACTED} and "${REDACTED}" and ${REDACTED}`);
    expect(error.config).toBeUndefined();
    expect(error.request).toBeUndefined();
    expect(Object.keys(error)).toEqual([]);
    expect(JSON.stringify([error.message, error.stack])).not.toContain(first);
    expect(JSON.stringify([error.message, error.stack])).not.toContain(second);
  });

  it('passes a failure that is not an Error, and a CLI error, through unchanged when secrets were sent', async () => {
    const thrown = 'plain text failure';
    const cli = new UsageError('A usage failure.');
    const secrets = [{ key: 'STRIPE_KEY', value: gluedValue() }];

    await expect(
      new VariablesApi({ request: async () => Promise.reject(thrown) } as unknown as RestApiClient).patch({
        ...SCOPE,
        secrets,
      }),
    ).rejects.toBe(thrown);
    await expect(
      new VariablesApi({ request: async () => Promise.reject(cli) } as unknown as RestApiClient).patch({
        ...SCOPE,
        secrets,
      }),
    ).rejects.toBe(cli);
  });

  it('leaves a foreign error untouched when the patch carried no secrets', async () => {
    const failure = new Error('disk full');
    const client = { request: async () => Promise.reject(failure) } as unknown as RestApiClient;

    await expect(new VariablesApi(client).patch({ ...SCOPE, set: [{ key: 'A', value: '1' }] })).rejects.toBe(failure);
  });

  it.each([
    ['launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT'],
    ['launch.ENVIRONMENT.ENVIRONMENT_SECRETS.ENVIRONMENT_SECRET_KEY_CONFLICT'],
    ['ENVIRONMENT_SECRET_KEY_CONFLICT'],
  ])('rejects a 409 with the code %s as the typed secret key conflict, naming no key and no value', async (code) => {
    const value = gluedValue();
    const rejection = new LaunchApiError(409, [{ code, message: `STRIPE_KEY holds ${value}` }]);
    const client = { request: async () => Promise.reject(rejection) } as unknown as RestApiClient;

    const error = await failureOf<SecretKeyConflictError>(
      new VariablesApi(client).patch({
        ...SCOPE,
        set: [{ key: 'STRIPE_KEY', value: 'https://example.test' }],
        secrets: [{ key: 'DB_PASSWORD', value }],
      }),
    );

    expect(error).toBeInstanceOf(SecretKeyConflictError);
    expect(error.exitCode).toBe(EXIT_RUNTIME);
    expect(error.message).toBe('A key you passed is a secret. Use --secret <KEY> to replace its value.');
    expect(error.cause).toBeInstanceOf(LaunchApiError);
    expect((error.cause as LaunchApiError).status).toBe(409);
    expect((error.cause as LaunchApiError).code).toBe(code);
    expect((error.cause as LaunchApiError).message).toBe(`STRIPE_KEY holds ${REDACTED}`);
    expect(JSON.stringify([(error.cause as LaunchApiError).message, (error.cause as LaunchApiError).errors])).not.toContain(value);
  });

  it('rejects the secret key conflict of a patch that sent no secrets too', async () => {
    const rejection = new LaunchApiError(409, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT' }]);
    const client = { request: async () => Promise.reject(rejection) } as unknown as RestApiClient;

    const error = await failureOf<unknown>(new VariablesApi(client).patch({ ...SCOPE, set: [{ key: 'A', value: '1' }] }));

    expect(error).toBeInstanceOf(SecretKeyConflictError);
  });

  it.each([
    [409, 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE'],
    [400, 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT'],
    [409, 'launch.ENVIRONMENT.ENVIRONMENT_SECRET_KEY_CONFLICT_NOT'],
    [500, 'ENVIRONMENT_SECRET_KEY_CONFLICT'],
  ])('does not take a %p with the code %s for the secret key conflict', async (status, code) => {
    const rejection = new LaunchApiError(status, [{ code }]);
    const client = { request: async () => Promise.reject(rejection) } as unknown as RestApiClient;

    const error = await failureOf<unknown>(
      new VariablesApi(client).patch({ ...SCOPE, secrets: [{ key: 'STRIPE_KEY', value: gluedValue() }] }),
    );

    expect(error).not.toBeInstanceOf(SecretKeyConflictError);
    expect((error as LaunchApiError).status).toBe(status);
    expect((error as LaunchApiError).code).toBe(code);
  });
});
