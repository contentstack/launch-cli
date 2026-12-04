import { styled } from '../core/style';
import type { ServiceContext } from '../core/service-context';
import type { EnvironmentVariableInput } from '../environments/types';
import { clientExposedWarning, secretKeysOf } from '../secrets/secret.rules';
import { chooseSources } from './variable.chooser';
import type { ChosenSources } from './variable.chooser';
import { collectVariables } from './variable.sources';
import { mergeSources } from './variable.merge';
import { DEFAULT_VARIABLE_IO, given } from './variable.io';
import type { VariableIo } from './variable.io';
import { parseAssignment } from './variable.parse';
import { importFromStack, readSavedToken } from './variable.stack';
import type { SavedToken, StackImporter } from './variable.stack';
import { variablesSetLine } from './variable.summary';
import { CHOOSE_SOURCES_MESSAGE } from './variable.set';
import { completeSecrets } from './variable.values';

export interface CreateVariablesRequest {
  vars: string[] | undefined;
  envFiles: string[] | undefined;
  dataDir: string;
  org: string;
  fromStack?: boolean;
  alias?: string;
  secrets?: string[];
}

export interface CreatedVariables {
  environmentVariables: EnvironmentVariableInput[];
  secrets: EnvironmentVariableInput[];
}

function askForVariables(
  request: CreateVariablesRequest,
  services: ServiceContext,
  io: VariableIo,
  stack: StackImporter,
): Promise<ChosenSources | undefined> {
  return chooseSources(request.dataDir, services, io, stack, {
    message: CHOOSE_SOURCES_MESSAGE,
    skippable: true,
    secrets: true,
  });
}

async function gather(
  request: CreateVariablesRequest,
  keys: string[],
  services: ServiceContext,
  io: VariableIo,
  stack: StackImporter,
): Promise<ChosenSources | undefined> {
  if (given(request.vars) || given(request.envFiles) || request.fromStack === true) {
    const merged = await collectVariables(
      { vars: request.vars, envFiles: request.envFiles, fromStack: request.fromStack, alias: request.alias },
      { ...io, services, dataDir: request.dataDir, stack },
    );

    return { merged, secretKeys: keys };
  }

  if (keys.length > 0) {
    return { merged: mergeSources([]), secretKeys: keys };
  }

  return services.isTTY ? askForVariables(request, services, io, stack) : undefined;
}

function warnClientExposed(keys: string[], services: ServiceContext): void {
  for (const key of keys) {
    const warning = clientExposedWarning(key);

    if (warning !== undefined) {
      services.ux.print(styled(warning, 'yellow', services.outputIsTTY === true));
    }
  }
}

export async function variablesForCreate(
  request: CreateVariablesRequest,
  services: ServiceContext,
  io: VariableIo = DEFAULT_VARIABLE_IO,
  savedToken: (alias: string) => SavedToken | undefined = readSavedToken,
): Promise<CreatedVariables> {
  const stack: StackImporter = (alias) => importFromStack({ org: request.org, alias }, { services, savedToken });
  const gathered = await gather(request, secretKeysOf(request.secrets), services, io, stack);

  if (gathered === undefined) {
    return { environmentVariables: [], secrets: [] };
  }

  warnClientExposed(gathered.secretKeys, services);

  const secrets = await completeSecrets(
    gathered.secretKeys,
    { services, readStdin: io.readStdin },
    (request.vars ?? []).map(parseAssignment),
  );

  services.ux.print(variablesSetLine(gathered.merged, services.outputIsTTY === true, 'ready to set', secrets));

  return { environmentVariables: gathered.merged.variables, secrets };
}
