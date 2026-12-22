import { styled } from '../core/style';
import type { EnvironmentVariableInput } from '../environments/types';
import type { MergedVariables } from './variable.merge';

function plural(count: number): string {
  return count === 1 ? 'variable' : 'variables';
}

function secretsPart(secrets: EnvironmentVariableInput[]): string {
  const noun = secrets.length === 1 ? 'secret' : 'secrets';

  return `${secrets.length} ${noun} (${secrets.map(({ key }) => key).join(', ')})`;
}

export function variablesSetLine(
  merged: MergedVariables,
  outputIsTTY: boolean,
  state = 'set',
  secrets: EnvironmentVariableInput[] = [],
): string {
  const total = merged.variables.length;
  const provenance = [
    ...merged.added.map(({ label, count }) => `${count} from ${label}`),
    ...merged.overrides.map(({ label, keys }) => `${keys.join(', ')} overridden by ${label}`),
  ];

  const attached = total > 0 && secrets.length > 0 && provenance.length > 0;
  const origin = provenance.length > 0 && !attached ? `: ${provenance.join(', ')}` : '';
  const variablesPart = `${total} ${plural(total)}${attached ? ` (${provenance.join(', ')})` : ''}`;
  const counted = [
    ...(total > 0 || secrets.length === 0 ? [variablesPart] : []),
    ...(secrets.length > 0 ? [secretsPart(secrets)] : []),
  ];

  return styled(`✔ ${counted.join(' and ')} ${state}${origin}.`, 'green', outputIsTTY);
}

export interface SecretRunKeys {
  set: string[];
  added: string[];
  updated: string[];
  moved: string[];
}

function runLine(keys: string[], noun: 'variable' | 'secret', state: string, outputIsTTY: boolean): string[] {
  if (keys.length === 0) {
    return [];
  }

  const label = keys.length === 1 ? noun : `${noun}s`;

  return [styled(`✔ ${keys.length} ${label} ${state}: ${keys.join(', ')}`, 'green', outputIsTTY)];
}

export function secretRunLines({ set, added, updated, moved }: SecretRunKeys, outputIsTTY: boolean): string[] {
  return [
    ...runLine(set, 'variable', 'set', outputIsTTY),
    ...runLine(added, 'secret', 'added', outputIsTTY),
    ...runLine(updated, 'secret', 'updated', outputIsTTY),
    ...runLine(moved, 'variable', 'moved to secrets', outputIsTTY),
  ];
}
