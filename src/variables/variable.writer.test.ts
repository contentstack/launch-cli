import type { EnvironmentParams } from '../environments/environments.api';
import type { Environment } from '../environments/types';
import { gluedValue } from '../../test/support/glued-value';
import { UsageError } from '../core/errors';
import { LaunchApiError } from '../transport/errors';
import type { PatchVariablesParams } from './variables.api';
import { SecretKeyConflictError } from './variable.errors';
import { kindsOf, setVariables, unsetVariables } from './variable.writer';
import type { EnvironmentReader, SecretLister } from './variable.writer';

const PARAMS: EnvironmentParams = { org: 'org1', project: 'proj1', environment: 'env1' };

function fakeStore(failure?: Error, patched: { key: string; updatedAt: string | undefined }[] = []) {
  const patches: PatchVariablesParams[] = [];

  return {
    patches,
    store: {
      patch: async (params: PatchVariablesParams) => {
        patches.push(params);

        if (failure !== undefined) {
          throw failure;
        }

        return patched;
      },
    },
  };
}

const API_CONFLICT = new LaunchApiError(409, [
  { code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.KEY.CONFLICT', message: 'A key already exists.' },
]);

function fakeEnvironments(result: Environment | Error) {
  const calls: EnvironmentParams[] = [];
  const environments: EnvironmentReader = {
    get: async (params) => {
      calls.push(params);

      if (result instanceof Error) {
        throw result;
      }

      return result;
    },
  };

  return { calls, environments };
}

function failureOf<T>(promise: Promise<unknown>): Promise<T> {
  return promise.then(
    () => {
      throw new Error('expected the call to reject');
    },
    (thrown: unknown) => thrown as T,
  );
}

function fakeLister(held: ({ key: string | undefined })[] | Error) {
  const calls: EnvironmentParams[] = [];
  const lister: SecretLister = {
    list: async (params) => {
      calls.push(params);

      if (held instanceof Error) {
        throw held;
      }

      return held;
    },
  };

  return { calls, lister };
}

describe('variable writer set', () => {
  it('sends only the variables to set, without reading the environment first', async () => {
    const { store, patches } = fakeStore();

    await setVariables(store, PARAMS, [{ key: 'CHANGE', value: 'new' }, { key: 'ADD', value: 'a' }]);

    expect(patches).toEqual([{ ...PARAMS, set: [{ key: 'CHANGE', value: 'new' }, { key: 'ADD', value: 'a' }] }]);
  });

  it('sends nothing when there is nothing to set', async () => {
    const { store, patches } = fakeStore();

    await setVariables(store, PARAMS, []);

    expect(patches).toEqual([]);
  });

  it('propagates a failed patch', async () => {
    const { store } = fakeStore(new Error('patch failed'));

    await expect(setVariables(store, PARAMS, [{ key: 'A', value: '1' }])).rejects.toThrow('patch failed');
  });
});

describe('variable writer set with secrets', () => {
  it('sends the variables and the secrets in one patch and returns what the store reports, without listing secrets', async () => {
    const value = gluedValue();
    const patched = [{ key: 'STRIPE_KEY', updatedAt: '2026-12-03T07:53:26.577Z' }];
    const { store, patches } = fakeStore(undefined, patched);
    const { lister, calls } = fakeLister([]);

    const result = await setVariables(store, PARAMS, [{ key: 'API_URL', value: 'https://x' }], {
      secrets: [{ key: 'STRIPE_KEY', value }],
      lister,
    });

    expect(patches).toEqual([
      { ...PARAMS, set: [{ key: 'API_URL', value: 'https://x' }], secrets: [{ key: 'STRIPE_KEY', value }] },
    ]);
    expect(result).toEqual(patched);
    expect(calls).toEqual([]);
  });

  it('sends a patch with only secrets when there are no variables to set', async () => {
    const value = gluedValue();
    const { store, patches } = fakeStore();

    await setVariables(store, PARAMS, [], { secrets: [{ key: 'STRIPE_KEY', value }] });

    expect(patches).toEqual([{ ...PARAMS, secrets: [{ key: 'STRIPE_KEY', value }] }]);
    expect(Object.keys(patches[0])).not.toContain('set');
  });

  it('sends nothing when there are neither variables nor secrets', async () => {
    const { store, patches } = fakeStore();

    await setVariables(store, PARAMS, [], { secrets: [] });

    expect(patches).toEqual([]);
  });

  it('sends no secrets key when none are given', async () => {
    const { store, patches } = fakeStore();

    await setVariables(store, PARAMS, [{ key: 'A', value: '1' }], {});

    expect(Object.keys(patches[0])).toEqual(['org', 'project', 'environment', 'set']);
  });

  it('names each set key that is a held secret, one line each and once, when the patch is refused for a secret key', async () => {
    const value = gluedValue();
    const { store } = fakeStore(new SecretKeyConflictError());
    const { lister, calls } = fakeLister([
      { key: 'STRIPE_KEY' },
      { key: undefined },
      { key: 'DB_PASSWORD' },
      { key: 'UNRELATED' },
    ]);

    const error = await failureOf<SecretKeyConflictError>(
      setVariables(
        store,
        PARAMS,
        [
          { key: 'API_URL', value: 'https://x' },
          { key: 'STRIPE_KEY', value },
          { key: 'DB_PASSWORD', value },
          { key: 'STRIPE_KEY', value },
        ],
        { lister },
      ),
    );

    expect(error).toBeInstanceOf(SecretKeyConflictError);
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe(
      'STRIPE_KEY is a secret. Use --secret STRIPE_KEY to replace its value.\n' +
        'DB_PASSWORD is a secret. Use --secret DB_PASSWORD to replace its value.',
    );
    expect(error.message).not.toContain(value);
    expect(calls).toEqual([PARAMS]);
  });

  it.each([[[{ key: 'OTHER' }]], [[]]])(
    'says generically that a key is a secret when none of the set keys is a held secret (%j)',
    async (held) => {
      const { store } = fakeStore(new SecretKeyConflictError());
      const { lister } = fakeLister(held);

      await expect(setVariables(store, PARAMS, [{ key: 'API_URL', value: 'https://x' }], { lister })).rejects.toThrow(
        new SecretKeyConflictError(),
      );
    },
  );

  it('says generically that a key is a secret when listing the secrets fails, and does not surface the read failure', async () => {
    const { store } = fakeStore(new SecretKeyConflictError());
    const { lister, calls } = fakeLister(new LaunchApiError(403, [{ code: 'x' }]));

    const error = await failureOf<SecretKeyConflictError>(
      setVariables(store, PARAMS, [{ key: 'A', value: '1' }], { lister }),
    );

    expect(error).toBeInstanceOf(SecretKeyConflictError);
    expect(error.message).toBe('A key you passed is a secret. Use --secret <KEY> to replace its value.');
    expect(calls).toEqual([PARAMS]);
  });

  it('says generically that a key is a secret when there is no way to list the secrets', async () => {
    const { store } = fakeStore(new SecretKeyConflictError());

    const error = await failureOf<SecretKeyConflictError>(setVariables(store, PARAMS, [{ key: 'A', value: '1' }]));

    expect(error).toBeInstanceOf(SecretKeyConflictError);
    expect(error.message).toBe(
      'A key you passed is a secret. Use --secret <KEY> to replace its value.',
    );
  });

  it('keeps the held-secret wording for a set key even when secrets were sent, without reading the environment', async () => {
    const { store } = fakeStore(new SecretKeyConflictError([], API_CONFLICT));
    const { lister } = fakeLister([{ key: 'STRIPE_KEY' }]);
    const { environments, calls } = fakeEnvironments({ environmentVariables: [{ key: 'DB_PASSWORD' }] });

    const error = await failureOf<SecretKeyConflictError>(
      setVariables(store, PARAMS, [{ key: 'STRIPE_KEY', value: gluedValue() }], {
        secrets: [{ key: 'DB_PASSWORD', value: gluedValue() }],
        lister,
        environments,
      }),
    );

    expect(error).toBeInstanceOf(SecretKeyConflictError);
    expect(error.message).toBe('STRIPE_KEY is a secret. Use --secret STRIPE_KEY to replace its value.');
    expect(calls).toEqual([]);
  });

  it('says each --secret key that became a variable is a variable when no set key is a held secret', async () => {
    const { store } = fakeStore(new SecretKeyConflictError([], API_CONFLICT));
    const { lister } = fakeLister([]);
    const { environments, calls } = fakeEnvironments({
      environmentVariables: [{ key: 'DB_PASSWORD' }, { key: 'OTHER' }, { key: 'STRIPE_KEY' }],
    });

    const error = await failureOf<UsageError>(
      setVariables(store, PARAMS, [{ key: 'API_URL', value: 'https://x' }], {
        secrets: [
          { key: 'STRIPE_KEY', value: gluedValue() },
          { key: 'NEW_KEY', value: gluedValue() },
          { key: 'DB_PASSWORD', value: gluedValue() },
          { key: 'STRIPE_KEY', value: gluedValue() },
        ],
        lister,
        environments,
      }),
    );

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe('STRIPE_KEY is a variable.\nDB_PASSWORD is a variable.');
    expect(calls).toEqual([PARAMS]);
  });

  it.each([
    ['no --secret key is a variable', { environmentVariables: [{ value: 'v' }, { key: 'OTHER' }] }],
    ['the environment has no variables', {}],
    ['the environment cannot be read', new Error('get failed')],
  ])('falls back to the API answer when %s', async (_name, environment) => {
    const { store } = fakeStore(new SecretKeyConflictError([], API_CONFLICT));
    const { environments } = fakeEnvironments(environment);

    await expect(
      setVariables(store, PARAMS, [], { secrets: [{ key: 'STRIPE_KEY', value: gluedValue() }], environments }),
    ).rejects.toBe(API_CONFLICT);
  });

  it('falls back to the API answer when there is no way to read the environment', async () => {
    const { store } = fakeStore(new SecretKeyConflictError([], API_CONFLICT));

    await expect(
      setVariables(store, PARAMS, [], { secrets: [{ key: 'STRIPE_KEY', value: gluedValue() }] }),
    ).rejects.toBe(API_CONFLICT);
  });

  it('keeps the generic wording when the conflict carries no API answer to fall back to', async () => {
    const { store } = fakeStore(new SecretKeyConflictError());
    const { environments } = fakeEnvironments({});

    await expect(
      setVariables(store, PARAMS, [], { secrets: [{ key: 'STRIPE_KEY', value: gluedValue() }], environments }),
    ).rejects.toThrow(new SecretKeyConflictError());
  });

  it('does not read the environment when no secrets were sent', async () => {
    const { store } = fakeStore(new SecretKeyConflictError([], API_CONFLICT));
    const { environments, calls } = fakeEnvironments({ environmentVariables: [{ key: 'A' }] });

    const error = await failureOf<SecretKeyConflictError>(
      setVariables(store, PARAMS, [{ key: 'A', value: '1' }], { environments }),
    );

    expect(error).toBeInstanceOf(SecretKeyConflictError);
    expect(error.message).toBe('A key you passed is a secret. Use --secret <KEY> to replace its value.');
    expect(calls).toEqual([]);
  });

  it('leaves the another-update-in-progress failure as it is and does not list secrets', async () => {
    const failure = new LaunchApiError(409, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }]);
    const { store } = fakeStore(failure);
    const { lister, calls } = fakeLister([{ key: 'A' }]);

    await expect(setVariables(store, PARAMS, [{ key: 'A', value: '1' }], { lister })).rejects.toBe(failure);
    expect(calls).toEqual([]);
  });
});

describe('variable writer unset', () => {
  it('sends only the keys to unset, once each, and returns them', async () => {
    const { store, patches } = fakeStore();

    const removed = await unsetVariables(store, PARAMS, ['B', 'C', 'B']);

    expect(removed).toEqual(['B', 'C']);
    expect(patches).toEqual([{ ...PARAMS, unset: ['B', 'C'] }]);
  });

  it('sends nothing when no key is named', async () => {
    const { store, patches } = fakeStore();

    expect(await unsetVariables(store, PARAMS, [])).toEqual([]);
    expect(patches).toEqual([]);
  });

  it('propagates a failed patch', async () => {
    const { store } = fakeStore(new Error('patch failed'));

    await expect(unsetVariables(store, PARAMS, ['A'])).rejects.toThrow('patch failed');
  });
});

describe('variable writer key kinds', () => {
  const environment = { environmentVariables: [{ key: 'A', value: '1' }, { key: 'B' }] };

  it('sorts the wanted keys into variables, secrets and missing, once each, in the order given', () => {
    const kinds = kindsOf(environment, [{ key: 'S' }, { key: 'T' }], ['T', 'X', 'B', 'S', 'A', 'X', 'B', 'Y']);

    expect(kinds).toEqual({ variables: ['B', 'A'], secrets: ['T', 'S'], missing: ['X', 'Y'] });
  });

  it('counts a stored key as held even when the API gave no value for it', () => {
    expect(kindsOf({ environmentVariables: [{ key: 'A' }, { value: 'v' }] }, [], ['A']).missing).toEqual([]);
  });

  it('ignores a held secret that has no key', () => {
    expect(kindsOf({}, [{ key: undefined }, { key: 'S' }], ['S', 'A'])).toEqual({
      variables: [],
      secrets: ['S'],
      missing: ['A'],
    });
  });

  it.each([[{}], [{ environmentVariables: null }]])('treats an environment with no variables as holding none (%p)', (held) => {
    expect(kindsOf(held as Environment, [], ['A'])).toEqual({ variables: [], secrets: [], missing: ['A'] });
  });

  it('reads a key held as both a variable and a secret as a variable', () => {
    expect(kindsOf(environment, [{ key: 'A' }], ['A'])).toEqual({ variables: ['A'], secrets: [], missing: [] });
  });

  it('returns nothing missing when every key is held', () => {
    expect(kindsOf(environment, [{ key: 'S' }], ['A', 'S'])).toEqual({ variables: ['A'], secrets: ['S'], missing: [] });
  });
});
