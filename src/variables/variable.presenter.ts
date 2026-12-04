import { REDACTED, redactedColumn } from '../core/redact';
import type { TableColumn } from '../core/render';
import { isAbsent } from '../core/values';
import type { EnvironmentVariable } from '../environments/types';

export const WRITE_ONLY = '(write-only)';

export type VariableRow =
  | ({ type: 'variable' } & EnvironmentVariable)
  | { type: 'secret'; key?: string; updatedAt?: string };

function text(value: string | undefined): string {
  return value === undefined || isAbsent(value) ? '-' : value;
}

export function pairColumns(): TableColumn<EnvironmentVariable>[] {
  return [{ header: 'KEY', value: (variable) => text(variable.key) }, redactedColumn('VALUE')];
}

export function listColumns(environmentUpdatedAt?: string): TableColumn<VariableRow>[] {
  return [
    { header: 'KEY', value: (row) => text(row.key) },
    { header: 'TYPE', value: (row) => row.type },
    { header: 'VALUE', value: (row) => (row.type === 'secret' ? WRITE_ONLY : REDACTED) },
    { header: 'UPDATED', value: (row) => text(row.type === 'secret' ? row.updatedAt : environmentUpdatedAt) },
  ];
}
