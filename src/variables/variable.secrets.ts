import { UsageError } from '../core/errors';
import type { ServiceContext } from '../core/service-context';
import { emptyValueError } from '../core/secret-input';
import {
  SecretKeyConflictError,
  emptyMoveError,
  moveNeedsConfirmationMessage,
  multiLineMoveError,
} from './variable.errors';
import type { Assignment } from './variable.parse';

export const MAX_ENTRIES = 128;

export const MAX_BYTES = 14 * 1024;
const ENTRY_OVERHEAD_BYTES = 4;

export const MAX_VALUE_LENGTH = 10_000;

export const STDIN_PATH = '-';

function listed(keys: string[]): string {
  return keys.join(', ');
}

function isOrAre(keys: string[]): string {
  return keys.length === 1 ? 'is' : 'are';
}

export function assertDistinctSecrets(keys: string[]): void {
  const repeated = [...new Set(keys.filter((key, index) => keys.indexOf(key) !== index))];

  if (repeated.length > 0) {
    throw new UsageError(
      `${listed(repeated)} ${repeated.length === 1 ? 'was' : 'were'} passed to --secret more than once. ` +
        'Pass each key once.',
    );
  }
}

export function assertNotAlsoVariable(assignments: Assignment[], keys: string[]): void {
  const clashing = keys.filter((key) => assignments.some((assignment) => assignment.key === key));

  if (clashing.length > 0) {
    throw new UsageError(
      `${listed(clashing)} ${isOrAre(clashing)} in both --var and --secret. ` +
        'A secret value never goes on the command line: remove it from --var.',
    );
  }
}

export function assertNoBareVariables(assignments: Assignment[], services: ServiceContext): void {
  const bare = assignments.filter(({ value }) => value === undefined).map(({ key }) => key);

  if (bare.length > 0 && !services.isTTY) {
    throw new UsageError(
      `${listed(bare)} ${bare.length === 1 ? 'has' : 'have'} no value. ` +
        'With --secret, standard input is for the secret: pass --var <KEY>=<value>, or use --dotenv <path>.',
    );
  }
}

export function assertPipedValues(lacking: string[], services: ServiceContext, dotenvOnStdin: boolean): void {
  if (!services.isTTY && dotenvOnStdin && lacking.length > 0) {
    throw new UsageError(
      `No value for ${listed(lacking)} was found in the dotenv text on standard input. ` +
        `Add ${lacking.map((key) => `${key}=<value>`).join(', ')} to it.`,
    );
  }

  if (!services.isTTY && lacking.length > 1) {
    throw new UsageError(
      `${listed(lacking)} each need a value, and only one value can be piped in. ` +
        'Pipe KEY=value lines into --dotenv - instead, or use --dotenv <path>.',
    );
  }
}

export function assertStreamKeysNamed(streamKeys: string[], secretKeys: string[]): void {
  const unnamed = streamKeys.filter((key) => !secretKeys.includes(key));

  if (unnamed.length > 0) {
    const one = unnamed.length === 1;

    throw new UsageError(
      `The dotenv text on standard input holds ${listed(unnamed)}, ` +
        `which ${one ? 'is' : 'are'} not named in --secret and would be saved as ` +
        `${one ? 'a readable variable' : 'readable variables'}. ` +
        `Name ${one ? 'it' : 'them'} in --secret, remove ${one ? 'it' : 'them'} from the input, ` +
        'or use --dotenv <path> to set variables and secrets together.',
    );
  }
}

export function assertNoDotenvOnTerminal(envFiles: string[] | undefined, services: ServiceContext): void {
  if (services.isTTY && (envFiles ?? []).includes(STDIN_PATH)) {
    throw new UsageError(
      '--dotenv - reads the dotenv text from standard input, and this is a terminal. ' +
        'Pipe it in, for example: printf \'STRIPE_KEY=%s\\n\' "$STRIPE_KEY" | ' +
        'csdx launch:variables:set --secret STRIPE_KEY --dotenv -, or use --dotenv <path>.',
    );
  }
}

export function assertMovesConfirmable(moves: string[], services: ServiceContext, yes: boolean | undefined): void {
  if (moves.length > 0 && !services.isTTY && yes !== true) {
    throw new UsageError(moveNeedsConfirmationMessage(moves));
  }
}

export function assertStoredValuesSingleLine(keys: string[], stored: Map<string, string | null>): void {
  const multiLine = keys.filter((key) => /[\r\n]/.test(stored.get(key) ?? ''));

  if (multiLine.length > 0) {
    throw multiLineMoveError(multiLine);
  }
}

export function assertStoredValuesNotEmpty(keys: string[], stored: Map<string, string | null>): void {
  const empty = keys.filter((key) => stored.has(key) && (stored.get(key) ?? '').trim() === '');

  if (empty.length > 0) {
    throw emptyMoveError(empty);
  }
}

export function assertNotHeldSecrets(variableKeys: string[], heldSecrets: Set<string>): void {
  const secrets = [...new Set(variableKeys)].filter((key) => heldSecrets.has(key));

  if (secrets.length > 0) {
    throw new SecretKeyConflictError(secrets);
  }
}

export function assertSecretValue(key: string, value: string): void {
  if (value.trim() === '') {
    throw emptyValueError(key);
  }

  if (/[\r\n]/.test(value)) {
    throw new UsageError(
      `The value for ${key} has more than one line. A secret value must be a single line; nothing was changed.`,
    );
  }

  if (value.length > MAX_VALUE_LENGTH) {
    throw new UsageError(
      `The value for ${key} is ${value.length} characters, ` +
        `and one value is limited to ${MAX_VALUE_LENGTH} characters; nothing was changed.`,
    );
  }
}

export interface Held {
  variables: Set<string>;
  secrets: Set<string>;
}

export function assertEntryLimit(held: Held, variableKeys: string[], secretKeys: string[]): void {
  const total =
    new Set([...held.variables, ...variableKeys]).size + new Set([...held.secrets, ...secretKeys]).size;

  if (total > MAX_ENTRIES) {
    throw new UsageError(
      `This change would leave ${total} variables and secrets in the environment, ` +
        `and the limit is ${MAX_ENTRIES}. Nothing was changed.`,
    );
  }
}

export function assertByteLimit(entries: { key: string; value: string }[]): void {
  const total = entries.reduce(
    (sum, entry) => sum + Buffer.byteLength(entry.key) + Buffer.byteLength(entry.value) + ENTRY_OVERHEAD_BYTES,
    0,
  );

  if (total >= MAX_BYTES) {
    throw new UsageError(
      `This request counts ${total} bytes, which includes ${ENTRY_OVERHEAD_BYTES} bytes for each entry, ` +
        `and one request must stay under ${MAX_BYTES} bytes (14 KB). Nothing was changed.`,
    );
  }
}

export function withoutTrailingNewline(text: string): string {
  return text.replace(/\r?\n$/, '');
}
