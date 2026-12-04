import { styled } from '../core/style';
import type { MergedVariables } from './variable.merge';

function plural(count: number): string {
  return count === 1 ? 'variable' : 'variables';
}

export function variablesSetLine(merged: MergedVariables, outputIsTTY: boolean, state = 'set'): string {
  const total = merged.variables.length;
  const provenance = [
    ...merged.added.map(({ label, count }) => `${count} from ${label}`),
    ...merged.overrides.map(({ label, keys }) => `${keys.join(', ')} overridden by ${label}`),
  ];

  const origin = provenance.length > 0 ? ` — ${provenance.join(', ')}` : '';

  return styled(`✔ ${total} ${plural(total)} ${state}${origin}`, 'green', outputIsTTY);
}

export interface SecretRunKeys {
  set: string[];
  added: string[];
  updated: string[];
}

function runLine(keys: string[], noun: 'variable' | 'secret', state: string, outputIsTTY: boolean): string[] {
  if (keys.length === 0) {
    return [];
  }

  const label = keys.length === 1 ? noun : `${noun}s`;

  return [styled(`✔ ${keys.length} ${label} ${state}: ${keys.join(', ')}`, 'green', outputIsTTY)];
}

export function secretRunLines({ set, added, updated }: SecretRunKeys, outputIsTTY: boolean): string[] {
  return [
    ...runLine(set, 'variable', 'set', outputIsTTY),
    ...runLine(added, 'secret', 'added', outputIsTTY),
    ...runLine(updated, 'secret', 'updated', outputIsTTY),
  ];
}
