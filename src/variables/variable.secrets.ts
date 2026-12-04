import type { ServiceContext } from '../core/service-context';
import { secretKeysOf, secretOverlapError } from '../secrets/secret.rules';
import { DEFAULT_SECRET_IO, readSecretValue } from '../secrets/secret.value';
import type { SecretValueIo } from '../secrets/secret.value';
import { createPipeExample } from '../secrets/secrets.errors';
import { readEnvFiles } from './variable.files';
import { DEFAULT_VARIABLE_IO } from './variable.io';
import type { VariableIo } from './variable.io';
import { parseAssignment } from './variable.parse';
import { pipedSecrets } from './variable.values';

export interface SecretIntakeRequest {
  secrets?: string[];
  vars?: string[];
  envFiles?: string[];
}

async function refuseDotenvOverlap(keys: string[], envFiles: string[] | undefined, io: VariableIo): Promise<void> {
  const sources = await readEnvFiles(envFiles ?? [], io);
  const taken = sources.flatMap((source) => [...source.variables.map((variable) => variable.key), ...source.skipped]);
  const clash = keys.find((key) => taken.includes(key));

  if (clash !== undefined) {
    throw secretOverlapError(clash, '--dotenv');
  }
}

export interface SecretIntakeIo {
  secrets: SecretValueIo;
  variables: VariableIo;
}

export const DEFAULT_SECRET_INTAKE_IO: SecretIntakeIo = { secrets: DEFAULT_SECRET_IO, variables: DEFAULT_VARIABLE_IO };

export async function prepareSecretInput(
  request: SecretIntakeRequest,
  services: ServiceContext,
  io: SecretIntakeIo,
  command: string,
): Promise<VariableIo> {
  const base = io.variables;
  const keys = secretKeysOf(request.secrets);

  if (keys.length === 0) {
    return base;
  }

  const piped = pipedSecrets(keys, (request.vars ?? []).map(parseAssignment), services);

  await refuseDotenvOverlap(keys, request.envFiles, base);

  if (!piped) {
    return base;
  }

  const value = await readSecretValue(keys[0], services, io.secrets, undefined, createPipeExample(command));

  return { ...base, readStdin: async () => value };
}
