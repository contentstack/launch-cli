import type { Pagination } from '../core/render';
import type { EnvironmentVariable } from '../environments/types';
import type { VariableRow } from './variable.presenter';

export interface HeldSecret {
  key: string | undefined;
  updatedAt: string | undefined;
}

export interface VariablePage {
  rows: VariableRow[];
  pagination: Pagination;
}

export function pageOfVariables(
  variables: EnvironmentVariable[],
  secrets: HeldSecret[],
  limit: number,
  skip: number,
): VariablePage {
  const rows: VariableRow[] = [
    ...variables.map(({ key }): VariableRow => ({ type: 'variable', key })),
    ...secrets.map(({ key, updatedAt }): VariableRow => ({ type: 'secret', key, updatedAt })),
  ];

  return {
    rows: rows.slice(skip, skip + limit),
    pagination: { count: rows.length, limit, skip },
  };
}
