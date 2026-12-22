import { randomBytes, randomUUID } from 'node:crypto';

import { UsageError } from '../core/errors';
import {
  LaunchApiError,
  LaunchNetworkError,
  SESSION_TIMED_OUT_MESSAGE,
  parseErrorEnvelope,
  refusalError,
} from '../transport/errors';
import type { RestApiClient, RestRequest } from '../transport/rest-client';
import { SECRETS_ERROR_MESSAGES } from './secrets.errors';
import { SecretsApi, secretsPath } from './secrets.api';

const ORG = randomBytes(9).toString('hex');
const PROJECT = randomBytes(12).toString('hex');
const ENVIRONMENT = randomBytes(12).toString('hex');
const SCOPE = { org: ORG, project: PROJECT, environment: ENVIRONMENT };

function fakeRestClient(answer: () => Promise<unknown>) {
  const requests: RestRequest[] = [];
  const messages: unknown[] = [];
  const client = {
    request: async (req: RestRequest, errorMessages: unknown) => {
      requests.push(req);
      messages.push(errorMessages);
      return answer();
    },
  } as unknown as RestApiClient;

  return { client, requests, messages };
}

describe('secretsPath', () => {
  it('addresses the secrets of one environment', () => {
    expect(secretsPath(SCOPE)).toBe(`/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets`);
  });

  it('addresses one secret by its key and encodes the key as a single path segment', () => {
    expect(secretsPath(SCOPE, 'A/B C?d=1#e%f')).toBe(
      `/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets/A%2FB%20C%3Fd%3D1%23e%25f`,
    );
  });

  it.each([['.'], ['..']])('refuses the dot segment %j, which a URL resolves out of the secrets prefix', (key) => {
    expect(() => secretsPath(SCOPE, key)).toThrow(UsageError);
    expect(() => secretsPath(SCOPE, key)).toThrow(`"${key}"`);
  });

  it('keeps a percent-encoded dot segment inside the prefix, where it stays one literal segment', () => {
    const path = secretsPath(SCOPE, '%2e%2e');
    const resolved = new URL(path, 'https://launch.example.test').pathname;

    expect(path).toBe(`/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets/%252e%252e`);
    expect(resolved).toBe(path);
    expect(resolved.startsWith(`/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets/`)).toBe(true);
  });

  it.each([['API_TOKEN'], ['a.b'], ['...'], ['.env']])('keeps the ordinary key %j inside the prefix after URL resolution', (key) => {
    const path = secretsPath(SCOPE, key);

    expect(new URL(path, 'https://launch.example.test').pathname).toBe(
      `/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets/${encodeURIComponent(key)}`,
    );
  });

  it('turns a slash in a key into %2F so it cannot open a second segment', () => {
    const path = secretsPath(SCOPE, 'a/../b');

    expect(path).toBe(`/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets/a%2F..%2Fb`);
    expect(new URL(path, 'https://launch.example.test').pathname).toBe(path);
  });

  it('keeps an empty key as a segment rather than dropping it', () => {
    expect(secretsPath(SCOPE, '')).toBe(`/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets/`);
  });
});

describe('SecretsApi.list', () => {
  it('reads the secrets with a scoped GET and the secrets wording, keeping only key and updatedAt', async () => {
    const leaked = randomUUID();
    const { client, requests, messages } = fakeRestClient(async () => ({
      secrets: [
        { key: 'API_TOKEN', updatedAt: '2026-09-01T10:00:00.000Z', value: leaked, _id: 'x' },
        { key: 'DB_PASSWORD', updatedAt: '2026-09-02T10:00:00.000Z' },
      ],
      count: 2,
    }));

    const secrets = await new SecretsApi(client).list(SCOPE);

    expect(requests).toEqual([
      {
        method: 'GET',
        path: `/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets`,
        orgUid: ORG,
        projectUid: PROJECT,
      },
    ]);
    expect(messages).toEqual([SECRETS_ERROR_MESSAGES]);
    expect(secrets).toEqual([
      { key: 'API_TOKEN', updatedAt: '2026-09-01T10:00:00.000Z' },
      { key: 'DB_PASSWORD', updatedAt: '2026-09-02T10:00:00.000Z' },
    ]);
    expect(JSON.stringify(secrets)).not.toContain(leaked);
  });

  it('returns an empty list for a response with no secrets', async () => {
    const { client } = fakeRestClient(async () => ({ secrets: [], count: 0 }));

    await expect(new SecretsApi(client).list(SCOPE)).resolves.toEqual([]);
  });

  it.each([
    ['a key that is not text', { key: 7, updatedAt: '2026-09-01' }, { key: undefined, updatedAt: '2026-09-01' }],
    ['a blank key', { key: '  ', updatedAt: '2026-09-01' }, { key: undefined, updatedAt: '2026-09-01' }],
    ['no updatedAt', { key: 'A' }, { key: 'A', updatedAt: undefined }],
    ['an updatedAt that is not text', { key: 'A', updatedAt: 5 }, { key: 'A', updatedAt: undefined }],
    ['a blank updatedAt', { key: 'A', updatedAt: ' ' }, { key: 'A', updatedAt: undefined }],
  ])('keeps an entry with %s and leaves the missing field undefined', async (_label, entry, expected) => {
    const { client } = fakeRestClient(async () => ({ secrets: [entry], count: 1 }));

    await expect(new SecretsApi(client).list(SCOPE)).resolves.toEqual([expected]);
  });

  it.each([[null], ['text'], [3], [[]]])('drops a list entry that is not an object (%p)', async (entry) => {
    const { client } = fakeRestClient(async () => ({ secrets: [entry, { key: 'KEPT' }], count: 2 }));

    await expect(new SecretsApi(client).list(SCOPE)).resolves.toEqual([{ key: 'KEPT', updatedAt: undefined }]);
  });

  it.each([[undefined], [null], [{}], [{ secrets: null }], [{ secrets: {} }], [[]], ['text']])(
    'raises a malformed-response error when the answer has no secrets array (%p)',
    async (answer) => {
      const { client } = fakeRestClient(async () => answer);

      const failure = await new SecretsApi(client).list(SCOPE).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(LaunchApiError);
      expect((failure as LaunchApiError).message).toBe(
        'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.',
      );
    },
  );

  it.each([
    [403, 'Permission is needed to view the secrets of this environment.'],
    [404, 'Secrets are not available for this environment.'],
    [400, 'The secrets of this environment could not be listed. Try again.'],
  ])('rewords a %i from the read in read-context wording', async (status, message) => {
    const { client } = fakeRestClient(async () => {
      throw parseErrorEnvelope(status, { errors: [{ code: 'launch.X', message: 'raw text' }] }, SECRETS_ERROR_MESSAGES);
    });

    const failure = await new SecretsApi(client).list(SCOPE).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(LaunchApiError);
    expect((failure as LaunchApiError).status).toBe(status);
    expect((failure as LaunchApiError).message).toBe(message);
  });

  it('lets a failure that is not an API error propagate as it is', async () => {
    const failure = new Error('socket closed');
    const { client } = fakeRestClient(async () => Promise.reject(failure));

    await expect(new SecretsApi(client).list(SCOPE)).rejects.toBe(failure);
  });
});

describe('SecretsApi.remove', () => {
  it('DELETEs the encoded key path with the scope headers, no body and the secrets wording', async () => {
    const { client, requests, messages } = fakeRestClient(async () => undefined);

    await expect(new SecretsApi(client).remove({ ...SCOPE, key: 'A/B C' })).resolves.toBeUndefined();

    expect(requests).toEqual([
      {
        method: 'DELETE',
        path: `/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets/A%2FB%20C`,
        orgUid: ORG,
        projectUid: PROJECT,
      },
    ]);
    expect(requests[0]).not.toHaveProperty('body');
    expect(messages).toEqual([SECRETS_ERROR_MESSAGES]);
  });

  it.each([
    [404, 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.NOT_FOUND', 'No secret with that key exists in this environment.'],
    [404, 'launch.SOMETHING.ELSE', 'The project, the environment or the secret was not found.'],
    [403, 'launch.RBAC.FORBIDDEN', 'Permission is needed to change the secrets of this environment.'],
    [
      409,
      'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE',
      "Another change to this environment's variables and secrets landed at the same moment, so nothing was changed. Run the command again.",
    ],
  ])('words a %i with code %s in write context', async (status, code, message) => {
    const { client } = fakeRestClient(async () => {
      throw parseErrorEnvelope(status, { errors: [{ code, message: 'raw' }] }, SECRETS_ERROR_MESSAGES);
    });

    const failure = await new SecretsApi(client).remove({ ...SCOPE, key: 'A' }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(LaunchApiError);
    expect((failure as LaunchApiError).status).toBe(status);
    expect((failure as LaunchApiError).message).toBe(message);
  });

  it('lets a plain failure propagate as the same error, with its name, code, cause and stack', async () => {
    const cause = new Error('inner');
    const original = Object.assign(new TypeError('socket closed'), { code: 'ECUSTOM', cause });
    const { client } = fakeRestClient(async () => Promise.reject(original));

    const failure = await new SecretsApi(client).remove({ ...SCOPE, key: 'A' }).catch((error: unknown) => error);

    expect(failure).toBe(original);
    expect((failure as TypeError).name).toBe('TypeError');
    expect((failure as TypeError & { code?: string }).code).toBe('ECUSTOM');
    expect((failure as Error & { cause?: unknown }).cause).toBe(cause);
  });
});

describe('SecretsApi.moveFromVariables', () => {
  it('POSTs only the keys to the from-variables path with the scope headers and the secrets wording', async () => {
    const { client, requests, messages } = fakeRestClient(async () => ({
      secrets: [
        { key: 'LEGACY_TOKEN', updatedAt: '2026-12-03T07:53:26.577Z' },
        { key: 'OTHER', updatedAt: '2026-12-03T07:53:26.577Z' },
      ],
      count: 2,
    }));

    const moved = await new SecretsApi(client).moveFromVariables({ ...SCOPE, keys: ['LEGACY_TOKEN', 'OTHER'] });

    expect(requests).toEqual([
      {
        method: 'POST',
        path: `/projects/${PROJECT}/environments/${ENVIRONMENT}/secrets/from-variables`,
        orgUid: ORG,
        projectUid: PROJECT,
        body: { keys: ['LEGACY_TOKEN', 'OTHER'] },
      },
    ]);
    expect(messages).toEqual([SECRETS_ERROR_MESSAGES]);
    expect(moved).toEqual([
      { key: 'LEGACY_TOKEN', updatedAt: '2026-12-03T07:53:26.577Z' },
      { key: 'OTHER', updatedAt: '2026-12-03T07:53:26.577Z' },
    ]);
  });

  it('keeps what it can read of each entry and drops an entry that is not an object, with no count in the answer', async () => {
    const { client } = fakeRestClient(async () => ({
      secrets: [{ key: 'LEGACY_TOKEN' }, 'junk', { key: '   ', updatedAt: '' }],
    }));

    await expect(new SecretsApi(client).moveFromVariables({ ...SCOPE, keys: ['LEGACY_TOKEN'] })).resolves.toEqual([
      { key: 'LEGACY_TOKEN', updatedAt: undefined },
      { key: undefined, updatedAt: undefined },
    ]);
  });

  it.each([[undefined], [null], [{}], [{ secrets: null }], [{ secrets: {} }], [[]], ['text']])(
    'raises the malformed-response error and returns nothing when the answer has no secrets array (%p)',
    async (answer) => {
      const { client } = fakeRestClient(async () => answer);

      const failure = await new SecretsApi(client)
        .moveFromVariables({ ...SCOPE, keys: ['LEGACY_TOKEN'] })
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(LaunchApiError);
      expect((failure as LaunchApiError).message).toBe(
        'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.',
      );
    },
  );

  it('rewords a permission refusal of the move in the write wording', async () => {
    const { client } = fakeRestClient(async () => {
      throw parseErrorEnvelope(403, { errors: [{ code: 'launch.FORBIDDEN_RESOURCE' }] }, SECRETS_ERROR_MESSAGES);
    });

    const failure = await new SecretsApi(client)
      .moveFromVariables({ ...SCOPE, keys: ['LEGACY_TOKEN'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(LaunchApiError);
    expect((failure as LaunchApiError).status).toBe(403);
    expect((failure as LaunchApiError).message).toBe('Permission is needed to change the secrets of this environment.');
  });

  it('lets a session-expired 403 of the move propagate as the same error', async () => {
    const expired = refusalError(403, { error_message: 'The access token is invalid or expired' }, SECRETS_ERROR_MESSAGES);
    const { client } = fakeRestClient(async () => Promise.reject(expired));

    const failure = await new SecretsApi(client)
      .moveFromVariables({ ...SCOPE, keys: ['LEGACY_TOKEN'] })
      .catch((error: unknown) => error);

    expect(failure).toBe(expired);
    expect((failure as LaunchApiError).message).toBe(SESSION_TIMED_OUT_MESSAGE);
  });

  it('lets a failure with no API answer propagate as the same instance, with its name, message and retryable flag', async () => {
    const original = new LaunchNetworkError('Launch could not be reached.', new Error('socket closed'), false);
    const { client } = fakeRestClient(async () => Promise.reject(original));

    const failure = await new SecretsApi(client)
      .moveFromVariables({ ...SCOPE, keys: ['LEGACY_TOKEN'] })
      .catch((error: unknown) => error);

    expect(failure).toBe(original);
    expect((failure as LaunchNetworkError).name).toBe('LaunchNetworkError');
    expect((failure as LaunchNetworkError).message).toBe('Launch could not be reached.');
    expect((failure as LaunchNetworkError).retryable).toBe(false);
  });

  it.each([
    [
      'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND',
      'A key to move to secrets is no longer a variable in this environment.',
    ],
    ['launch.ENVIRONMENT.NOT_FOUND', 'The project or environment was not found.'],
  ])('words a 404 of the move with code %s as %j, not as a missing secret', async (code, message) => {
    const { client } = fakeRestClient(async () => {
      throw parseErrorEnvelope(404, { errors: [{ code, message: 'raw' }] }, SECRETS_ERROR_MESSAGES);
    });

    const failure = await new SecretsApi(client)
      .moveFromVariables({ ...SCOPE, keys: ['LEGACY_TOKEN'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(LaunchApiError);
    expect((failure as LaunchApiError).status).toBe(404);
    expect((failure as LaunchApiError).code).toBe(code);
    expect((failure as LaunchApiError).message).toBe(message);
  });
});

describe('SecretsApi with a dot-segment key', () => {
  it.each([['.'], ['..']])('sends no request to remove the key %j', async (key) => {
    const { client, requests } = fakeRestClient(async () => undefined);
    const api = new SecretsApi(client);

    const removed = await api.remove({ ...SCOPE, key }).catch((error: unknown) => error);

    expect(removed).toBeInstanceOf(UsageError);
    expect(requests).toEqual([]);
  });
});
