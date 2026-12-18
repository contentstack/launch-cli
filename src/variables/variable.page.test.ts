import { pageOfVariables } from './variable.page';

const VARIABLES = [{ key: 'A', value: 'never-printed-a' }, { key: 'B', value: 'never-printed-b' }];
const SECRETS = [
  { key: 'S1', updatedAt: '2026-12-03T07:53:26.577Z' },
  { key: 'S2', updatedAt: undefined },
  { key: 'S3', updatedAt: undefined },
];

describe('variable page', () => {
  it('lists the variables first and then the secrets, counting both', () => {
    const page = pageOfVariables(VARIABLES, SECRETS, 100, 0);

    expect(page.rows.map((row) => `${row.type}:${row.key}`)).toEqual([
      'variable:A',
      'variable:B',
      'secret:S1',
      'secret:S2',
      'secret:S3',
    ]);
    expect(page.pagination).toEqual({ count: 5, limit: 100, skip: 0 });
  });

  it('returns only the variables when the limit stops at the boundary', () => {
    const page = pageOfVariables(VARIABLES, SECRETS, 2, 0);

    expect(page.rows).toEqual([{ type: 'variable', key: 'A' }, { type: 'variable', key: 'B' }]);
    expect(page.pagination).toEqual({ count: 5, limit: 2, skip: 0 });
  });

  it('crosses from the last variable into the first secret', () => {
    const page = pageOfVariables(VARIABLES, SECRETS, 2, 1);

    expect(page.rows).toEqual([
      { type: 'variable', key: 'B' },
      { type: 'secret', key: 'S1', updatedAt: '2026-12-03T07:53:26.577Z' },
    ]);
    expect(page.pagination).toEqual({ count: 5, limit: 2, skip: 1 });
  });

  it('returns only secrets once skip passes every variable', () => {
    const page = pageOfVariables(VARIABLES, SECRETS, 10, 2);

    expect(page.rows.map((row) => row.type)).toEqual(['secret', 'secret', 'secret']);
    expect(page.pagination).toEqual({ count: 5, limit: 10, skip: 2 });
  });

  it('returns nothing when skip equals the number held, still reporting the total', () => {
    expect(pageOfVariables(VARIABLES, SECRETS, 10, 5)).toEqual({
      rows: [],
      pagination: { count: 5, limit: 10, skip: 5 },
    });
  });

  it('returns nothing when skip is past the end', () => {
    expect(pageOfVariables(VARIABLES, SECRETS, 10, 99).rows).toEqual([]);
  });

  it('pages variables alone and secrets alone', () => {
    expect(pageOfVariables(VARIABLES, [], 1, 1).rows).toEqual([{ type: 'variable', key: 'B' }]);
    expect(pageOfVariables([], SECRETS, 1, 2).rows).toEqual([{ type: 'secret', key: 'S3', updatedAt: undefined }]);
  });

  it('returns nothing and a zero count when the environment holds neither', () => {
    expect(pageOfVariables([], [], 100, 0)).toEqual({ rows: [], pagination: { count: 0, limit: 100, skip: 0 } });
  });

  it('keeps a variable value out of its row and does not alter the lists it was given', () => {
    const variables = [...VARIABLES];
    const secrets = [...SECRETS];

    const page = pageOfVariables(variables, secrets, 100, 0);

    expect(JSON.stringify(page)).not.toContain('never-printed');
    expect(variables).toEqual(VARIABLES);
    expect(secrets).toEqual(SECRETS);
  });
});
