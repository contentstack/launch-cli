import { UsageError } from '../core/errors';
import { askSecret } from '../core/prompt';
import type { ServiceContext } from '../core/service-context';
import type { EnvironmentVariableInput } from '../environments/types';
import { SECRETS_WITHOUT_TERMINAL_MESSAGE } from '../secrets/secret.rules';
import { DEFAULT_SECRET_IO, readSecretValue } from '../secrets/secret.value';
import { sharedStdinError } from './variable.errors';
import type { Assignment } from './variable.parse';

export interface ValueDeps {
  services: ServiceContext;
  readStdin(): Promise<string>;
}

export function promptMessage(key: string, position: number, total: number): string {
  return total > 1 ? `Value for ${key} (${position}/${total})` : `Value for ${key}`;
}

async function valueFromStdin(key: string, readStdin: () => Promise<string>): Promise<string> {
  const value = (await readStdin()).replace(/\r?\n$/, '');

  if (value.trim() === '') {
    throw new UsageError(`No value for ${key} was piped in. Pipe the value into --var ${key}.`);
  }

  return value;
}

export async function completeValues(
  assignments: Assignment[],
  deps: ValueDeps,
): Promise<EnvironmentVariableInput[]> {
  const bare = assignments.filter((assignment) => assignment.value === undefined);

  if (bare.length > 1 && !deps.services.isTTY) {
    throw new UsageError(
      `${bare.length} variables have no value, and only one value can be piped in. ` +
        'Pass the others as --var <KEY>=<value>, or use --dotenv <path>.',
    );
  }

  const completed: EnvironmentVariableInput[] = [];
  let asked = 0;

  for (const { key, value } of assignments) {
    if (value !== undefined) {
      completed.push({ key, value });
      continue;
    }

    asked += 1;
    const answer = deps.services.isTTY
      ? await askSecret(deps.services.ux, promptMessage(key, asked, bare.length))
      : await valueFromStdin(key, deps.readStdin);

    completed.push({ key, value: answer });
  }

  return completed;
}

export function pipedSecrets(secrets: string[], assignments: Assignment[], services: ServiceContext): boolean {
  const piped = !services.isTTY && secrets.length > 0;

  if (piped && secrets.length > 1) {
    throw new UsageError(SECRETS_WITHOUT_TERMINAL_MESSAGE);
  }

  const bare = assignments.find((assignment) => assignment.value === undefined);

  if (piped && bare !== undefined) {
    throw sharedStdinError(bare.key, secrets[0]);
  }

  return piped;
}

export async function completeSecrets(
  keys: string[],
  deps: ValueDeps,
  assignments: Assignment[] = [],
): Promise<EnvironmentVariableInput[]> {
  pipedSecrets(keys, assignments, deps.services);

  const io = { ...DEFAULT_SECRET_IO, readStdin: deps.readStdin };
  const completed: EnvironmentVariableInput[] = [];

  for (const [index, key] of keys.entries()) {
    const value = await readSecretValue(key, deps.services, io, promptMessage(key, index + 1, keys.length));

    completed.push({ key, value });
  }

  return completed;
}
