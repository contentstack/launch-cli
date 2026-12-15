import type { EnvironmentParams } from '../environments/environments.api';
import type { Environment, EnvironmentVariableInput } from '../environments/types';
import { SecretKeyConflictError } from './variable.errors';
import type { PatchVariablesParams, SecretInput } from './variables.api';

export interface VariableStore {
  patch(params: PatchVariablesParams): Promise<void>;
}

export interface SecretLister {
  list(params: EnvironmentParams): Promise<{ key: string | undefined }[]>;
}

export interface SetVariablesOptions {
  secrets?: SecretInput[];
  lister?: SecretLister;
}

export interface KeyKinds {
  variables: string[];
  secrets: string[];
  missing: string[];
}

export function kindsOf(environment: Environment, secrets: { key?: string }[], keys: string[]): KeyKinds {
  const heldVariables = new Set((environment.environmentVariables ?? []).map(({ key }) => key));
  const heldSecrets = new Set(secrets.map(({ key }) => key));
  const kinds: KeyKinds = { variables: [], secrets: [], missing: [] };

  for (const key of new Set(keys)) {
    if (heldVariables.has(key)) {
      kinds.variables.push(key);
    } else if (heldSecrets.has(key)) {
      kinds.secrets.push(key);
    } else {
      kinds.missing.push(key);
    }
  }

  return kinds;
}

async function heldSecretKeys(lister: SecretLister | undefined, params: EnvironmentParams): Promise<Set<string>> {
  if (lister === undefined) {
    return new Set();
  }

  try {
    return new Set((await lister.list(params)).flatMap(({ key }) => (key === undefined ? [] : [key])));
  } catch {
    return new Set();
  }
}

async function namedConflict(
  error: SecretKeyConflictError,
  params: EnvironmentParams,
  incoming: EnvironmentVariableInput[],
  { lister }: SetVariablesOptions,
): Promise<Error> {
  const held = await heldSecretKeys(lister, params);
  const keys = [...new Set(incoming.map(({ key }) => key))].filter((key) => held.has(key));

  return keys.length > 0 ? new SecretKeyConflictError(keys) : (error.cause ?? error);
}

export async function setVariables(
  store: VariableStore,
  params: EnvironmentParams,
  incoming: EnvironmentVariableInput[],
  options: SetVariablesOptions = {},
): Promise<void> {
  const { secrets = [] } = options;

  if (incoming.length === 0 && secrets.length === 0) {
    return;
  }

  await store
    .patch({
      ...params,
      ...(incoming.length > 0 ? { set: incoming } : {}),
      ...(secrets.length > 0 ? { secrets } : {}),
    })
    .catch(async (error: unknown) => {
      throw error instanceof SecretKeyConflictError ? await namedConflict(error, params, incoming, options) : error;
    });
}

export async function unsetVariables(
  store: VariableStore,
  params: EnvironmentParams,
  keys: string[],
): Promise<string[]> {
  const wanted = [...new Set(keys)];

  if (wanted.length > 0) {
    await store.patch({ ...params, unset: wanted });
  }

  return wanted;
}
