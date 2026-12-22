import { gluedValue } from '../../test/support/glued-value';
import { secretRunLines, variablesSetLine } from './variable.summary';

describe('variable summary', () => {
  it('names the total, every source that added keys and every override', () => {
    const line = variablesSetLine(
      {
        variables: new Array(18).fill({ key: 'K', value: 'v' }),
        added: [
          { label: 'stack', count: 12 },
          { label: '.env', count: 6 },
        ],
        overrides: [{ label: '--var', keys: ['API_URL'] }],
      },
      false,
    );

    expect(line).toBe('✔ 18 variables set: 12 from stack, 6 from .env, API_URL overridden by --var.');
  });

  it('uses the singular for one variable', () => {
    const line = variablesSetLine(
      { variables: [{ key: 'A', value: '1' }], added: [{ label: '--var', count: 1 }], overrides: [] },
      false,
    );

    expect(line).toBe('✔ 1 variable set: 1 from --var.');
  });

  it('lists several overridden keys of one source together and several overriding sources in order', () => {
    const line = variablesSetLine(
      {
        variables: new Array(3).fill({ key: 'K', value: 'v' }),
        added: [{ label: 'stack', count: 3 }],
        overrides: [
          { label: '.env', keys: ['A', 'B'] },
          { label: '--var', keys: ['C'] },
        ],
      },
      false,
    );

    expect(line).toBe('✔ 3 variables set: 3 from stack, A, B overridden by .env, C overridden by --var.');
  });

  it('colours the line green only on a terminal', () => {
    const merged = { variables: [{ key: 'A', value: '1' }], added: [{ label: '--var', count: 1 }], overrides: [] };

    expect(variablesSetLine(merged, true)).not.toBe(variablesSetLine(merged, false));
    expect(variablesSetLine(merged, true)).toContain('1 variable set');
  });

  it('never contains a value', () => {
    const line = variablesSetLine(
      {
        variables: [{ key: 'API_KEY', value: 'never-printed-value' }],
        added: [{ label: '--var', count: 1 }],
        overrides: [{ label: '--var', keys: ['API_KEY'] }],
      },
      false,
    );

    expect(line).not.toContain('never-printed-value');
  });

  it('names the state it is given and leaves out the colon when no source added anything', () => {
    const merged = { variables: [], added: [], overrides: [] };

    expect(variablesSetLine(merged, false, 'ready to set')).toBe('✔ 0 variables ready to set.');
  });

  it('names the secret keys and the variables together, and no value of either', () => {
    const [variableValue, firstValue, secondValue] = [gluedValue(), gluedValue(), gluedValue()];
    const line = variablesSetLine(
      { variables: [{ key: 'X', value: variableValue }], added: [{ label: '--var', count: 1 }], overrides: [] },
      false,
      'ready to set',
      [
        { key: 'A', value: firstValue },
        { key: 'B', value: secondValue },
      ],
    );

    expect(line).toBe('✔ 1 variable (1 from --var) and 2 secrets (A, B) ready to set.');
    expect([variableValue, firstValue, secondValue].filter((value) => line.includes(value))).toEqual([]);
  });

  it('puts every origin and override right after the variable count, so none reads as the origin of a secret', () => {
    const line = variablesSetLine(
      {
        variables: [
          { key: 'X', value: gluedValue() },
          { key: 'Y', value: gluedValue() },
        ],
        added: [
          { label: 'a.env', count: 1 },
          { label: '--var', count: 1 },
        ],
        overrides: [{ label: '--var', keys: ['X'] }],
      },
      false,
      'ready to set',
      [{ key: 'A', value: gluedValue() }],
    );

    expect(line).toBe('✔ 2 variables (1 from a.env, 1 from --var, X overridden by --var) and 1 secret (A) ready to set.');
  });

  it('keeps the dash after the state when there are no secrets', () => {
    const merged = {
      variables: [{ key: 'X', value: gluedValue() }],
      added: [{ label: '--var', count: 1 }],
      overrides: [],
    };

    expect(variablesSetLine(merged, false, 'ready to set')).toBe('✔ 1 variable ready to set: 1 from --var.');
    expect(variablesSetLine(merged, false, 'ready to set', [])).toBe('✔ 1 variable ready to set: 1 from --var.');
  });

  it('counts only the secrets when there are no variables, and uses the singular for one', () => {
    const merged = { variables: [], added: [], overrides: [] };

    expect(variablesSetLine(merged, false, 'ready to set', [{ key: 'A', value: gluedValue() }])).toBe(
      '✔ 1 secret (A) ready to set.',
    );
    expect(
      variablesSetLine(merged, false, 'ready to set', [
        { key: 'A', value: gluedValue() },
        { key: 'B', value: gluedValue() },
      ]),
    ).toBe('✔ 2 secrets (A, B) ready to set.');
  });

  it('keeps the variables-only line when the secrets list is empty', () => {
    const merged = { variables: [], added: [], overrides: [] };

    expect(variablesSetLine(merged, false, 'ready to set', [])).toBe('✔ 0 variables ready to set.');
  });
});

describe('secret run summary', () => {
  it('says set, added, updated and moved to secrets on separate lines, in that order', () => {
    const lines = secretRunLines(
      { set: ['API_URL'], added: ['STRIPE_KEY'], updated: ['DB_PASSWORD'], moved: ['LEGACY_TOKEN'] },
      false,
    );

    expect(lines).toEqual([
      '✔ 1 variable set: API_URL',
      '✔ 1 secret added: STRIPE_KEY',
      '✔ 1 secret updated: DB_PASSWORD',
      '✔ 1 variable moved to secrets: LEGACY_TOKEN',
    ]);
  });

  it('uses the plural and lists every key of a kind', () => {
    const lines = secretRunLines({ set: ['A', 'B'], added: ['C', 'D'], updated: ['E', 'F'], moved: ['G', 'H'] }, false);

    expect(lines).toEqual([
      '✔ 2 variables set: A, B',
      '✔ 2 secrets added: C, D',
      '✔ 2 secrets updated: E, F',
      '✔ 2 variables moved to secrets: G, H',
    ]);
  });

  it.each([
    [{ set: [], added: ['A', 'B'], updated: [], moved: [] }, ['✔ 2 secrets added: A, B']],
    [{ set: ['A'], added: [], updated: [], moved: [] }, ['✔ 1 variable set: A']],
    [{ set: [], added: [], updated: ['A'], moved: [] }, ['✔ 1 secret updated: A']],
    [{ set: [], added: [], updated: [], moved: ['A'] }, ['✔ 1 variable moved to secrets: A']],
    [{ set: [], added: [], updated: [], moved: [] }, []],
  ])('prints no line for a kind with no keys (%j)', (keys, expected) => {
    expect(secretRunLines(keys, false)).toEqual(expected);
  });

  it('colours every line green only on a terminal', () => {
    const keys = { set: ['A'], added: ['B'], updated: ['C'], moved: ['D'] };

    expect(secretRunLines(keys, true)).toEqual(secretRunLines(keys, false).map((line) => `\u001b[32m${line}\u001b[39m`));
  });
});
