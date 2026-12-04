import { REDACTED } from '../core/redact';
import { pairColumns, listColumns, WRITE_ONLY } from './variable.presenter';
import type { VariableRow } from './variable.presenter';

const ENVIRONMENT_UPDATED_AT = '2025-11-06T07:39:53.582Z';
const SECRET_UPDATED_AT = '2026-12-03T07:53:26.577Z';

function cells(row: VariableRow, updatedAt?: string): string[] {
  return listColumns(updatedAt).map((column) => column.value(row));
}

describe('variable presenter', () => {
  it('offers the key and masked value columns on their own', () => {
    expect(pairColumns().map((column) => column.header)).toEqual(['KEY', 'VALUE']);
  });

  it('renders variable and secret rows in one table with a type column, masking and never showing a value', () => {
    const variable = cells({ type: 'variable', key: 'API_URL', value: 'never-printed-abc' }, ENVIRONMENT_UPDATED_AT);
    const stripe = cells({ type: 'secret', key: 'STRIPE_KEY', updatedAt: SECRET_UPDATED_AT }, ENVIRONMENT_UPDATED_AT);
    const password = cells({ type: 'secret', key: 'DB_PASSWORD' }, ENVIRONMENT_UPDATED_AT);

    expect(listColumns().map((column) => column.header)).toEqual(['KEY', 'TYPE', 'VALUE', 'UPDATED']);
    expect(variable).toEqual(['API_URL', 'variable', REDACTED, ENVIRONMENT_UPDATED_AT]);
    expect(stripe).toEqual(['STRIPE_KEY', 'secret', WRITE_ONLY, SECRET_UPDATED_AT]);
    expect(password).toEqual(['DB_PASSWORD', 'secret', WRITE_ONLY, '-']);
    expect(variable.join(' ')).not.toContain('never-printed-abc');
  });

  it('never uses the environment update time for a secret row', () => {
    expect(cells({ type: 'secret', key: 'STRIPE_KEY' }, ENVIRONMENT_UPDATED_AT)[3]).toBe('-');
  });

  it.each([[undefined], [''], ['   ']])('renders a placeholder for a key that is %p', (key) => {
    expect(cells({ type: 'variable', key }, '2026-09-01')).toEqual(['-', 'variable', REDACTED, '2026-09-01']);
    expect(cells({ type: 'secret', key }, '2026-09-01')).toEqual(['-', 'secret', WRITE_ONLY, '-']);
  });

  it.each([[undefined], [''], ['   ']])('renders a placeholder for an update time that is %p', (updatedAt) => {
    expect(cells({ type: 'variable', key: 'API_KEY' }, updatedAt)).toEqual(['API_KEY', 'variable', REDACTED, '-']);
    expect(cells({ type: 'secret', key: 'STRIPE_KEY', updatedAt })).toEqual(['STRIPE_KEY', 'secret', WRITE_ONLY, '-']);
  });
});
