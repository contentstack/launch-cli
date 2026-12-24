import { askSecret } from '../core/prompt';
import { styled } from '../core/style';
import { clientExposedWarning, DEFAULT_SECRET_IO, readWithin } from '../core/secret-input';
import type { SecretValueIo } from '../core/secret-input';
import type { ServiceContext } from '../core/service-context';
import type { EnvironmentParams } from '../environments/environments.api';
import type { EnvironmentVariableInput } from '../environments/types';
import { chooseSources } from './variable.chooser';
import { STDIN_LABEL, refuseFolders } from './variable.files';
import { DEFAULT_VARIABLE_IO, given } from './variable.io';
import type { VariableIo } from './variable.io';
import type { MergedVariables } from './variable.merge';
import { askMove, askMoveConfirmed } from './variable.move';
import type { MoveAnswer } from './variable.move';
import { parseDotenv } from './variable.dotenv';
import { parseAssignment } from './variable.parse';
import {
  STDIN_PATH,
  assertByteLimit,
  assertDistinctSecrets,
  assertEntryLimit,
  assertMovesConfirmable,
  assertNoBareVariables,
  assertNoDotenvOnTerminal,
  assertNotAlsoVariable,
  assertNotHeldSecrets,
  assertPipedValues,
  assertSecretValue,
  assertStoredValuesNotEmpty,
  assertStoredValuesSingleLine,
  assertStreamKeysNamed,
  withoutTrailingNewline,
} from './variable.secrets';
import { collectVariables } from './variable.sources';
import { importFromStack, readSavedToken } from './variable.stack';
import type { SavedToken } from './variable.stack';
import { secretRunLines, variablesSetLine } from './variable.summary';
import { promptMessage } from './variable.values';
import { asMoveFailureAfterSave } from '../secrets/secrets.errors';
import { LaunchApiError } from '../transport/errors';
import type { SecretInput } from './variables.api';
import { setVariables } from './variable.writer';

export interface SetVariablesRequest extends EnvironmentParams {
  vars: string[] | undefined;
  envFiles: string[] | undefined;
  dataDir: string;
  fromStack?: boolean;
  alias?: string;
  secrets?: string[];
  yes?: boolean;
}

export const NO_CHANGES_LINE = 'No changes made.';
export const SKIPPED_LINE = 'Skipped adding variables.';
export const CHOOSE_SOURCES_MESSAGE = 'Add variables from';

function keysOf(entries: { key?: string | undefined }[]): Set<string> {
  return new Set(entries.flatMap(({ key }) => (key === undefined ? [] : [key])));
}

function storedValuesOf(
  entries: { key?: string | undefined; value?: string | null | undefined }[],
): Map<string, string | null> {
  return new Map(
    entries.flatMap(({ key, value }) => (key === undefined || value === undefined ? [] : [[key, value] as const])),
  );
}

const FIRST_REFUSAL_STATUS = 400;
const LAST_REFUSAL_STATUS = 499;
const REQUEST_TIMEOUT_STATUS = 408;

function refused(error: unknown): boolean {
  return (
    error instanceof LaunchApiError &&
    error.status >= FIRST_REFUSAL_STATUS &&
    error.status <= LAST_REFUSAL_STATUS &&
    error.status !== REQUEST_TIMEOUT_STATUS
  );
}

function notMovedLine(key: string, error: unknown): string {
  return refused(error)
    ? `${key} was not moved to secrets.`
    : `${key}: the move was not confirmed. Check with launch:variables:list.`;
}

export class VariableSetter {
  constructor(
    private readonly services: ServiceContext,
    private readonly io: VariableIo = DEFAULT_VARIABLE_IO,
    private readonly savedToken: (alias: string) => SavedToken | undefined = readSavedToken,
    private readonly secretIo: SecretValueIo = DEFAULT_SECRET_IO,
  ) {}

  async set(request: SetVariablesRequest): Promise<void> {
    const secrets = request.secrets ?? [];

    if (secrets.length > 0) {
      await this.setWithSecrets(request, secrets);
      return;
    }

    const { ux } = this.services;
    const stack = this.stackOf(request);
    const prompt = { message: CHOOSE_SOURCES_MESSAGE, skippable: false };
    const asked = !given(request.vars) && !given(request.envFiles) && request.fromStack !== true && this.services.isTTY;
    const merged: MergedVariables | undefined = asked
      ? (await chooseSources(request.dataDir, this.services, this.io, stack, prompt))?.merged
      : await collectVariables(
        {
          vars: request.vars,
          envFiles: request.envFiles,
          autoDetect: true,
          fromStack: request.fromStack,
          alias: request.alias,
        },
        { ...this.io, services: this.services, dataDir: request.dataDir, stack },
      );

    if (merged === undefined) {
      ux.print(styled(SKIPPED_LINE, 'yellow', this.services.outputIsTTY === true));
      return;
    }

    if (merged.variables.length === 0) {
      ux.print(styled(NO_CHANGES_LINE, 'yellow', this.services.outputIsTTY === true));
      return;
    }

    await setVariables(
      this.services.api.variables,
      { org: request.org, project: request.project, environment: request.environment },
      merged.variables,
      { lister: this.services.api.secrets },
    );

    ux.print(variablesSetLine(merged, this.services.outputIsTTY === true));
  }

  private stackOf(request: SetVariablesRequest) {
    return (alias?: string) =>
      importFromStack({ org: request.org, alias }, { services: this.services, savedToken: this.savedToken });
  }

  private async askValue(key: string, lacking: string[]): Promise<string> {
    const value = this.services.isTTY
      ? await askSecret(this.services.ux, promptMessage(key, lacking.indexOf(key) + 1, lacking.length))
      : withoutTrailingNewline(await readWithin(this.secretIo));

    assertSecretValue(key, value);

    return value;
  }

  private async readSources(request: SetVariablesRequest) {
    let dotenvOnStdin = false;
    let stdinText = '';
    const merged = await collectVariables(
      {
        vars: request.vars,
        envFiles: request.envFiles,
        autoDetect: false,
        fromStack: request.fromStack,
        alias: request.alias,
      },
      {
        ...this.io,
        readFile: async (path) => {
          if (path !== STDIN_PATH) {
            return this.io.readFile(path);
          }

          dotenvOnStdin = true;
          stdinText = await readWithin({ ...this.secretIo, readStdin: this.io.readStdin }, 'dotenv');

          return stdinText;
        },
        labelOf: (path) => (path === STDIN_PATH ? STDIN_LABEL : undefined),
        services: this.services,
        dataDir: request.dataDir,
        stack: this.stackOf(request),
      },
    );

    return { merged, dotenvOnStdin, stdinText };
  }

  private async askAbout(key: string, hasValue: boolean): Promise<MoveAnswer> {
    if (hasValue) {
      return (await askMoveConfirmed(this.services.ux, key)) ? 'keep' : 'cancel';
    }

    return askMove(this.services.ux, key);
  }

  private async decideMoves(moves: string[], sourced: Map<string, string>, yes: boolean | undefined) {
    const typed = new Map<string, string>();
    const cancelled = new Set<string>();

    for (const key of moves) {
      const answer = this.services.isTTY && yes !== true ? await this.askAbout(key, sourced.has(key)) : 'keep';

      if (answer === 'cancel') {
        cancelled.add(key);
      } else if (answer === 'new') {
        typed.set(key, await this.askValue(key, [key]));
      }
    }

    return { typed, cancelled };
  }

  private async setWithSecrets(request: SetVariablesRequest, keys: string[]): Promise<void> {
    const { ux, api } = this.services;
    const colour = this.services.outputIsTTY === true;
    const scope = { org: request.org, project: request.project, environment: request.environment };
    const assignments = (request.vars ?? []).map(parseAssignment);

    refuseFolders(request.envFiles ?? [], this.io);
    assertDistinctSecrets(keys);
    assertNotAlsoVariable(assignments, keys);
    assertNoBareVariables(assignments, this.services);
    assertNoDotenvOnTerminal(request.envFiles, this.services);

    const environment = await api.environments.get(scope);
    const heldSecrets = keysOf(await api.secrets.list(scope));
    const heldVariables = keysOf(environment.environmentVariables ?? []);
    const moves = keys.filter((key) => heldVariables.has(key));

    assertMovesConfirmable(moves, this.services, request.yes);

    keys.forEach((key) => {
      const warning = clientExposedWarning(key);

      if (warning !== undefined) {
        ux.print(styled(warning, 'yellow', colour));
      }
    });

    const { merged, dotenvOnStdin, stdinText } = await this.readSources(request);
    const sourced = new Map<string, string>();
    const variables: EnvironmentVariableInput[] = [];

    for (const entry of merged.variables) {
      if (keys.includes(entry.key)) {
        assertSecretValue(entry.key, entry.value);
        sourced.set(entry.key, entry.value);
      } else {
        variables.push(entry);
      }
    }

    const unvalued = moves.filter((key) => !sourced.has(key));

    const stored = storedValuesOf(environment.environmentVariables ?? []);

    assertStoredValuesSingleLine(unvalued, stored);
    assertStoredValuesNotEmpty(unvalued, stored);

    const lacking = keys.filter((key) => !sourced.has(key) && !moves.includes(key));

    assertPipedValues(lacking, this.services, dotenvOnStdin);

    if (dotenvOnStdin) {
      const streamed = parseDotenv(stdinText);

      assertStreamKeysNamed([...streamed.variables.map(({ key }) => key), ...streamed.skipped], keys);
    }

    const variableKeys = variables.map(({ key }) => key);

    assertNotHeldSecrets(variableKeys, heldSecrets);
    assertEntryLimit(
      { variables: new Set([...heldVariables].filter((key) => !moves.includes(key))), secrets: heldSecrets },
      variableKeys,
      keys,
    );

    const { typed, cancelled } = await this.decideMoves(moves, sourced, request.yes);
    const keeping = unvalued.filter((key) => !typed.has(key) && !cancelled.has(key));
    const secrets: SecretInput[] = [];

    for (const key of keys.filter((candidate) => !keeping.includes(candidate) && !cancelled.has(candidate))) {
      secrets.push({ key, value: sourced.get(key) ?? typed.get(key) ?? (await this.askValue(key, lacking)) });
    }

    if (variables.length === 0 && secrets.length === 0 && keeping.length === 0) {
      ux.print(styled(NO_CHANGES_LINE, 'yellow', colour));
      return;
    }

    assertByteLimit([...variables, ...secrets]);

    await setVariables(api.variables, scope, variables, { secrets, lister: api.secrets });

    const patchSaved = variables.length > 0 || secrets.length > 0;

    const summary = (moved: string[]) =>
      secretRunLines(
        {
          set: variableKeys,
          added: keys.filter((key) => !heldSecrets.has(key) && !moves.includes(key)),
          updated: keys.filter((key) => heldSecrets.has(key)),
          moved,
        },
        colour,
      );
    const moved = moves.filter((key) => !cancelled.has(key));

    if (keeping.length > 0) {
      await api.secrets.moveFromVariables({ ...scope, keys: keeping }).catch((error: unknown) => {
        summary(moved.filter((key) => !keeping.includes(key))).forEach((line) => ux.print(line));
        keeping.forEach((key) => ux.print(styled(notMovedLine(key, error), 'red', colour)));

        throw patchSaved ? asMoveFailureAfterSave(error) : error;
      });
    }

    summary(moved).forEach((line) => ux.print(line));
  }
}
