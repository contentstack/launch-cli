import { InputDependencyError, UsageError } from './errors';
import type { InputSource } from './resolution';
import { isAbsent } from './values';
import type { FlagKey } from '../resources';

export type ResolvedValues = Record<string, unknown>;

export type InputSources = Partial<Record<string, InputSource>>;

export type Rule = (resolved: ResolvedValues, sources: InputSources) => void;

function isSupplied(value: unknown, source: InputSource | undefined): boolean {
  return source !== undefined && source !== 'default' && !isAbsent(value) && value !== false;
}

function list(keys: string[]): string {
  return keys.map((key) => `--${key}`).join(', ');
}

export function oneOfMessage(keys: string[], supplied: string[]): string {
  const detail = supplied.length === 0 ? 'none was supplied.' : `${list(supplied)} were supplied.`;

  return `Pass exactly one of ${list(keys)}; ${detail}`;
}

export function exactlyOneOf(...keys: FlagKey[]): Rule {
  return (resolved, sources) => {
    const supplied = keys.filter((key) => isSupplied(resolved[key], sources[key]));

    if (supplied.length !== 1) {
      throw new UsageError(oneOfMessage(keys, supplied));
    }
  };
}

export function atMostOneOf(...keys: FlagKey[]): Rule {
  return (resolved, sources) => {
    const supplied = keys.filter((key) => isSupplied(resolved[key], sources[key]));

    if (supplied.length > 1) {
      throw new UsageError(oneOfMessage(keys, supplied));
    }
  };
}

export function requireValueOf(
  flag: string,
  gate: string,
  allowed: readonly string[],
  value: string | undefined,
  display: (value: string) => string = (shown) => shown,
): void {
  if (value === undefined || !allowed.includes(value)) {
    const problem = value === undefined ? `without --${gate}` : `with --${gate} ${display(value)}`;
    const shown = allowed.map(display);
    const fix = shown.length === 1 ? `--${gate} ${shown[0]}` : `one of ${shown.join(', ')}`;

    throw new UsageError(`--${flag} cannot be used ${problem}. Use ${fix}.`);
  }
}

export function onlyWithValueOf(
  flag: FlagKey,
  gate: FlagKey,
  allowed: readonly string[],
  display?: (value: string) => string,
): Rule {
  return (resolved, sources) => {
    if (!(gate in resolved)) {
      throw new InputDependencyError(
        `--${flag} cannot be checked without --${gate}: declare ${gate} in the command inputs.`,
      );
    }

    if (!isSupplied(resolved[flag], sources[flag])) {
      return;
    }

    const value = resolved[gate];

    if (typeof value !== 'string' || !isSupplied(value, sources[gate])) {
      return;
    }

    requireValueOf(flag, gate, allowed, value, display);
  };
}

export function atLeastOneOf(...keys: FlagKey[]): Rule {
  return (resolved, sources) => {
    if (keys.some((key) => isSupplied(resolved[key], sources[key]))) {
      return;
    }

    throw new UsageError(`Pass at least one of ${list(keys)}; none was supplied.`);
  };
}
