import { coreFlags } from '../../../core/catalog';
import type { UxLike } from '../../../core/prompt';
import { variableFlags } from '../../../variables/variable.inputs';
import { aliasRequiresFromStack, secretTakesKeyOnly, singleDotenv } from '../../../variables/variable.rules';
import { VariableSetter } from '../../../variables/variable.set';
import VariablesSet from './set';

function commandUnderTest(resolved: Record<string, unknown>, files: Record<string, string> = {}) {
  const lines: string[] = [];
  const updates: unknown[] = [];
  const ux: UxLike = {
    print: (message: string) => {
      lines.push(message);
    },
    inquire: async () => undefined as never,
  };
  const command = Object.create(VariablesSet.prototype) as VariablesSet;

  Object.assign(command, {
    ux,
    resolved,
    dataDir: '/work',
    services: {
      ux,
      isTTY: false,
      outputIsTTY: false,
      api: {
        variables: {
          patch: async (params: unknown) => {
            updates.push(params);
          },
        },
      },
    },
  });

  return { command, lines, updates, files };
}

describe('launch:variables:set', () => {
  it('sets the --var pairs through the variables patch and prints the provenance', async () => {
    const { command, lines, updates } = commandUnderTest({ org: 'o', project: 'p', env: 'e', var: ['A=1', 'B=2'] });

    await command.run();

    expect(updates).toEqual([
      { org: 'o', project: 'p', environment: 'e', set: [{ key: 'A', value: '1' }, { key: 'B', value: '2' }] },
    ]);
    expect(lines).toEqual(['✔ 2 variables set: 2 from --var.']);
  });

  it('hands --from-stack and --alias, the data directory and every source flag to the setter', async () => {
    const requests: unknown[] = [];
    jest.spyOn(VariableSetter.prototype, 'set').mockImplementation(async (request) => {
      requests.push(request);
    });

    const { command } = commandUnderTest({
      org: 'o',
      project: 'p',
      env: 'e',
      var: ['A=1'],
      secret: ['STRIPE_KEY', 'DB_PASSWORD'],
      dotenv: ['a.env'],
      'from-stack': true,
      alias: 'my-prod',
    });

    await command.run();

    expect(requests).toEqual([
      {
        org: 'o',
        project: 'p',
        environment: 'e',
        vars: ['A=1'],
        secrets: ['STRIPE_KEY', 'DB_PASSWORD'],
        envFiles: ['a.env'],
        fromStack: true,
        alias: 'my-prod',
        dataDir: '/work',
      },
    ]);
  });

  it('hands --yes to the setter next to the other fields, and nothing for it when the flag is absent', async () => {
    const requests: Record<string, unknown>[] = [];
    jest.spyOn(VariableSetter.prototype, 'set').mockImplementation(async (request) => {
      requests.push({ ...request });
    });

    await commandUnderTest({ org: 'o', project: 'p', env: 'e', secret: ['LEGACY_TOKEN'], yes: true }).command.run();
    await commandUnderTest({ org: 'o', project: 'p', env: 'e', secret: ['LEGACY_TOKEN'] }).command.run();

    expect(requests).toEqual([
      expect.objectContaining({ secrets: ['LEGACY_TOKEN'], yes: true, dataDir: '/work' }),
      expect.objectContaining({ secrets: ['LEGACY_TOKEN'] }),
    ]);
    expect(requests[1]).toHaveProperty('yes', undefined);
  });

  it('propagates a malformed --var as a usage error before any request', async () => {
    const { command, updates } = commandUnderTest({ org: 'o', project: 'p', env: 'e', var: ['A='] });

    await expect(command.run()).rejects.toThrow('A has an empty value.');
    expect(updates).toEqual([]);
  });

  it('declares org, project and env as required and every source flag as optional', () => {
    expect(VariablesSet.inputs).toEqual({
      org: { required: true },
      project: { required: true },
      env: { required: true },
      var: {},
      secret: {},
      dotenv: {},
      'from-stack': {},
      alias: {},
      yes: {},
    });
    expect(Object.keys(VariablesSet.flags).sort()).toEqual([
      'alias',
      'dotenv',
      'env',
      'from-stack',
      'org',
      'project',
      'secret',
      'var',
      'yes',
    ]);
    expect(VariablesSet.rules).toEqual([aliasRequiresFromStack, secretTakesKeyOnly, singleDotenv]);
    expect(Object.keys(VariablesSet.flags).sort()).toEqual(Object.keys(VariablesSet.inputs).sort());
  });

  it('words --secret and --yes for the move on its own copies and leaves the shared flags as they were', () => {
    expect(VariablesSet.flags.secret.description?.endsWith('Moves KEY to secrets if it is a variable.')).toBe(true);
    expect(VariablesSet.flags.secret.description).toContain(
      'else standard input when piped, except for a move without a terminal, which keeps the stored value and ignores a piped value.',
    );
    expect(VariablesSet.flags.yes.description).toBe('Move variables to secrets without a prompt');
    expect(VariablesSet.flags.secret).not.toBe(variableFlags.secret);
    expect(VariablesSet.flags.yes).not.toBe(coreFlags.yes);
    expect(variableFlags.secret.description).not.toContain('Moves KEY');
    expect(variableFlags.secret.description).not.toContain('except for a move');
    expect(variableFlags.secret.description).toContain('else standard input when piped');
    expect(coreFlags.yes.description).toBe('Skip the confirmation prompt');
  });
});
