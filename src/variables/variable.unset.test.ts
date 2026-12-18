import { UsageError } from '../core/errors';
import type { UxLike } from '../core/prompt';
import type { ServiceContext } from '../core/service-context';
import type { Environment } from '../environments/types';
import { LaunchApiError, LaunchNetworkError, refusalError } from '../transport/errors';
import type { PatchVariablesParams } from './variables.api';
import { RemovalFailedError, SecretsNotRemovedError, SecretsRemovalStoppedError } from './variable.errors';
import { VariableRemover } from './variable.unset';

const SCOPE = { org: 'org1', project: 'proj1', environment: 'env1' };

interface Harness {
  held?: Environment;
  secrets?: { key?: string; updatedAt?: string }[];
  answer?: boolean;
  outputIsTTY?: boolean;
  secretFailures?: Record<string, unknown>;
  patchFailure?: unknown;
  readFailure?: unknown;
  secretsReadFailure?: unknown;
}

const HELD: Environment = {
  name: 'staging',
  environmentVariables: [
    { key: 'API_KEY', value: 'never-printed-value' },
    { key: 'DEBUG', value: 'true' },
  ],
};

const SECRETS = [{ key: 'DB_PASSWORD' }, { key: 'STRIPE_KEY' }];

function harnessed(harness: Harness = {}) {
  const printed: string[] = [];
  const order: string[] = [];
  const questions: string[] = [];
  const requirements: string[] = [];
  const patches: PatchVariablesParams[] = [];
  const removals: string[] = [];
  const ux: UxLike = {
    print: (message: string) => {
      printed.push(message);
    },
    inquire: async () => undefined as never,
  };
  const services = {
    ux,
    isTTY: true,
    outputIsTTY: harness.outputIsTTY ?? false,
    api: {
      environments: {
        get: async () => {
          order.push('get');

          if (harness.readFailure !== undefined) {
            throw harness.readFailure;
          }

          return harness.held ?? HELD;
        },
      },
      secrets: {
        list: async () => {
          order.push('list');

          if (harness.secretsReadFailure !== undefined) {
            throw harness.secretsReadFailure;
          }

          return harness.secrets ?? SECRETS;
        },
        remove: async (params: { key: string }) => {
          order.push(`remove ${params.key}`);
          removals.push(params.key);

          if (harness.secretFailures && params.key in harness.secretFailures) {
            throw harness.secretFailures[params.key];
          }
        },
      },
      variables: {
        patch: async (params: PatchVariablesParams) => {
          order.push('patch');
          patches.push(params);

          if (harness.patchFailure !== undefined) {
            throw harness.patchFailure;
          }

          return [];
        },
      },
    },
  } as unknown as ServiceContext;
  const confirm = async (question: string, requirement: string) => {
    order.push('confirm');
    questions.push(question);
    requirements.push(requirement);
    return harness.answer ?? true;
  };

  return {
    printed,
    order,
    questions,
    requirements,
    patches,
    removals,
    services,
    remover: new VariableRemover(services, confirm),
  };
}

function forbidden(): LaunchApiError {
  return new LaunchApiError(403, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.WRITE_FORBIDDEN' }], {
    'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.WRITE_FORBIDDEN': 'Permission is needed to change the secrets.',
  });
}

describe('variable remover', () => {
  it('works out each key kind, confirms once, patches the variables once and deletes each secret', async () => {
    const { remover, order, printed, patches, removals, questions, requirements } = harnessed();

    const removed = await remover.remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD'] });

    expect(removed).toBe(true);
    expect(order).toEqual(['get', 'list', 'confirm', 'patch', 'remove DB_PASSWORD']);
    expect(questions).toEqual([
      'Are you sure you want to remove the variable DEBUG and the secret DB_PASSWORD from the "staging" environment?',
    ]);
    expect(requirements).toEqual([
      'Removing the variable DEBUG and the secret DB_PASSWORD from the "staging" environment needs confirmation.',
    ]);
    expect(patches).toEqual([{ ...SCOPE, unset: ['DEBUG'] }]);
    expect(removals).toEqual(['DB_PASSWORD']);
    expect(printed).toEqual([
      '✔ Variable DEBUG removed from the "staging" environment.',
      '✔ Secret DB_PASSWORD removed from the "staging" environment.',
    ]);
  });

  it('names every key of both kinds in the one question and sends all variables in one patch', async () => {
    const { remover, patches, removals, questions, printed } = harnessed();

    await remover.remove({ ...SCOPE, keys: ['STRIPE_KEY', 'API_KEY', 'DB_PASSWORD', 'DEBUG'] });

    expect(questions).toEqual([
      'Are you sure you want to remove the variables API_KEY, DEBUG and the secrets STRIPE_KEY, DB_PASSWORD ' +
        'from the "staging" environment?',
    ]);
    expect(patches).toEqual([{ ...SCOPE, unset: ['API_KEY', 'DEBUG'] }]);
    expect(removals).toEqual(['STRIPE_KEY', 'DB_PASSWORD']);
    expect(printed).toHaveLength(4);
  });

  it('keeps the variable wording when every key is a variable and never calls the secrets delete', async () => {
    const { remover, order, printed, patches, questions, removals, requirements } = harnessed();

    await remover.remove({ ...SCOPE, keys: ['API_KEY', 'DEBUG'] });

    expect(requirements).toEqual([
      'Removing the variables API_KEY, DEBUG from the "staging" environment needs confirmation.',
    ]);

    expect(order).toEqual(['get', 'confirm', 'patch']);
    expect(questions).toEqual([
      'Are you sure you want to remove the variables API_KEY, DEBUG from the "staging" environment?',
    ]);
    expect(patches).toEqual([{ ...SCOPE, unset: ['API_KEY', 'DEBUG'] }]);
    expect(removals).toEqual([]);
    expect(printed).toEqual([
      '✔ Variable API_KEY removed from the "staging" environment.',
      '✔ Variable DEBUG removed from the "staging" environment.',
    ]);
  });

  it('sends no variables patch when every key is a secret', async () => {
    const { remover, order, printed, patches, questions, removals } = harnessed();

    await remover.remove({ ...SCOPE, keys: ['DB_PASSWORD'] });

    expect(order).toEqual(['get', 'list', 'confirm', 'remove DB_PASSWORD']);
    expect(questions).toEqual([
      'Are you sure you want to remove the secret DB_PASSWORD from the "staging" environment?',
    ]);
    expect(patches).toEqual([]);
    expect(removals).toEqual(['DB_PASSWORD']);
    expect(printed).toEqual(['✔ Secret DB_PASSWORD removed from the "staging" environment.']);
  });

  it('asks about each key once when a key is repeated', async () => {
    const { remover, patches, removals, questions } = harnessed();

    await remover.remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD', 'DEBUG', 'DB_PASSWORD'] });

    expect(questions).toEqual([
      'Are you sure you want to remove the variable DEBUG and the secret DB_PASSWORD from the "staging" environment?',
    ]);
    expect(patches).toEqual([{ ...SCOPE, unset: ['DEBUG'] }]);
    expect(removals).toEqual(['DB_PASSWORD']);
  });

  it('falls back to the environment reference when the environment carries no name', async () => {
    const { remover, printed, questions } = harnessed({ held: { environmentVariables: [{ key: 'A', value: '1' }] } });

    await remover.remove({ ...SCOPE, keys: ['A'] });

    expect(questions).toEqual(['Are you sure you want to remove the variable A from the "env1" environment?']);
    expect(printed).toEqual(['✔ Variable A removed from the "env1" environment.']);
  });

  it('returns false and changes nothing when the user declines', async () => {
    const { remover, order, printed, patches, removals } = harnessed({ answer: false });

    const removed = await remover.remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD'] });

    expect(removed).toBe(false);
    expect(order).toEqual(['get', 'list', 'confirm']);
    expect(patches).toEqual([]);
    expect(removals).toEqual([]);
    expect(printed).toEqual(['Variable DEBUG and secret DB_PASSWORD not removed.']);
  });

  it.each([
    [['DEBUG'], 'Variable DEBUG not removed.'],
    [['DEBUG', 'API_KEY', 'DEBUG'], 'Variables DEBUG, API_KEY not removed.'],
    [['DB_PASSWORD'], 'Secret DB_PASSWORD not removed.'],
    [['DB_PASSWORD', 'STRIPE_KEY'], 'Secrets DB_PASSWORD, STRIPE_KEY not removed.'],
    [['DEBUG', 'API_KEY', 'STRIPE_KEY'], 'Variables DEBUG, API_KEY and secret STRIPE_KEY not removed.'],
    [['DB_PASSWORD', 'DEBUG', 'STRIPE_KEY'], 'Variable DEBUG and secrets DB_PASSWORD, STRIPE_KEY not removed.'],
  ])('words a declined %j by the kind of each key', async (keys, line) => {
    const { remover, printed } = harnessed({ answer: false });

    await expect(remover.remove({ ...SCOPE, keys })).resolves.toBe(false);
    expect(printed).toEqual([line]);
  });

  it('colours the declined line yellow only on a terminal', async () => {
    const { remover, printed } = harnessed({ answer: false, outputIsTTY: true });

    await remover.remove({ ...SCOPE, keys: ['DB_PASSWORD'] });

    expect(printed).toEqual(['\u001b[33mSecret DB_PASSWORD not removed.\u001b[39m']);
  });

  it('refuses a key that is neither a variable nor a secret before it asks anything and writes nothing', async () => {
    const { remover, order, patches, removals, printed } = harnessed();

    await expect(remover.remove({ ...SCOPE, keys: ['API_KEY', 'DB_PASSWORD', 'NOPE'] })).rejects.toThrow(UsageError);
    await expect(remover.remove({ ...SCOPE, keys: ['NOPE'] })).rejects.toThrow('NOPE is not set in this environment.');
    expect(order).not.toContain('confirm');
    expect(patches).toEqual([]);
    expect(removals).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('names every missing key together and uses the plural', async () => {
    const { remover } = harnessed();

    await expect(remover.remove({ ...SCOPE, keys: ['API_KEY', 'X', 'Y'] })).rejects.toThrow(
      'X, Y are not set in this environment.',
    );
  });

  it('does not refuse a key that is only a secret as not set', async () => {
    const { remover } = harnessed({ held: { name: 'staging', environmentVariables: [] } });

    await expect(remover.remove({ ...SCOPE, keys: ['STRIPE_KEY'] })).resolves.toBe(true);
  });

  it('deletes the other secrets and patches the variables when one secret is refused, then fails naming it', async () => {
    const { remover, order, printed, patches, removals } = harnessed({
      secretFailures: { DB_PASSWORD: forbidden() },
    });

    const error = (await remover
      .remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD', 'STRIPE_KEY'] })
      .catch((thrown: unknown) => thrown)) as SecretsNotRemovedError;

    expect(error).toBeInstanceOf(SecretsNotRemovedError);
    expect(error.exitCode).toBe(1);
    expect(error.message).toBe('1 of 2 secrets were not removed: DB_PASSWORD.');
    expect(order).toEqual(['get', 'list', 'confirm', 'patch', 'remove DB_PASSWORD', 'remove STRIPE_KEY']);
    expect(patches).toEqual([{ ...SCOPE, unset: ['DEBUG'] }]);
    expect(removals).toEqual(['DB_PASSWORD', 'STRIPE_KEY']);
    expect(printed).toEqual([
      '✔ Variable DEBUG removed from the "staging" environment.',
      'Secret DB_PASSWORD was not removed: Permission is needed to change the secrets.',
      '✔ Secret STRIPE_KEY removed from the "staging" environment.',
    ]);
  });

  it('stops at a secret whose delete fails without an API answer, reporting the variables already removed', async () => {
    const cause = new LaunchNetworkError('connection reset', undefined, false);
    const { remover, removals } = harnessed({ secretFailures: { DB_PASSWORD: cause } });

    const error = (await remover
      .remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD', 'STRIPE_KEY'] })
      .catch((thrown: unknown) => thrown)) as SecretsRemovalStoppedError;

    expect(error).toBeInstanceOf(SecretsRemovalStoppedError);
    expect(error.cause).toBe(cause);
    expect(error.message).toBe(
      'Stopped at secret DB_PASSWORD: connection reset\n' +
        'Removed: DEBUG.\nFailed: DB_PASSWORD.\nNot attempted: STRIPE_KEY.',
    );
    expect(removals).toEqual(['DB_PASSWORD']);
  });

  it('rethrows a refused variables patch unchanged, naming each variable on a red line without its reason, when no secret was asked for', async () => {
    const failure = new UsageError('DEBUG is not set in this environment.');
    const { remover, printed, removals } = harnessed({ patchFailure: failure, outputIsTTY: true });

    await expect(remover.remove({ ...SCOPE, keys: ['DEBUG'] })).rejects.toBe(failure);
    expect(printed).toEqual(['\u001b[31mVariable DEBUG was not removed.\u001b[39m']);
    expect(removals).toEqual([]);
  });

  it('names every variable on its own line when the variables patch is refused, then still deletes the secrets', async () => {
    const failure = new LaunchApiError(409, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE' }], {
      'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE': 'Run the command again.',
    });
    const { remover, printed, removals } = harnessed({ patchFailure: failure });

    await expect(remover.remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD', 'API_KEY'] })).rejects.toBe(failure);
    expect(removals).toEqual(['DB_PASSWORD']);
    expect(printed).toEqual([
      'Variable DEBUG was not removed.',
      'Variable API_KEY was not removed.',
      '✔ Secret DB_PASSWORD removed from the "staging" environment.',
    ]);
  });

  it('says the reason for a refused variables patch once, in the error, not on each variable line', async () => {
    const reason = 'Permission denied. Ask an organization admin for access.';
    const failure = new LaunchApiError(403, []);
    const { remover, printed } = harnessed({ patchFailure: failure });

    const error = await remover.remove({ ...SCOPE, keys: ['DEBUG', 'API_KEY'] }).catch((thrown: unknown) => thrown);

    expect(error).toBe(failure);
    expect((error as Error).message).toBe(reason);
    expect(printed).toEqual(['Variable DEBUG was not removed.', 'Variable API_KEY was not removed.']);
    expect(printed.join('\n')).not.toContain(reason);
  });

  it('says the reason for a refused variables patch once, inside the combined error, when a secret stays as well', async () => {
    const reason = 'Permission denied. Ask an organization admin for access.';
    const { remover, printed } = harnessed({
      patchFailure: new LaunchApiError(403, []),
      secretFailures: { DB_PASSWORD: forbidden() },
    });

    const error = (await remover
      .remove({ ...SCOPE, keys: ['DEBUG', 'API_KEY', 'DB_PASSWORD'] })
      .catch((thrown: unknown) => thrown)) as RemovalFailedError;

    expect(error).toBeInstanceOf(RemovalFailedError);
    expect(error.message.split(reason)).toHaveLength(2);
    expect(printed.filter((line) => line.includes(reason))).toEqual([]);
  });

  it('throws one exit 1 error naming the variables and the secrets left in place when both parts fail', async () => {
    const failure = new LaunchApiError(404, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND' }], {
      'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.KEY.NOT_FOUND': 'A key was not found.',
    });
    const { remover, removals, printed } = harnessed({
      patchFailure: failure,
      secretFailures: { DB_PASSWORD: forbidden() },
    });

    const error = (await remover
      .remove({ ...SCOPE, keys: ['DEBUG', 'API_KEY', 'DB_PASSWORD', 'STRIPE_KEY'] })
      .catch((thrown: unknown) => thrown)) as RemovalFailedError;

    expect(error).toBeInstanceOf(RemovalFailedError);
    expect(error).not.toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(1);
    expect(error.cause).toBe(failure);
    expect(error.message).toBe(
      'Some keys were not removed. Variables left in place: DEBUG, API_KEY (A key was not found.). ' +
        'Secrets left in place: DB_PASSWORD.',
    );
    expect(removals).toEqual(['DB_PASSWORD', 'STRIPE_KEY']);
    expect(printed).toContain('✔ Secret STRIPE_KEY removed from the "staging" environment.');
  });

  it('stops before any secret is deleted when the variables patch fails without an API answer, naming it', async () => {
    const cause = new LaunchNetworkError('connection reset', undefined, false);
    const { remover, order, printed, removals } = harnessed({ patchFailure: cause });

    const error = (await remover
      .remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD', 'STRIPE_KEY'] })
      .catch((thrown: unknown) => thrown)) as SecretsRemovalStoppedError;

    expect(error).toBeInstanceOf(SecretsRemovalStoppedError);
    expect(error.exitCode).toBe(1);
    expect(error.cause).toBe(cause);
    expect(error.message).toBe(
      'Stopped at the variables: connection reset\n' +
        'Removed: none.\nFailed: DEBUG.\nNot attempted: DB_PASSWORD, STRIPE_KEY.',
    );
    expect(order).toEqual(['get', 'list', 'confirm', 'patch']);
    expect(removals).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('rethrows a variables patch that fails without an API answer unchanged when no secret was asked for', async () => {
    const cause = new LaunchNetworkError('connection reset', undefined, false);
    const { remover, printed, removals } = harnessed({ patchFailure: cause });

    await expect(remover.remove({ ...SCOPE, keys: ['DEBUG'] })).rejects.toBe(cause);
    expect(printed).toEqual([]);
    expect(removals).toEqual([]);
  });

  it('lists the variables whose patch failed among the failed keys when a secret delete then stops the run', async () => {
    const { remover } = harnessed({
      patchFailure: new LaunchApiError(409, [], {}),
      secretFailures: { DB_PASSWORD: new LaunchNetworkError('connection reset', undefined, false) },
    });

    await expect(remover.remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD'] })).rejects.toThrow(
      'Removed: none.\nFailed: DEBUG, DB_PASSWORD.\nNot attempted: none.',
    );
  });

  it('colours the result lines only on a terminal', async () => {
    const plain = harnessed({ secretFailures: { DB_PASSWORD: forbidden() } });
    const coloured = harnessed({ outputIsTTY: true, secretFailures: { DB_PASSWORD: forbidden() } });

    await plain.remover.remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD'] }).catch(() => undefined);
    await coloured.remover.remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD'] }).catch(() => undefined);

    expect(plain.printed.join('\n')).not.toContain('\u001b[');
    expect(coloured.printed[0]).toContain('\u001b[32m');
    expect(coloured.printed[1]).toContain('\u001b[31m');
  });

  it('never puts a value in the question, the lines or an error', async () => {
    const { remover, printed, questions } = harnessed();

    await remover.remove({ ...SCOPE, keys: ['API_KEY', 'DB_PASSWORD'] });

    expect(`${printed.join('\n')}${questions.join('\n')}`).not.toContain('never-printed-value');
  });

  it('reads the secrets for an environment that carries no variable list at all', async () => {
    const { remover, order } = harnessed({ held: { name: 'staging' } });

    await expect(remover.remove({ ...SCOPE, keys: ['STRIPE_KEY'] })).resolves.toBe(true);
    expect(order).toEqual(['get', 'list', 'confirm', 'remove STRIPE_KEY']);
  });

  it('skips a held secret that has no key', async () => {
    const { remover } = harnessed({ secrets: [{ updatedAt: '2026-12-03T07:53:26.577Z' }, { key: 'STRIPE_KEY' }] });

    await expect(remover.remove({ ...SCOPE, keys: ['STRIPE_KEY'] })).resolves.toBe(true);
  });

  it('propagates a failed environment read, a failed secrets read and a failed confirm, writing nothing', async () => {
    const reading = harnessed({ readFailure: new Error('get failed') });
    const listing = harnessed({ secretsReadFailure: new Error('list failed') });
    const broken = harnessed();
    const confirming = new VariableRemover(broken.services, async () => Promise.reject(new Error('prompt failed')));

    await expect(reading.remover.remove({ ...SCOPE, keys: ['DEBUG'] })).rejects.toThrow('get failed');
    await expect(listing.remover.remove({ ...SCOPE, keys: ['STRIPE_KEY'] })).rejects.toThrow('list failed');
    await expect(confirming.remove({ ...SCOPE, keys: ['DEBUG'] })).rejects.toThrow('prompt failed');
    expect([reading, listing, broken].flatMap(({ patches, removals }) => [...patches, ...removals])).toEqual([]);
    expect(reading.order).not.toContain('list');
    expect(listing.order).not.toContain('confirm');
  });

  it('removes variables without reading the secrets and without failing on a secrets read that would be refused', async () => {
    const refused = new LaunchApiError(403, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.READ_FORBIDDEN' }], {
      'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.READ_FORBIDDEN': 'Permission is needed to view the secrets.',
    });
    const { remover, order, patches, printed } = harnessed({ secretsReadFailure: refused });

    await expect(remover.remove({ ...SCOPE, keys: ['DEBUG', 'API_KEY', 'DEBUG'] })).resolves.toBe(true);
    expect(order).toEqual(['get', 'confirm', 'patch']);
    expect(patches).toEqual([{ ...SCOPE, unset: ['DEBUG', 'API_KEY'] }]);
    expect(printed).toHaveLength(2);
  });

  it.each([403, 404])(
    'reports a key that is not a held variable as not set, before it asks, when the secrets read is answered with a %i',
    async (status) => {
      const refused = new LaunchApiError(status, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.READ_FORBIDDEN' }], {
        'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.READ_FORBIDDEN': 'Permission is needed to view the secrets.',
      });
      const { remover, order, patches, removals } = harnessed({ secretsReadFailure: refused });

      const failure = await remover
        .remove({ ...SCOPE, keys: ['DEBUG', 'TYPO', 'ALSO_TYPO'] })
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(UsageError);
      expect((failure as UsageError).exitCode).toBe(2);
      expect((failure as UsageError).message).toBe('TYPO, ALSO_TYPO are not set in this environment.');
      expect(order).toEqual(['get', 'list']);
      expect(patches).toEqual([]);
      expect(removals).toEqual([]);
    },
  );

  it.each([
    ['a 500', new LaunchApiError(500, [], {})],
    ['a 503', new LaunchApiError(503, [], {})],
    ['a 429', new LaunchApiError(429, [], {})],
    ['a session-expired 403', refusalError(403, { error_message: 'The access token is invalid or expired' }, {})],
    ['a failure without an API answer', new LaunchNetworkError('connection reset', undefined, false)],
  ])(
    'fails with the secrets read failure, naming no key as not set and writing nothing, for %s',
    async (_label, secretsReadFailure) => {
      const { remover, order, patches, removals, printed } = harnessed({ secretsReadFailure });

      const failure = await remover
        .remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD'] })
        .catch((error: unknown) => error);

      expect(failure).toBe(secretsReadFailure);
      expect(order).toEqual(['get', 'list']);
      expect(patches).toEqual([]);
      expect(removals).toEqual([]);
      expect(printed).toEqual([]);
    },
  );

  it('prints why the variables patch was refused when a secret delete then stops without an API answer', async () => {
    const refusedPatch = new LaunchApiError(409, [], {});
    const { remover, printed } = harnessed({
      patchFailure: refusedPatch,
      secretFailures: { DB_PASSWORD: new LaunchNetworkError('connection reset', undefined, false) },
    });

    await expect(remover.remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD'] })).rejects.toBeInstanceOf(
      SecretsRemovalStoppedError,
    );
    expect(printed).toContain(`Variables were not removed: ${refusedPatch.message}`);
  });

  it('prints no variables reason when the patch worked and a secret delete stops without an API answer', async () => {
    const { remover, printed } = harnessed({
      secretFailures: { DB_PASSWORD: new LaunchNetworkError('connection reset', undefined, false) },
    });

    await expect(remover.remove({ ...SCOPE, keys: ['DEBUG', 'DB_PASSWORD'] })).rejects.toBeInstanceOf(
      SecretsRemovalStoppedError,
    );
    expect(printed.filter((line) => line.includes('Variables were not removed'))).toEqual([]);
  });

  it('removes a key whose value the API did not return, since only the key is sent', async () => {
    const { remover, patches } = harnessed({ held: { name: 'staging', environmentVariables: [{ key: 'HIDDEN' }] } });

    await remover.remove({ ...SCOPE, keys: ['HIDDEN'] });

    expect(patches).toEqual([{ ...SCOPE, unset: ['HIDDEN'] }]);
  });
});
