import { REDACTED } from '../../../core/redact';
import type { UxLike } from '../../../core/prompt';
import { LaunchApiError, refusalError } from '../../../transport/errors';
import VariablesList from './list';

function refused(status: number, message: string): LaunchApiError {
  const code = `launch.TEST.${status}`;

  return new LaunchApiError(status, [{ code }], { [code]: message });
}

const FORBIDDEN = 'Permission is needed to view the secrets of this environment.';
const NOT_FOUND = 'The project or environment was not found.';

const RESOLVED = { org: 'org1', project: 'proj1', env: 'env1', limit: 100, skip: 0 };

function commandUnderTest(
  environment: unknown,
  resolved: Record<string, unknown> = RESOLVED,
  answer: () => Promise<unknown> = async () => environment,
  secrets: () => Promise<unknown> = async () => [],
  outputIsTTY = false,
) {
  const lines: string[] = [];
  const ux: UxLike = {
    print: (message: string) => {
      lines.push(message);
    },
    inquire: async () => undefined as never,
  };
  const fetched: unknown[] = [];
  const fetchedSecrets: unknown[] = [];
  const command = Object.create(VariablesList.prototype) as VariablesList;

  Object.assign(command, {
    ux,
    resolved,
    services: {
      ux,
      outputIsTTY,
      api: {
        environments: {
          get: async (params: unknown) => {
            fetched.push(params);
            return answer();
          },
        },
        secrets: {
          list: async (params: unknown) => {
            fetchedSecrets.push(params);
            return secrets();
          },
        },
      },
    },
  });

  return { command, lines, fetched, fetchedSecrets };
}

describe('launch:variables:list', () => {
  it('lists each key with a masked value and the environment update time, never a value', async () => {
    const { command, lines, fetched, fetchedSecrets } = commandUnderTest({
      uid: 'env1',
      updatedAt: '2026-09-01',
      environmentVariables: [
        { key: 'API_KEY', value: 'never-printed-abc' },
        { key: 'API_URL', value: 'https://example.test' },
      ],
    });

    await command.run();

    const output = lines.join('\n');

    expect(fetched).toEqual([{ org: 'org1', project: 'proj1', environment: 'env1' }]);
    expect(fetchedSecrets).toEqual([{ org: 'org1', project: 'proj1', environment: 'env1' }]);
    expect(lines[1]).toBe('│  KEY      │  TYPE      │  VALUE   │  UPDATED     │');
    expect(lines[3]).toBe(`│  API_KEY  │  variable  │  ${REDACTED}  │  2026-09-01  │`);
    expect(lines[5]).toBe(`│  API_URL  │  variable  │  ${REDACTED}  │  2026-09-01  │`);
    expect(lines[lines.length - 1]).toBe('Showing 1-2 of 2');
    expect(output).toContain('API_KEY');
    expect(output).not.toContain('never-printed-abc');
    expect(output).not.toContain('https://example.test');
  });

  it('lists a secret after the variables as write-only with its own update time', async () => {
    const { command, lines } = commandUnderTest(
      { updatedAt: '2026-09-01', environmentVariables: [{ key: 'API_URL', value: 'never-printed-abc' }] },
      RESOLVED,
      undefined,
      async () => [
        { key: 'STRIPE_KEY', updatedAt: '2026-12-03' },
        { key: 'DB_PASSWORD', updatedAt: undefined },
      ],
    );

    await command.run();

    expect(lines[3]).toBe(`│  API_URL      │  variable  │  ${REDACTED}        │  2026-09-01  │`);
    expect(lines[5]).toBe('│  STRIPE_KEY   │  secret    │  (write-only)  │  2026-12-03  │');
    expect(lines[7]).toBe('│  DB_PASSWORD  │  secret    │  (write-only)  │  -           │');
    expect(lines[lines.length - 1]).toBe('Showing 1-3 of 3');
    expect(lines.join('\n')).not.toContain('never-printed-abc');
  });

  it('pages the secrets after the variables with limit and skip', async () => {
    const { command, lines } = commandUnderTest(
      { environmentVariables: [{ key: 'A', value: 'a1' }] },
      { ...RESOLVED, limit: 1, skip: 1 },
      undefined,
      async () => [
        { key: 'S1', updatedAt: undefined },
        { key: 'S2', updatedAt: undefined },
      ],
    );

    await command.run();

    expect(lines.join('\n')).toContain('S1');
    expect(lines.join('\n')).not.toContain('S2');
    expect(lines.join('\n')).not.toContain('│  A ');
    expect(lines[lines.length - 1]).toBe('Showing 2-2 of 3');
  });

  it('prints the variables table and then a yellow warning when the secrets are refused', async () => {
    const { command, lines } = commandUnderTest(
      { updatedAt: '2026-09-01', environmentVariables: [{ key: 'A', value: 'never-printed-abc' }] },
      undefined,
      undefined,
      async () => Promise.reject(refused(403, FORBIDDEN)),
      true,
    );

    await expect(command.run()).resolves.toBeUndefined();

    expect(lines[3]).toContain('A');
    expect(lines[lines.length - 2]).toBe('Showing 1-1 of 1');
    expect(lines[lines.length - 1]).toBe(`\u001b[33m${FORBIDDEN}\u001b[39m`);
    expect(lines.join('\n')).not.toContain('never-printed-abc');
  });

  it('prints the warning without colour off a terminal and for a missing secrets route', async () => {
    const { command, lines } = commandUnderTest(
      { environmentVariables: [{ key: 'A', value: 'a1' }] },
      undefined,
      undefined,
      async () => Promise.reject(refused(404, NOT_FOUND)),
    );

    await command.run();

    expect(lines[lines.length - 1]).toBe(NOT_FOUND);
  });

  it('prints the empty placeholder and the warning when there are no variables and the secrets are refused', async () => {
    const { command, lines } = commandUnderTest({}, undefined, undefined, async () =>
      Promise.reject(refused(403, FORBIDDEN)),
    );

    await command.run();

    expect(lines).toEqual(['No records found.', FORBIDDEN]);
  });

  it('fails when the secrets read is answered with a status other than 403 or 404', async () => {
    const failure = refused(500, 'The secrets read failed.');
    const { command, lines } = commandUnderTest(
      { environmentVariables: [{ key: 'A', value: 'a1' }] },
      undefined,
      undefined,
      async () => Promise.reject(failure),
    );

    await expect(command.run()).rejects.toBe(failure);
    expect(lines).toEqual([]);
  });

  it.each([[429], [503]])('fails when the secrets read is answered with a %i', async (status) => {
    const failure = refused(status, 'The secrets read failed.');
    const { command, lines } = commandUnderTest(
      { environmentVariables: [{ key: 'A', value: 'a1' }] },
      undefined,
      undefined,
      async () => Promise.reject(failure),
    );

    await expect(command.run()).rejects.toBe(failure);
    expect(lines).toEqual([]);
  });

  it('fails with a session-expired 403 from the secrets read and prints no table', async () => {
    const failure = refusalError(403, { error_message: 'The access token is invalid or expired' }, {});
    const { command, lines } = commandUnderTest(
      { environmentVariables: [{ key: 'A', value: 'a1' }] },
      undefined,
      undefined,
      async () => Promise.reject(failure),
    );

    await expect(command.run()).rejects.toBe(failure);
    expect(lines).toEqual([]);
  });

  it('fails when the secrets read fails without an API answer', async () => {
    const failure = new Error('secrets failed');
    const { command, lines } = commandUnderTest(
      { environmentVariables: [{ key: 'A', value: 'a1' }] },
      undefined,
      undefined,
      async () => Promise.reject(failure),
    );

    await expect(command.run()).rejects.toBe(failure);
    expect(lines).toEqual([]);
  });

  it('applies limit and skip to the variables and numbers the footer from skip', async () => {
    const { command, lines } = commandUnderTest(
      {
        environmentVariables: [
          { key: 'A', value: 'a1' },
          { key: 'B', value: 'b1' },
          { key: 'C', value: 'c1' },
        ],
      },
      { ...RESOLVED, limit: 1, skip: 1 },
    );

    await command.run();

    const output = lines.join('\n');

    expect(output).toContain('B');
    expect(output).not.toContain('│  A ');
    expect(output).not.toContain('│  C ');
    expect(lines[lines.length - 1]).toBe('Showing 2-2 of 3');
  });

  it.each([[{}], [{ environmentVariables: [] }], [{ environmentVariables: null }]])(
    'prints only the empty-table placeholder for an environment with no variables (%p)',
    async (environment) => {
      const { command, lines } = commandUnderTest(environment);

      await command.run();

      expect(lines).toEqual(['No records found.']);
    },
  );

  it('renders a placeholder for a variable that carries no key and still hides its value', async () => {
    const { command, lines } = commandUnderTest({ environmentVariables: [{ value: 'secret-value' }] });

    await command.run();

    expect(lines[3]).toBe(`│  -    │  variable  │  ${REDACTED}  │  -        │`);
    expect(lines.join('\n')).not.toContain('secret-value');
  });

  it('propagates a failed environment request', async () => {
    const failure = new Error('get failed');
    const { command } = commandUnderTest(undefined, undefined, async () => Promise.reject(failure));

    await expect(command.run()).rejects.toBe(failure);
  });

  it('declares org, project and env as required and limit and skip as optional', () => {
    expect(VariablesList.inputs).toEqual({
      org: { required: true },
      project: { required: true },
      env: { required: true },
      limit: {},
      skip: {},
    });
    expect(Object.keys(VariablesList.flags).sort()).toEqual(['env', 'limit', 'org', 'project', 'skip']);
    expect(Object.keys(VariablesList.flags).sort()).toEqual(Object.keys(VariablesList.inputs).sort());
  });
});
