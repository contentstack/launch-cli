import { MissingInputError, UsageError } from '../../../core/errors';
import type { UxLike } from '../../../core/prompt';
import VariablesUnset from './unset';

const SCOPE = { org: 'org1', project: 'proj1', environment: 'env1' };

interface Harness {
  answer?: boolean;
  isTTY?: boolean;
  yes?: boolean;
  key?: string[];
  updateFails?: Error;
  secrets?: string[];
}

function commandUnderTest(harness: Harness) {
  const lines: string[] = [];
  const inquired: unknown[] = [];
  const calls: string[] = [];
  const updates: unknown[] = [];
  const removals: unknown[] = [];
  const ux: UxLike = {
    print: (message: string) => {
      lines.push(message);
    },
    inquire: async (payload: unknown) => {
      inquired.push(payload);
      return harness.answer as never;
    },
  };
  const command = Object.create(VariablesUnset.prototype) as VariablesUnset;

  Object.assign(command, {
    ux,
    resolved: {
      org: 'org1',
      project: 'proj1',
      env: 'env1',
      yes: harness.yes ?? false,
      key: 'key' in harness ? harness.key : ['API_KEY'],
    },
    services: {
      ux,
      isTTY: harness.isTTY ?? true,
      outputIsTTY: false,
      api: {
        environments: {
          get: async () => {
            calls.push('get');
            return { name: 'staging', environmentVariables: [{ key: 'API_KEY', value: 'never-printed-value' }, { key: 'DEBUG', value: 'x' }] };
          },
        },
        secrets: {
          list: async () => {
            calls.push('list');
            return (harness.secrets ?? []).map((key) => ({ key, updatedAt: undefined }));
          },
          remove: async (params: unknown) => {
            calls.push('remove');
            removals.push(params);
          },
        },
        variables: {
          patch: async (params: unknown) => {
            calls.push('patch');
            updates.push(params);

            if (harness.updateFails) {
              throw harness.updateFails;
            }
          },
        },
      },
    },
  });

  return { command, lines, inquired, calls, updates, removals };
}

describe('launch:variables:unset', () => {
  it('confirms, removes only the named key and says so', async () => {
    const { command, lines, inquired, calls, updates } = commandUnderTest({ answer: true });

    await command.run();

    expect(inquired).toEqual([
      { type: 'confirm', name: 'confirm', message: 'Are you sure you want to remove the variable API_KEY from the "staging" environment?', default: false },
    ]);
    expect(calls).toEqual(['get', 'patch']);
    expect(updates).toEqual([{ ...SCOPE, unset: ['API_KEY'] }]);
    expect(lines).toEqual(['✔ Variable API_KEY removed from the "staging" environment.']);
    expect(lines.join('')).not.toContain('never-printed-value');
  });

  it('confirms once for a variable and a secret, patches the variable and deletes the secret', async () => {
    const { command, lines, inquired, calls, updates, removals } = commandUnderTest({
      answer: true,
      key: ['API_KEY', 'DB_PASSWORD'],
      secrets: ['DB_PASSWORD'],
    });

    await command.run();

    expect(inquired).toEqual([
      {
        type: 'confirm',
        name: 'confirm',
        message:
          'Are you sure you want to remove the variable API_KEY and the secret DB_PASSWORD from the "staging" environment?',
        default: false,
      },
    ]);
    expect(calls).toEqual(['get', 'list', 'patch', 'remove']);
    expect(updates).toEqual([{ ...SCOPE, unset: ['API_KEY'] }]);
    expect(removals).toEqual([{ ...SCOPE, key: 'DB_PASSWORD' }]);
    expect(lines).toEqual([
      '✔ Variable API_KEY removed from the "staging" environment.',
      '✔ Secret DB_PASSWORD removed from the "staging" environment.',
    ]);
  });

  it('skips the question when --yes was passed', async () => {
    const { command, inquired, calls, lines } = commandUnderTest({ yes: true });

    await command.run();

    expect(inquired).toEqual([]);
    expect(calls).toEqual(['get', 'patch']);
    expect(lines).toEqual(['✔ Variable API_KEY removed from the "staging" environment.']);
  });

  it('names the variable that was not removed and exits 3 without writing when the user declines', async () => {
    const { command, lines, updates } = commandUnderTest({ answer: false });

    const error = (await command.run().catch((thrown: unknown) => thrown)) as { oclif?: { exit?: number } };

    expect(error.oclif?.exit).toBe(3);
    expect(updates).toEqual([]);
    expect(lines).toEqual(['Variable API_KEY not removed.']);
  });

  it('names a key given twice once, in the singular, when it is declined', async () => {
    const { command, lines, updates } = commandUnderTest({ answer: false, key: ['API_KEY', 'API_KEY'] });

    const error = (await command.run().catch((thrown: unknown) => thrown)) as { oclif?: { exit?: number } };

    expect(error.oclif?.exit).toBe(3);
    expect(updates).toEqual([]);
    expect(lines).toEqual(['Variable API_KEY not removed.']);
  });

  it('names every variable that was not removed, in the plural, when several keys are declined', async () => {
    const { command, lines, updates } = commandUnderTest({ answer: false, key: ['API_KEY', 'DEBUG'] });

    const error = (await command.run().catch((thrown: unknown) => thrown)) as { oclif?: { exit?: number } };

    expect(error.oclif?.exit).toBe(3);
    expect(updates).toEqual([]);
    expect(lines).toEqual(['Variables API_KEY, DEBUG not removed.']);
  });

  it('words a declined secret as a secret, not as a variable, and exits 3 without deleting it', async () => {
    const { command, lines, updates, removals } = commandUnderTest({
      answer: false,
      key: ['DB_PASSWORD'],
      secrets: ['DB_PASSWORD'],
    });

    const error = (await command.run().catch((thrown: unknown) => thrown)) as { oclif?: { exit?: number } };

    expect(error.oclif?.exit).toBe(3);
    expect(updates).toEqual([]);
    expect(removals).toEqual([]);
    expect(lines).toEqual(['Secret DB_PASSWORD not removed.']);
  });

  it('exits 2 naming --yes without asking or writing when there is no terminal', async () => {
    const { command, inquired, updates, lines } = commandUnderTest({ isTTY: false });

    const error = (await command.run().catch((thrown: unknown) => thrown)) as UsageError;

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'Removing the variable API_KEY from the "staging" environment needs confirmation. Pass --yes to confirm without an interactive terminal.',
    );
    expect(inquired).toEqual([]);
    expect(updates).toEqual([]);
    expect(lines).toEqual([]);
  });

  it.each([[undefined], [[]]])('exits 2 naming --key when none was given (%p)', async (key) => {
    const { command, calls } = commandUnderTest({ key: key as string[] | undefined });

    const error = (await command.run().catch((thrown: unknown) => thrown)) as MissingInputError;

    expect(error).toBeInstanceOf(MissingInputError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toContain('--key');
    expect(calls).toEqual([]);
  });

  it('refuses a key that is not set without asking or writing', async () => {
    const { command, inquired, updates } = commandUnderTest({ key: ['NOPE'] });

    await expect(command.run()).rejects.toThrow('NOPE is not set in this environment.');
    expect(inquired).toEqual([]);
    expect(updates).toEqual([]);
  });

  it('propagates a failed write rather than reporting a success', async () => {
    const failure = new Error('update exploded');
    const { command, lines } = commandUnderTest({ yes: true, updateFails: failure });

    await expect(command.run()).rejects.toBe(failure);
    expect(lines).toEqual([]);
  });

  it('declares org, project, env and key and opts into the confirm gate', () => {
    expect(VariablesUnset.inputs).toEqual({
      org: { required: true },
      project: { required: true },
      env: { required: true },
      key: {},
      yes: {},
    });
    expect(Object.keys(VariablesUnset.flags).sort()).toEqual(['env', 'key', 'org', 'project', 'yes']);
  });
});
