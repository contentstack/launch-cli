import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { gluedValue } from '../../test/support/glued-value';
import { CancelledError, UsageError } from '../core/errors';
import type { UxLike } from '../core/prompt';
import type { SecretValueIo } from '../core/secret-input';
import { SecretInputTimeoutError } from '../core/secret-input';
import type { ServiceContext } from '../core/service-context';
import type { SecretKeysParams } from '../secrets/secrets.api';
import { SECRETS_ERROR_MESSAGES } from '../secrets/secrets.errors';
import type { PatchVariablesParams } from './variables.api';
import { LaunchApiError, LaunchNetworkError } from '../transport/errors';
import { SecretKeyConflictError } from './variable.errors';
import { DEFAULT_VARIABLE_IO } from './variable.io';
import { VariableSetter } from './variable.set';
import type { SavedToken } from './variable.stack';

const SECRET_TOKEN = `cs-${randomUUID()}`;

const SCOPE = { org: 'org1', project: 'proj1', environment: 'env1' };

function fakes(
  files: Record<string, string> = {},
  answers?: Record<string, unknown>,
) {
  const asked: { message: string; payload: Record<string, unknown> }[] = [];
  const printed: string[] = [];
  const order: string[] = [];
  const patches: PatchVariablesParams[] = [];
  const ux: UxLike = {
    print: (message: string) => {
      printed.push(message);
    },
    inquire: (async (payload: { message: string }) => {
      asked.push({ message: payload.message, payload: payload as unknown as Record<string, unknown> });
      return (answers ?? {})[payload.message];
    }) as UxLike['inquire'],
  };
  const services = {
    ux,
    isTTY: answers !== undefined,
    outputIsTTY: false,
    api: {
      variables: {
        patch: async (params: PatchVariablesParams) => {
          order.push('patch');
          patches.push(params);
        },
      },
    },
  } as unknown as ServiceContext;
  const io = {
    readFile: async (path: string) => {
      order.push(`read:${path}`);

      if (!(path in files)) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }

      return files[path];
    },
    exists: (path: string) => path in files,
    readStdin: async () => '',
  };

  return { printed, order, patches, asked, setter: new VariableSetter(services, io) };
}

describe('variable setter', () => {
  it('gathers every source first, then patches only the variables it gathered and prints the provenance', async () => {
    const { setter, order, printed, patches } = fakes({ 'a.env': 'FROM_FILE=1' });

    await setter.set({ ...SCOPE, vars: ['TYPED=2'], envFiles: ['a.env'], dataDir: '/work' });

    expect(order).toEqual(['read:a.env', 'patch']);
    expect(patches).toEqual([{ ...SCOPE, set: [{ key: 'FROM_FILE', value: '1' }, { key: 'TYPED', value: '2' }] }]);
    expect(printed).toEqual(['✔ 2 variables set: 1 from a.env, 1 from --var.']);
  });

  it('auto-detects a file under the data directory when no source is given and names it', async () => {
    const { setter, printed, patches } = fakes({ '/work/.env.local': 'A=1' });

    await setter.set({ ...SCOPE, vars: undefined, envFiles: undefined, dataDir: '/work' });

    expect(printed).toEqual(['Using variables from /work/.env.local.', '✔ 1 variable set: 1 from /work/.env.local.']);
    expect(patches).toEqual([{ ...SCOPE, set: [{ key: 'A', value: '1' }] }]);
  });

  it('prints no changes made and never reads the environment when the sources hold nothing', async () => {
    const { setter, printed, order } = fakes({ 'empty.env': '# nothing' });

    await setter.set({ ...SCOPE, vars: undefined, envFiles: ['empty.env'], dataDir: '/work' });

    expect(printed).toEqual(['No changes made.']);
    expect(order).toEqual(['read:empty.env']);
  });

  it('names an override in the summary', async () => {
    const { setter, printed } = fakes({ 'a.env': 'API_URL=file' });

    await setter.set({ ...SCOPE, vars: ['API_URL=typed'], envFiles: ['a.env'], dataDir: '/work' });

    expect(printed).toEqual(['✔ 1 variable set: 1 from a.env, API_URL overridden by --var.']);
  });

  it('writes nothing and prints no summary when a source fails', async () => {
    const { setter, printed, order } = fakes();

    await expect(setter.set({ ...SCOPE, vars: ['KEY='], envFiles: undefined, dataDir: '/work' })).rejects.toThrow(
      'KEY has an empty value.',
    );
    expect(order).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('prints no summary when the write fails', async () => {
    const printed: string[] = [];
    const failing = new VariableSetter(
      {
        ux: { print: (message: string) => printed.push(message), inquire: async () => undefined as never },
        isTTY: false,
        outputIsTTY: false,
        api: {
          variables: { patch: async () => Promise.reject(new Error('patch failed')) },
        },
      } as unknown as ServiceContext,
      { readFile: async () => '', exists: () => false, readStdin: async () => '' },
    );

    await expect(failing.set({ ...SCOPE, vars: ['A=1'], envFiles: undefined, dataDir: '/work' })).rejects.toThrow(
      'patch failed',
    );
    expect(printed).toEqual([]);
  });

  it('never prints a value', async () => {
    const { setter, printed } = fakes({ 'a.env': 'A=never-printed-value' });

    await setter.set({ ...SCOPE, vars: ['B=another_secret'], envFiles: ['a.env'], dataDir: '/work' });

    expect(printed.join('\n')).not.toContain('never-printed-value');
    expect(printed.join('\n')).not.toContain('another_secret');
  });
});

describe('variable setter with --from-stack', () => {
  function stackSetter(saved: SavedToken | undefined) {
    const printed: string[] = [];
    const templateAsked: string[] = [];
    const aliasAsked: string[] = [];
    const patches: PatchVariablesParams[] = [];
    const services = {
      ux: { print: (message: string) => printed.push(message), inquire: async () => undefined as never },
      isTTY: false,
      outputIsTTY: false,
      api: {
        variables: {
          stackTemplate: async (org: string) => {
            templateAsked.push(org);
            return [{ key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' }];
          },
          patch: async (params: PatchVariablesParams) => {
            patches.push(params);
          },
        },
      },
    } as unknown as ServiceContext;
    const io = { readFile: async () => '', exists: () => false, readStdin: async () => '' };
    const setter = new VariableSetter(services, io, (alias) => {
      aliasAsked.push(alias);
      return saved;
    });

    return { setter, printed, templateAsked, aliasAsked, patches };
  }

  it('imports through the saved token under the alias for the same organization, merges it in and names the stack', async () => {
    const { setter, printed, templateAsked, aliasAsked, patches } = stackSetter({
      token: SECRET_TOKEN,
      apiKey: 'blt9',
      environment: 'staging',
    });

    await setter.set({ ...SCOPE, vars: undefined, envFiles: undefined, dataDir: '/work', fromStack: true, alias: 'my-prod' });

    expect(aliasAsked).toEqual(['my-prod']);
    expect(templateAsked).toEqual(['org1']);
    expect(patches[0].set).toEqual([
      { key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' },
      { key: 'CONTENTSTACK_API_KEY', value: 'blt9' },
      { key: 'CONTENTSTACK_DELIVERY_TOKEN', value: SECRET_TOKEN },
      { key: 'CONTENTSTACK_ENVIRONMENT', value: 'staging' },
    ]);
    expect(printed).toEqual([
      'Using the saved delivery token "my-prod" (environment staging).',
      'No value was available for CONTENTSTACK_CDN, so it was not imported.',
      '\u2714 4 variables set: 4 from stack.',
    ]);
    expect(printed.join('\n')).not.toContain(SECRET_TOKEN);
  });

  it('writes nothing when the alias has no saved token', async () => {
    const { setter, printed, patches } = stackSetter(undefined);

    await expect(
      setter.set({ ...SCOPE, vars: undefined, envFiles: undefined, dataDir: '/work', fromStack: true, alias: 'gone' }),
    ).rejects.toThrow('No delivery token is saved as "gone".');
    expect(patches).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('refuses --from-stack without --alias when there is no terminal, writing nothing', async () => {
    const { setter, patches } = stackSetter(undefined);

    await expect(
      setter.set({ ...SCOPE, vars: undefined, envFiles: undefined, dataDir: '/work', fromStack: true }),
    ).rejects.toThrow('--alias is required with --from-stack.');
    expect(patches).toEqual([]);
  });

  it('reads a --secret key from --from-stack and keeps the other stack keys as variables', async () => {
    const token = gluedValue();
    const { setter, asked, patches } = secretSetter({
      terminal: {},
      stack: {
        saved: { token, apiKey: 'blt9', environment: 'staging' },
        template: [{ key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' }],
      },
    });

    await setter.set({
      ...SCOPE,
      ...NO_SOURCES,
      fromStack: true,
      alias: 'prod',
      secrets: ['CONTENTSTACK_DELIVERY_TOKEN'],
    });

    expect(asked).toEqual([]);
    expect(patches).toEqual([
      {
        ...SCOPE,
        set: [
          { key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' },
          { key: 'CONTENTSTACK_API_KEY', value: 'blt9' },
          { key: 'CONTENTSTACK_ENVIRONMENT', value: 'staging' },
        ],
        secrets: [{ key: 'CONTENTSTACK_DELIVERY_TOKEN', value: token }],
      },
    ]);
  });
});

const CONCURRENT_UPDATE_CODE = 'launch.ENVIRONMENT.ENVIRONMENT_VARIABLES.CONCURRENT_UPDATE';

interface SecretRun {
  files?: Record<string, string>;
  folders?: string[];
  terminal?: Record<string, unknown>;
  heldVariables?: (string | undefined | { key: string; value: string | null })[];
  heldSecrets?: (string | undefined)[];
  dotenvStdin?: string;
  keyStdin?: string;
  stdinTimeoutMs?: number;
  readsNeverEnd?: boolean;
  dotenvReadsNeverEnd?: boolean;
  fail?: { environment?: Error; secrets?: Error; patch?: Error; move?: Error; keyStdin?: Error };
  stack?: { saved: SavedToken; template: { key: string; value: string }[] };
}

function secretSetter(run: SecretRun = {}) {
  const asked: { message: string; payload: Record<string, unknown> }[] = [];
  const events: string[] = [];
  const patches: PatchVariablesParams[] = [];
  const moves: SecretKeysParams[] = [];
  const reads = { dotenvStdin: 0, keyStdin: 0, closed: 0 };
  const answers = run.terminal;
  const ux: UxLike = {
    print: (message: string) => {
      events.push(`print:${message}`);
    },
    inquire: (async (payload: { message: string }) => {
      asked.push({ message: payload.message, payload: payload as unknown as Record<string, unknown> });
      events.push(`ask:${payload.message}`);
      return (answers ?? {})[payload.message];
    }) as UxLike['inquire'],
  };
  const services = {
    ux,
    isTTY: answers !== undefined,
    outputIsTTY: false,
    api: {
      environments: {
        get: async () => {
          events.push('get environment');
          if (run.fail?.environment) {
            throw run.fail.environment;
          }
          if (run.heldVariables === undefined) {
            return {};
          }
          return {
            environmentVariables: run.heldVariables.map((held) => (typeof held === 'object' ? held : { key: held })),
          };
        },
      },
      secrets: {
        list: async () => {
          events.push('list secrets');
          if (run.fail?.secrets) {
            throw run.fail.secrets;
          }
          return (run.heldSecrets ?? []).map((key) => ({ key, updatedAt: '2026-12-03T07:53:26.577Z' }));
        },
        moveFromVariables: async (params: SecretKeysParams) => {
          events.push('move');
          moves.push(params);
          if (run.fail?.move) {
            throw run.fail.move;
          }
          return params.keys.map((key) => ({ key, updatedAt: '2026-12-03T07:53:26.577Z' }));
        },
      },
      variables: {
        stackTemplate: async () => run.stack?.template ?? [],
        patch: async (params: PatchVariablesParams) => {
          events.push('patch');
          patches.push(params);
          if (run.fail?.patch) {
            throw run.fail.patch;
          }
        },
      },
    },
  } as unknown as ServiceContext;
  const files = run.files ?? {};
  const io = {
    readFile: async (path: string) => {
      events.push(`read:${path}`);
      if (run.folders?.includes(path)) {
        throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' });
      }
      if (!(path in files)) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
      return files[path];
    },
    exists: (path: string) => path in files,
    isFolder: (path: string) => run.folders?.includes(path) === true,
    readStdin: async () => {
      reads.dotenvStdin += 1;
      events.push('read stdin');
      if (run.dotenvReadsNeverEnd) {
        return new Promise<string>(() => undefined);
      }
      return run.dotenvStdin ?? '';
    },
  };
  const secretIo: SecretValueIo = {
    readStdin: () => {
      reads.keyStdin += 1;
      events.push('read stdin');
      if (run.readsNeverEnd) {
        return new Promise<string>(() => undefined);
      }
      return run.fail?.keyStdin ? Promise.reject(run.fail.keyStdin) : Promise.resolve(run.keyStdin ?? '');
    },
    closeStdin: () => {
      reads.closed += 1;
    },
    stdinTimeoutMs: run.stdinTimeoutMs ?? 1000,
  };
  const setter = new VariableSetter(services, io, () => run.stack?.saved, secretIo);

  return { setter, asked, events, patches, moves, reads };
}

function messagesOf(asked: { message: string }[]): string[] {
  return asked.map(({ message }) => message);
}

function wire(events: string[]): string[] {
  return events.filter((event) => !event.startsWith('print:') && !event.startsWith('ask:') && event !== 'read stdin');
}

const NO_SOURCES = { vars: undefined, envFiles: undefined, dataDir: '/work' };

describe('variable setter with --secret', () => {
  it('takes a secret from --dotenv, asks one masked prompt unnumbered for the key the file lacks, and sends one patch', async () => {
    const stripe = gluedValue();
    const password = gluedValue();
    const { setter, asked, patches, reads, events } = secretSetter({
      files: { 'a.env': `API_URL=https://x\nSTRIPE_KEY=${stripe}` },
      terminal: { 'Value for DB_PASSWORD': password },
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['STRIPE_KEY', 'DB_PASSWORD'] });

    expect(messagesOf(asked)).toEqual(['Value for DB_PASSWORD']);
    expect(asked[0].payload).toMatchObject({ type: 'password', mask: '*' });
    expect(reads).toEqual({ dotenvStdin: 0, keyStdin: 0, closed: 0 });
    expect(patches).toEqual([
      {
        ...SCOPE,
        set: [{ key: 'API_URL', value: 'https://x' }],
        secrets: [
          { key: 'STRIPE_KEY', value: stripe },
          { key: 'DB_PASSWORD', value: password },
        ],
      },
    ]);
    expect(wire(events)).toEqual(['get environment', 'list secrets', 'read:a.env', 'patch']);
  });

  it('asks a numbered masked prompt per key when several are needed, never the source chooser, and reads no stdin', async () => {
    const stripe = gluedValue();
    const password = gluedValue();
    const { setter, asked, patches, reads } = secretSetter({
      terminal: { 'Value for STRIPE_KEY (1/2)': stripe, 'Value for DB_PASSWORD (2/2)': password },
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY', 'DB_PASSWORD'] });

    expect(messagesOf(asked)).toEqual(['Value for STRIPE_KEY (1/2)', 'Value for DB_PASSWORD (2/2)']);
    expect(asked.map(({ payload }) => payload.type)).toEqual(['password', 'password']);
    expect(reads.dotenvStdin + reads.keyStdin).toBe(0);
    expect(patches).toEqual([
      {
        ...SCOPE,
        secrets: [
          { key: 'STRIPE_KEY', value: stripe },
          { key: 'DB_PASSWORD', value: password },
        ],
      },
    ]);
  });

  it('does not open the chooser, auto-detect .env.local or print Using variables from for --secret alone', async () => {
    const value = gluedValue();
    const { setter, asked, events, patches } = secretSetter({
      files: { '/work/.env.local': 'API_URL=https://x' },
      terminal: { 'Value for STRIPE_KEY': value },
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] });

    expect(messagesOf(asked)).toEqual(['Value for STRIPE_KEY']);
    expect(events.some((event) => event.startsWith('read:'))).toBe(false);
    expect(events.some((event) => event.includes('Using variables from'))).toBe(false);
    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'STRIPE_KEY', value }] }]);
  });

  it('succeeds with only --secret and no variable instead of printing No changes made', async () => {
    const { setter, events } = secretSetter({ keyStdin: `${gluedValue()}\n` });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] });

    expect(events).not.toContain('print:No changes made.');
    expect(events).toContain('patch');
  });

  it('reads the dotenv text from standard input for --dotenv - and takes every secret from it with no prompt', async () => {
    const stripe = gluedValue();
    const password = gluedValue();
    const { setter, patches, reads, asked, events } = secretSetter({
      dotenvStdin: `STRIPE_KEY=${stripe}\nDB_PASSWORD=${password}\n`,
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['STRIPE_KEY', 'DB_PASSWORD'] });

    expect(reads).toEqual({ dotenvStdin: 1, keyStdin: 0, closed: 0 });
    expect(asked).toEqual([]);
    expect(events).not.toContain('read:-');
    expect(patches).toEqual([
      {
        ...SCOPE,
        secrets: [
          { key: 'STRIPE_KEY', value: stripe },
          { key: 'DB_PASSWORD', value: password },
        ],
      },
    ]);
  });

  it('labels the dotenv text on standard input as standard input when it skips an empty value', async () => {
    const { setter, events } = secretSetter({ dotenvStdin: `STRIPE_KEY=${gluedValue()}\nDB_PASSWORD=\n` });

    await setter
      .set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['STRIPE_KEY', 'DB_PASSWORD'] })
      .catch((error: unknown) => error);

    expect(events).toContain('print:Skipped 1 variable with an empty value in standard input: DB_PASSWORD.');
    expect(events).not.toContain('print:Skipped 1 variable with an empty value in -: DB_PASSWORD.');
  });

  it('words a malformed line of the dotenv text on standard input without a file name', async () => {
    const { setter, patches } = secretSetter({ dotenvStdin: `STRIPE_KEY=${gluedValue()}\nnot a dotenv line\n` });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'The dotenv text on standard input has an invalid format. Check that each line is KEY=value.',
    );
    expect(patches).toEqual([]);
  });

  it('still reads --dotenv - as a file named - when no --secret is given', async () => {
    const { setter, order } = fakes({ '-': 'A=1' });

    await setter.set({ ...SCOPE, vars: undefined, envFiles: ['-'], dataDir: '/work' });

    expect(order).toEqual(['read:-', 'patch']);
  });

  it('refuses a --dotenv - stream that lacks a --secret key without a terminal, naming the key and asking nothing', async () => {
    const stripe = gluedValue();
    const { setter, reads, asked, patches } = secretSetter({ dotenvStdin: `STRIPE_KEY=${stripe}\n` });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['STRIPE_KEY', 'DB_PASSWORD'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'No value for DB_PASSWORD was found in the dotenv text on standard input. Add DB_PASSWORD=<value> to it.',
    );
    expect((failure as Error).message).not.toContain(stripe);
    expect(reads).toEqual({ dotenvStdin: 1, keyStdin: 0, closed: 0 });
    expect(asked).toEqual([]);
    expect(patches).toEqual([]);
  });

  it('refuses a --dotenv - stream that holds keys not named in --secret, naming them and never a value, before any write', async () => {
    const stripe = gluedValue();
    const password = gluedValue();
    const { setter, reads, asked, events, patches } = secretSetter({
      dotenvStdin: `STRIPE_KEY=${stripe}\nDB_PASSWORD=${password}\nEMPTY=\n`,
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).exitCode).toBe(2);
    expect((failure as Error).message).toBe(
      'The dotenv text on standard input holds DB_PASSWORD, EMPTY, which are not named in --secret and would be ' +
        'saved as readable variables. Name them in --secret, remove them from the input, or use --dotenv <path> ' +
        'to set variables and secrets together.',
    );
    expect((failure as Error).message).not.toContain(stripe);
    expect((failure as Error).message).not.toContain(password);
    expect(reads).toEqual({ dotenvStdin: 1, keyStdin: 0, closed: 0 });
    expect(asked).toEqual([]);
    expect(wire(events)).toEqual(['get environment', 'list secrets']);
    expect(patches).toEqual([]);
  });

  it('uses the singular for one key a --dotenv - stream holds beyond --secret', async () => {
    const { setter } = secretSetter({ dotenvStdin: `STRIPE_KEY=${gluedValue()}\nAPI_URL=https://x\n` });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['STRIPE_KEY'] })).rejects.toThrow(
      'The dotenv text on standard input holds API_URL, which is not named in --secret and would be saved as a ' +
        'readable variable.',
    );
  });

  it('still sends the other keys of a --dotenv file as variables beside --secret', async () => {
    const stripe = gluedValue();
    const { setter, patches } = secretSetter({
      files: { 'ci.env': `STRIPE_KEY=${stripe}\nAPI_URL=https://x\nDB_HOST=db.example.test\n` },
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['ci.env'], secrets: ['STRIPE_KEY'] });

    expect(patches).toEqual([
      {
        ...SCOPE,
        set: [
          { key: 'API_URL', value: 'https://x' },
          { key: 'DB_HOST', value: 'db.example.test' },
        ],
        secrets: [{ key: 'STRIPE_KEY', value: stripe }],
      },
    ]);
  });

  it('names every key a --dotenv - stream lacks', async () => {
    const { setter } = secretSetter({ dotenvStdin: 'OTHER=1\n' });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['A', 'B'] })).rejects.toThrow(
      'No value for A, B was found in the dotenv text on standard input. Add A=<value>, B=<value> to it.',
    );
  });

  it('reads one piped value for a single key without a terminal and drops its one trailing newline', async () => {
    const value = gluedValue();
    const { setter, reads, asked, patches } = secretSetter({ keyStdin: `${value}\n` });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] });

    expect(reads).toEqual({ dotenvStdin: 0, keyStdin: 1, closed: 0 });
    expect(asked).toEqual([]);
    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'STRIPE_KEY', value }] }]);
  });

  it('refuses a second key that needs stdin without a terminal, naming --dotenv -, before reading stdin or sending anything', async () => {
    const { setter, reads, events } = secretSetter({ keyStdin: `${gluedValue()}\n` });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY', 'DB_PASSWORD'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toContain('--dotenv -');
    expect((failure as Error).message).toContain('STRIPE_KEY, DB_PASSWORD');
    expect(reads).toEqual({ dotenvStdin: 0, keyStdin: 0, closed: 0 });
    expect(events).toEqual(['get environment', 'list secrets']);
  });

  it('lets a --dotenv file supply one key so the other can read standard input', async () => {
    const stripe = gluedValue();
    const password = gluedValue();
    const { setter, patches, reads } = secretSetter({
      files: { 'a.env': `STRIPE_KEY=${stripe}` },
      keyStdin: `${password}\n`,
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['STRIPE_KEY', 'DB_PASSWORD'] });

    expect(reads.keyStdin).toBe(1);
    expect(patches[0].secrets).toEqual([
      { key: 'STRIPE_KEY', value: stripe },
      { key: 'DB_PASSWORD', value: password },
    ]);
  });

  it('refuses --dotenv - on a terminal, asking to pipe the dotenv text in, before reading or asking anything', async () => {
    const { setter, reads, asked, events, patches } = secretSetter({ terminal: {} });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).exitCode).toBe(2);
    expect((failure as Error).message).toBe(
      '--dotenv - reads the dotenv text from standard input, and this is a terminal. ' +
        'Pipe it in, for example: printf \'STRIPE_KEY=%s\\n\' "$STRIPE_KEY" | ' +
        'csdx launch:variables:set --secret STRIPE_KEY --dotenv -, or use --dotenv <path>.',
    );
    expect(reads).toEqual({ dotenvStdin: 0, keyStdin: 0, closed: 0 });
    expect(asked).toEqual([]);
    expect(events).toEqual([]);
    expect(patches).toEqual([]);
  });

  it('still reads a --dotenv file on a terminal beside --secret', async () => {
    const value = gluedValue();
    const { setter, reads, patches } = secretSetter({
      terminal: {},
      files: { 'a.env': `STRIPE_KEY=${value}` },
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['STRIPE_KEY'] });

    expect(reads.dotenvStdin).toBe(0);
    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'STRIPE_KEY', value }] }]);
  });

  it('words the timeout of a --dotenv - stream that never ends with the dotenv hint, closing stdin and sending nothing', async () => {
    jest.useFakeTimers();

    try {
      const { setter, reads, patches } = secretSetter({ dotenvReadsNeverEnd: true, stdinTimeoutMs: 1000 });
      const outcome = setter
        .set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['STRIPE_KEY'] })
        .catch((error: unknown) => error);

      await jest.advanceTimersByTimeAsync(1000);

      const failure = await outcome;

      expect(failure).toBeInstanceOf(SecretInputTimeoutError);
      expect((failure as Error).message).toContain('No dotenv text arrived on standard input within 1 second');
      expect((failure as Error).message).not.toContain('"$TOKEN"');
      expect(reads).toEqual({ dotenvStdin: 1, keyStdin: 0, closed: 1 });
      expect(patches).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('refuses a bare --var KEY without a terminal when --secret is given, reading nothing', async () => {
    const { setter, reads, events } = secretSetter({ keyStdin: `${gluedValue()}\n` });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, vars: ['API_TOKEN'], secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'API_TOKEN has no value. With --secret, standard input is for the secret: ' +
        'pass --var <KEY>=<value>, or use --dotenv <path>.',
    );
    expect(reads).toEqual({ dotenvStdin: 0, keyStdin: 0, closed: 0 });
    expect(events).toEqual([]);
  });

  it('names every bare --var key when several lack a value', async () => {
    const { setter } = secretSetter();

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, vars: ['A', 'B'], secrets: ['S'] })).rejects.toThrow(
      'A, B have no value.',
    );
  });

  it('still asks for a bare --var KEY on a terminal beside a --secret key', async () => {
    const token = gluedValue();
    const stripe = gluedValue();
    const { setter, asked, patches } = secretSetter({
      terminal: { 'Value for API_TOKEN': token, 'Value for STRIPE_KEY': stripe },
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, vars: ['API_TOKEN'], secrets: ['STRIPE_KEY'] });

    expect(messagesOf(asked)).toEqual(['Value for API_TOKEN', 'Value for STRIPE_KEY']);
    expect(patches).toEqual([
      {
        ...SCOPE,
        set: [{ key: 'API_TOKEN', value: token }],
        secrets: [{ key: 'STRIPE_KEY', value: stripe }],
      },
    ]);
  });

  it.each([
    ['on a terminal', { terminal: {} }],
    ['without a terminal', {}],
  ])('refuses a key in both --var KEY=value and --secret %s, naming the key and never the value', async (_label, run) => {
    const value = gluedValue();
    const { setter, asked, events } = secretSetter(run);

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, vars: [`STRIPE_KEY=${value}`], secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'STRIPE_KEY is in both --var and --secret. A secret value never goes on the command line: ' +
        'remove it from --var.',
    );
    expect((failure as Error).message).not.toContain(value);
    expect(asked).toEqual([]);
    expect(events).toEqual([]);
  });

  it('names every key that is in both --var and --secret', async () => {
    const { setter } = secretSetter();

    await expect(
      setter.set({ ...SCOPE, ...NO_SOURCES, vars: ['A=1', 'B=2'], secrets: ['A', 'B'] }),
    ).rejects.toThrow('A, B are in both --var and --secret.');
  });

  it('refuses the same --secret key twice before any prompt or read, naming it once', async () => {
    const { setter, asked, events } = secretSetter({ terminal: {} });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY', 'STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe('STRIPE_KEY was passed to --secret more than once. Pass each key once.');
    expect(asked).toEqual([]);
    expect(events).toEqual([]);
  });

  it('names every repeated --secret key once', async () => {
    const { setter } = secretSetter({ terminal: {} });

    await expect(
      setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['A', 'B', 'A', 'B', 'A'] }),
    ).rejects.toThrow('A, B were passed to --secret more than once.');
  });

  it('asks one three-choice question for a move on a terminal, and a plain masked prompt for a new key', async () => {
    const value = gluedValue();
    const { setter, asked, patches, moves } = secretSetter({
      terminal: {
        "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.": 'keep',
        'Value for NEW_KEY': value,
      },
      heldVariables: ['LEGACY_TOKEN'],
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN'] });

    expect(messagesOf(asked)).toEqual([
      "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.",
      'Value for NEW_KEY',
    ]);
    expect(asked[0].payload).toMatchObject({
      type: 'list',
      choices: [
        { name: 'Move and keep the current value', value: 'keep' },
        { name: 'Move and enter a new value', value: 'new' },
        { name: 'Cancel', value: 'cancel' },
      ],
    });
    expect(asked[1].payload).toMatchObject({ type: 'password', mask: '*' });
    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'NEW_KEY', value }] }]);
    expect(moves).toEqual([{ ...SCOPE, keys: ['LEGACY_TOKEN'] }]);
  });

  it('moves a variable with a new value typed at a masked prompt, in the one patch, and calls no move', async () => {
    const value = gluedValue();
    const { setter, asked, patches, moves, events } = secretSetter({
      terminal: {
        "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.": 'new',
        'Value for LEGACY_TOKEN': value,
      },
      heldVariables: ['LEGACY_TOKEN'],
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['LEGACY_TOKEN'] });

    expect(asked[1].payload).toMatchObject({ type: 'password', mask: '*' });
    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'LEGACY_TOKEN', value }] }]);
    expect(moves).toEqual([]);
    expect(wire(events)).toEqual(['get environment', 'list secrets', 'patch']);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([
      'print:✔ 1 variable moved to secrets: LEGACY_TOKEN',
    ]);
    expect(events.join('\n')).not.toContain(value);
  });

  it('leaves a variable as it is when the move is cancelled and goes on with the other keys', async () => {
    const value = gluedValue();
    const { setter, patches, moves, events } = secretSetter({
      terminal: {
        'Value for STRIPE_KEY': value,
        "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.": 'cancel',
      },
      heldVariables: ['LEGACY_TOKEN'],
    });

    await expect(
      setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY', 'LEGACY_TOKEN'] }),
    ).resolves.toBeUndefined();

    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'STRIPE_KEY', value }] }]);
    expect(moves).toEqual([]);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual(['print:✔ 1 secret added: STRIPE_KEY']);
  });

  it('prints No changes made and succeeds when the only move is cancelled', async () => {
    const { setter, patches, moves, events } = secretSetter({
      terminal: {
        "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.": 'cancel',
      },
      heldVariables: ['LEGACY_TOKEN'],
    });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['LEGACY_TOKEN'] })).resolves.toBeUndefined();

    expect(patches).toEqual([]);
    expect(moves).toEqual([]);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual(['print:No changes made.']);
  });

  it('asks a plain yes or no when a source gives the value, and moves with that value on yes', async () => {
    const value = gluedValue();
    const { setter, asked, patches, moves } = secretSetter({
      files: { 'a.env': `API_URL=https://x\nLEGACY_TOKEN=${value}` },
      terminal: {
        "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.": true,
      },
      heldVariables: ['LEGACY_TOKEN'],
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['LEGACY_TOKEN'] });

    expect(messagesOf(asked)).toEqual([
      "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.",
    ]);
    expect(asked[0].payload).toMatchObject({ type: 'confirm', default: false });
    expect(asked[0].payload).not.toHaveProperty('choices');
    expect(patches).toEqual([
      {
        ...SCOPE,
        set: [{ key: 'API_URL', value: 'https://x' }],
        secrets: [{ key: 'LEGACY_TOKEN', value }],
      },
    ]);
    expect(moves).toEqual([]);
  });

  it.each([[false], [undefined], [null]])(
    'leaves the variable as stored and drops its source value when the plain question is answered %p',
    async (answer) => {
      const value = gluedValue();
      const { setter, patches, moves, events } = secretSetter({
        files: { 'a.env': `API_URL=https://x\nLEGACY_TOKEN=${value}` },
        terminal: {
          "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.": answer,
        },
        heldVariables: ['LEGACY_TOKEN'],
      });

      await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['LEGACY_TOKEN'] });

      expect(patches).toEqual([{ ...SCOPE, set: [{ key: 'API_URL', value: 'https://x' }] }]);
      expect(moves).toEqual([]);
      expect(events.filter((event) => event.startsWith('print:'))).toEqual(['print:✔ 1 variable set: API_URL']);
      expect(events.join('\n')).not.toContain(value);
    },
  );

  it('asks only the numbered value prompts for a new and a held secret with --yes, and never moves', async () => {
    const stripe = gluedValue();
    const password = gluedValue();
    const { setter, asked, patches, moves } = secretSetter({
      terminal: { 'Value for STRIPE_KEY (1/2)': stripe, 'Value for DB_PASSWORD (2/2)': password },
      heldSecrets: ['DB_PASSWORD'],
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY', 'DB_PASSWORD'], yes: true });

    expect(messagesOf(asked)).toEqual(['Value for STRIPE_KEY (1/2)', 'Value for DB_PASSWORD (2/2)']);
    expect(patches).toEqual([
      {
        ...SCOPE,
        secrets: [
          { key: 'STRIPE_KEY', value: stripe },
          { key: 'DB_PASSWORD', value: password },
        ],
      },
    ]);
    expect(moves).toEqual([]);
  });

  it('counts a move once in the 128-entry limit, because it changes kind', async () => {
    const held = [...Array.from({ length: 126 }, (_, index) => `V${index}`), 'LEGACY_TOKEN'];
    const allowed = secretSetter({ heldVariables: held, heldSecrets: ['S0'] });
    const refused = secretSetter({ keyStdin: `${gluedValue()}\n`, heldVariables: held, heldSecrets: ['S0'] });

    await allowed.setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['LEGACY_TOKEN'], yes: true });
    const failure = await refused.setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['LEGACY_TOKEN', 'NEW_KEY'], yes: true })
      .catch((error: unknown) => error);

    expect(allowed.moves).toEqual([{ ...SCOPE, keys: ['LEGACY_TOKEN'] }]);
    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'This change would leave 129 variables and secrets in the environment, and the limit is 128. ' +
        'Nothing was changed.',
    );
    expect(refused.patches).toEqual([]);
    expect(refused.moves).toEqual([]);
  });

  it('sends no move and prints no result line when the patch is refused', async () => {
    const refusal = new LaunchApiError(400, [{ code: 'launch.ENVIRONMENT.ENVIRONMENT_SECRETS.VALUE.INVALID' }]);
    const { setter, moves, events } = secretSetter({
      keyStdin: `${gluedValue()}\n`,
      heldVariables: ['LEGACY_TOKEN'],
      fail: { patch: refusal },
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN'], yes: true })
      .catch((error: unknown) => error);

    expect(failure).toBe(refusal);
    expect(moves).toEqual([]);
    expect(wire(events).slice(-1)).toEqual(['patch']);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([]);
  });

  it('prints what the patch saved, then a line per key not moved, and rethrows when the move is refused', async () => {
    const value = gluedValue();
    const refusal = new LaunchApiError(403, [{ code: 'launch.FORBIDDEN_RESOURCE' }]);
    const { setter, patches, moves, events } = secretSetter({
      files: { 'a.env': `API_URL=https://x\nVALUED_TOKEN=${value}` },
      keyStdin: `${gluedValue()}\n`,
      heldVariables: ['LEGACY_TOKEN', 'VALUED_TOKEN', 'OTHER_TOKEN'],
      fail: { move: refusal },
    });

    const failure = await setter
      .set({
        ...SCOPE,
        ...NO_SOURCES,
        envFiles: ['a.env'],
        secrets: ['NEW_KEY', 'LEGACY_TOKEN', 'VALUED_TOKEN', 'OTHER_TOKEN'],
        yes: true,
      })
      .catch((error: unknown) => error);

    expect(failure).toBe(refusal);
    expect(patches).toHaveLength(1);
    expect(moves).toEqual([{ ...SCOPE, keys: ['LEGACY_TOKEN', 'OTHER_TOKEN'] }]);
    expect(wire(events).slice(-2)).toEqual(['patch', 'move']);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([
      'print:✔ 1 variable set: API_URL',
      'print:✔ 1 secret added: NEW_KEY',
      'print:✔ 1 variable moved to secrets: VALUED_TOKEN',
      'print:LEGACY_TOKEN was not moved to secrets.',
      'print:OTHER_TOKEN was not moved to secrets.',
    ]);
    expect(events.join('\n')).not.toContain(value);
  });

  it('keeps the stored value of a move that a --dotenv - stream lacks, or holds with an empty value, without an error', async () => {
    const stripe = gluedValue();
    const password = gluedValue();
    const { setter, reads, patches, moves } = secretSetter({
      dotenvStdin: `STRIPE_KEY=${stripe}\nDB_PASSWORD=${password}\nLEGACY_TOKEN=\n`,
      heldVariables: ['LEGACY_TOKEN', 'MISSING_TOKEN'],
    });

    await setter.set({
      ...SCOPE,
      ...NO_SOURCES,
      vars: ['API_URL=https://x'],
      envFiles: ['-'],
      secrets: ['STRIPE_KEY', 'DB_PASSWORD', 'LEGACY_TOKEN', 'MISSING_TOKEN'],
      yes: true,
    });

    expect(reads).toEqual({ dotenvStdin: 1, keyStdin: 0, closed: 0 });
    expect(patches).toEqual([
      {
        ...SCOPE,
        set: [{ key: 'API_URL', value: 'https://x' }],
        secrets: [
          { key: 'STRIPE_KEY', value: stripe },
          { key: 'DB_PASSWORD', value: password },
        ],
      },
    ]);
    expect(moves).toEqual([{ ...SCOPE, keys: ['LEGACY_TOKEN', 'MISSING_TOKEN'] }]);
  });

  it('still refuses a --dotenv - key that --secret does not name beside a move', async () => {
    const { setter, patches, moves } = secretSetter({
      dotenvStdin: `API_URL=https://x\n`,
      heldVariables: ['LEGACY_TOKEN'],
    });

    await expect(
      setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['LEGACY_TOKEN'], yes: true }),
    ).rejects.toThrow('The dotenv text on standard input holds API_URL, which is not named in --secret');
    expect(patches).toEqual([]);
    expect(moves).toEqual([]);
  });

  it.each([[undefined], [null], ['']])('cancels the run when the move question answers %p, writing nothing', async (answer) => {
    const { setter, patches, moves } = secretSetter({
      terminal: {
        "LEGACY_TOKEN is a variable. Move it to secrets? Its value can't be read back afterwards.": answer,
      },
      heldVariables: ['LEGACY_TOKEN'],
    });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['LEGACY_TOKEN'] })).rejects.toBeInstanceOf(
      CancelledError,
    );
    expect(patches).toEqual([]);
    expect(moves).toEqual([]);
  });

  it('says the move was not confirmed, never that it did not happen, when the move call gets no API answer', async () => {
    const outage = new LaunchNetworkError('Could not reach Launch.', undefined, false);
    const { setter, events } = secretSetter({
      keyStdin: `${gluedValue()}\n`,
      heldVariables: ['LEGACY_TOKEN', 'OTHER_TOKEN'],
      fail: { move: outage },
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN', 'OTHER_TOKEN'], yes: true })
      .catch((error: unknown) => error);

    expect(failure).toBe(outage);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([
      'print:✔ 1 secret added: NEW_KEY',
      'print:LEGACY_TOKEN: the move was not confirmed. Check with launch:variables:list.',
      'print:OTHER_TOKEN: the move was not confirmed. Check with launch:variables:list.',
    ]);
  });

  it.each([
    [200, 'the answer was malformed', 'LEGACY_TOKEN: the move was not confirmed. Check with launch:variables:list.'],
    [399, 'just below the 4xx range', 'LEGACY_TOKEN: the move was not confirmed. Check with launch:variables:list.'],
    [408, 'the request timed out', 'LEGACY_TOKEN: the move was not confirmed. Check with launch:variables:list.'],
    [500, 'the server failed', 'LEGACY_TOKEN: the move was not confirmed. Check with launch:variables:list.'],
    [504, 'the gateway timed out', 'LEGACY_TOKEN: the move was not confirmed. Check with launch:variables:list.'],
    [400, 'the request was refused', 'LEGACY_TOKEN was not moved to secrets.'],
    [403, 'the permission was refused', 'LEGACY_TOKEN was not moved to secrets.'],
    [404, 'the key was gone', 'LEGACY_TOKEN was not moved to secrets.'],
    [409, 'the environment changed', 'LEGACY_TOKEN was not moved to secrets.'],
    [499, 'the last status of the 4xx range', 'LEGACY_TOKEN was not moved to secrets.'],
  ])('words a move answered with status %i (%s) as: %s', async (status, _reason, line) => {
    const answer = new LaunchApiError(status, [{ code: 'launch.TEST' }]);
    const { setter, events } = secretSetter({ heldVariables: ['LEGACY_TOKEN'], fail: { move: answer } });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['LEGACY_TOKEN'], yes: true })
      .catch((error: unknown) => error);

    expect(failure).toBe(answer);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([`print:${line}`]);
  });

  it('says what was saved and that the move did not happen when the move call is a 409 concurrent update after a saved patch', async () => {
    const answer = new LaunchApiError(409, [{ code: CONCURRENT_UPDATE_CODE }], SECRETS_ERROR_MESSAGES);
    const { setter, patches, events } = secretSetter({
      keyStdin: `${gluedValue()}\n`,
      heldVariables: ['LEGACY_TOKEN'],
      fail: { move: answer },
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN'], yes: true })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(LaunchApiError);
    expect((failure as LaunchApiError).status).toBe(409);
    expect((failure as LaunchApiError).code).toBe(CONCURRENT_UPDATE_CODE);
    expect((failure as Error).message).toBe(
      "Another change to this environment's variables and secrets landed at the same moment. " +
        'What this run saved stays saved, but the move to secrets did not happen. ' +
        'Run the command again for the keys that were not moved.',
    );
    expect((failure as Error).message).not.toContain('nothing was changed');
    expect(patches).toHaveLength(1);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([
      'print:✔ 1 secret added: NEW_KEY',
      'print:LEGACY_TOKEN was not moved to secrets.',
    ]);
  });

  it('keeps the nothing-was-changed wording of a 409 concurrent update on a move that followed no patch', async () => {
    const answer = new LaunchApiError(409, [{ code: CONCURRENT_UPDATE_CODE }], SECRETS_ERROR_MESSAGES);
    const { setter, patches } = secretSetter({ heldVariables: ['LEGACY_TOKEN'], fail: { move: answer } });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['LEGACY_TOKEN'], yes: true })
      .catch((error: unknown) => error);

    expect(failure).toBe(answer);
    expect((failure as Error).message).toContain('nothing was changed');
    expect(patches).toEqual([]);
  });

  it('moves a held variable with --yes on a terminal without a question or a value prompt, and sends no patch', async () => {
    const { setter, asked, patches, moves, events } = secretSetter({ terminal: {}, heldVariables: ['LEGACY_TOKEN'] });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['LEGACY_TOKEN'], yes: true });

    expect(asked).toEqual([]);
    expect(patches).toEqual([]);
    expect(moves).toEqual([{ ...SCOPE, keys: ['LEGACY_TOKEN'] }]);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([
      'print:✔ 1 variable moved to secrets: LEGACY_TOKEN',
    ]);
  });

  it('takes the piped value for a new secret, keeps the stored value of a move and moves it after the patch', async () => {
    const value = gluedValue();
    const { setter, reads, patches, moves, events } = secretSetter({
      keyStdin: `${value}\n`,
      heldVariables: ['LEGACY_TOKEN'],
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN'], yes: true });

    expect(reads.keyStdin).toBe(1);
    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'NEW_KEY', value }] }]);
    expect(moves).toEqual([{ ...SCOPE, keys: ['LEGACY_TOKEN'] }]);
    expect(wire(events)).toEqual(['get environment', 'list secrets', 'patch', 'move']);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([
      'print:✔ 1 secret added: NEW_KEY',
      'print:✔ 1 variable moved to secrets: LEGACY_TOKEN',
    ]);
  });

  it('does not count a move as a key that needs a value from standard input', async () => {
    const { setter, reads, patches, moves } = secretSetter({ heldVariables: ['LEGACY_TOKEN'] });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['A_KEY', 'B_KEY', 'LEGACY_TOKEN'], yes: true })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'A_KEY, B_KEY each need a value, and only one value can be piped in. ' +
        'Pipe KEY=value lines into --dotenv - instead, or use --dotenv <path>.',
    );
    expect(reads.keyStdin).toBe(0);
    expect(patches).toEqual([]);
    expect(moves).toEqual([]);
  });

  it('moves a held variable with the value of a --dotenv file in the one patch and calls no move, reporting it as moved', async () => {
    const value = gluedValue();
    const { setter, asked, reads, patches, moves, events } = secretSetter({
      files: { 'a.env': `API_URL=https://x\nLEGACY_TOKEN=${value}` },
      heldVariables: ['LEGACY_TOKEN'],
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['LEGACY_TOKEN'], yes: true });

    expect(asked).toEqual([]);
    expect(reads.keyStdin).toBe(0);
    expect(patches).toEqual([
      {
        ...SCOPE,
        set: [{ key: 'API_URL', value: 'https://x' }],
        secrets: [{ key: 'LEGACY_TOKEN', value }],
      },
    ]);
    expect(moves).toEqual([]);
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([
      'print:✔ 1 variable set: API_URL',
      'print:✔ 1 variable moved to secrets: LEGACY_TOKEN',
    ]);
    expect(events.join('\n')).not.toContain(value);
  });

  it('moves a held variable with the delivery token of --from-stack in the one patch', async () => {
    const token = gluedValue();
    const { setter, patches, moves, events } = secretSetter({
      heldVariables: ['CONTENTSTACK_DELIVERY_TOKEN'],
      stack: {
        saved: { token, apiKey: 'blt9', environment: 'staging' },
        template: [{ key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' }],
      },
    });

    await setter.set({
      ...SCOPE,
      ...NO_SOURCES,
      fromStack: true,
      alias: 'prod',
      secrets: ['CONTENTSTACK_DELIVERY_TOKEN'],
      yes: true,
    });

    expect(patches).toEqual([
      {
        ...SCOPE,
        set: [
          { key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' },
          { key: 'CONTENTSTACK_API_KEY', value: 'blt9' },
          { key: 'CONTENTSTACK_ENVIRONMENT', value: 'staging' },
        ],
        secrets: [{ key: 'CONTENTSTACK_DELIVERY_TOKEN', value: token }],
      },
    ]);
    expect(moves).toEqual([]);
    expect(events).toContain('print:✔ 1 variable moved to secrets: CONTENTSTACK_DELIVERY_TOKEN');
  });

  it.each([['\n'], ['\r']])(
    'refuses to move a variable whose stored value has a line break (%j), saving nothing and reading no stdin',
    async (lineBreak) => {
      const first = gluedValue();
      const second = gluedValue();
      const { setter, reads, patches, moves, events } = secretSetter({
        keyStdin: `${gluedValue()}\n`,
        heldVariables: [{ key: 'LEGACY_TOKEN', value: `${first}${lineBreak}${second}` }],
      });

      const failure = await setter
        .set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN'], yes: true })
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(UsageError);
      expect((failure as UsageError).exitCode).toBe(2);
      expect((failure as Error).message).toBe(
        "LEGACY_TOKEN can't become a secret because its value spans several lines.",
      );
      expect((failure as Error).message).not.toContain(first);
      expect((failure as Error).message).not.toContain(second);
      expect(reads.keyStdin).toBe(0);
      expect(patches).toEqual([]);
      expect(moves).toEqual([]);
      expect(wire(events)).toEqual(['get environment', 'list secrets']);
    },
  );

  it('refuses to move a variable whose stored value is empty, saving nothing and reading no stdin', async () => {
    const { setter, reads, patches, moves, events } = secretSetter({
      keyStdin: `${gluedValue()}\n`,
      heldVariables: [{ key: 'LEGACY_TOKEN', value: '' }],
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN'], yes: true })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).exitCode).toBe(2);
    expect((failure as Error).message).toBe("LEGACY_TOKEN can't become a secret because its stored value is empty.");
    expect(reads.keyStdin).toBe(0);
    expect(patches).toEqual([]);
    expect(moves).toEqual([]);
    expect(wire(events)).toEqual(['get environment', 'list secrets']);
  });

  it.each([
    ['spaces', '   '],
    ['a tab', '\t'],
    ['null', null],
  ])('refuses to move a variable whose stored value is %s, saving nothing and reading no stdin', async (_label, stored) => {
    const { setter, reads, patches, moves, events } = secretSetter({
      keyStdin: `${gluedValue()}\n`,
      heldVariables: [{ key: 'LEGACY_TOKEN', value: stored }],
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN'], yes: true })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).exitCode).toBe(2);
    expect((failure as Error).message).toBe("LEGACY_TOKEN can't become a secret because its stored value is empty.");
    expect(reads.keyStdin).toBe(0);
    expect(patches).toEqual([]);
    expect(moves).toEqual([]);
    expect(wire(events)).toEqual(['get environment', 'list secrets']);
  });

  it('refuses a terminal move whose stored value is empty before asking anything', async () => {
    const { setter, asked, patches, moves, events } = secretSetter({
      terminal: { 'Value for NEW_KEY': gluedValue() },
      heldVariables: [{ key: 'LEGACY_TOKEN', value: '' }],
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).exitCode).toBe(2);
    expect((failure as Error).message).toBe("LEGACY_TOKEN can't become a secret because its stored value is empty.");
    expect(asked).toEqual([]);
    expect(patches).toEqual([]);
    expect(moves).toEqual([]);
    expect(wire(events)).toEqual(['get environment', 'list secrets']);
  });

  it('moves a variable whose stored value is empty when a source gives a new value', async () => {
    const value = gluedValue();
    const { setter, patches, moves } = secretSetter({
      files: { 'a.env': `LEGACY_TOKEN=${value}` },
      heldVariables: [{ key: 'LEGACY_TOKEN', value: '' }],
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['LEGACY_TOKEN'], yes: true });

    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'LEGACY_TOKEN', value }] }]);
    expect(moves).toEqual([]);
  });

  it('refuses a terminal move whose stored value has a line break before asking anything', async () => {
    const first = gluedValue();
    const second = gluedValue();
    const { setter, asked, patches, moves, events } = secretSetter({
      terminal: { 'Value for NEW_KEY': gluedValue() },
      heldVariables: [{ key: 'LEGACY_TOKEN', value: `${first}\n${second}` }],
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEW_KEY', 'LEGACY_TOKEN'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).exitCode).toBe(2);
    expect((failure as Error).message).toBe(
      "LEGACY_TOKEN can't become a secret because its value spans several lines.",
    );
    expect((failure as Error).message).not.toContain(first);
    expect((failure as Error).message).not.toContain(second);
    expect(asked).toEqual([]);
    expect(patches).toEqual([]);
    expect(moves).toEqual([]);
    expect(wire(events)).toEqual(['get environment', 'list secrets']);
  });

  it('moves a variable whose stored value has a line break when a source gives a single-line value', async () => {
    const value = gluedValue();
    const { setter, patches, moves } = secretSetter({
      files: { 'a.env': `LEGACY_TOKEN=${value}` },
      heldVariables: [{ key: 'LEGACY_TOKEN', value: `${gluedValue()}\n${gluedValue()}` }],
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['LEGACY_TOKEN'], yes: true });

    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'LEGACY_TOKEN', value }] }]);
    expect(moves).toEqual([]);
  });

  it('moves a variable the service lists without a value field, leaving the stored value to the server', async () => {
    const { setter, patches, moves } = secretSetter({ heldVariables: ['LEGACY_TOKEN'] });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['LEGACY_TOKEN'], yes: true });

    expect(patches).toEqual([]);
    expect(moves).toEqual([{ ...SCOPE, keys: ['LEGACY_TOKEN'] }]);
  });

  it.each([
    ['no source', {}],
    ['a --dotenv file that gives it a value', { files: { 'a.env': `VITE_KEY=${gluedValue()}` }, envFiles: ['a.env'] }],
  ])('refuses a move without a terminal and without --yes (%s), naming the key and --yes before any read or write', async (_label, extra) => {
    const { envFiles, ...run } = extra as { files?: Record<string, string>; envFiles?: string[] };
    const { setter, reads, patches, moves, events } = secretSetter({
      ...run,
      keyStdin: `${gluedValue()}\n`,
      heldVariables: ['VITE_KEY'],
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, envFiles, secrets: ['VITE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).exitCode).toBe(2);
    expect((failure as Error).message).toBe(
      'VITE_KEY is a variable. Moving it to secrets needs confirmation. ' +
        'Pass --yes to confirm without an interactive terminal.',
    );
    expect(reads).toEqual({ dotenvStdin: 0, keyStdin: 0, closed: 0 });
    expect(patches).toEqual([]);
    expect(moves).toEqual([]);
    expect(events).toEqual(['get environment', 'list secrets']);
  });

  it('names every held variable among the --secret keys when a move without a terminal lacks --yes', async () => {
    const { setter } = secretSetter({ heldVariables: ['A', 'B'] });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['A', 'C', 'B'] })).rejects.toThrow(
      'A, B are variables. Moving them to secrets needs confirmation. ' +
        'Pass --yes to confirm without an interactive terminal.',
    );
  });

  it.each([
    ['--var', { vars: ['STRIPE_KEY=https://x'] }, {}],
    ['--dotenv', { envFiles: ['a.env'] }, { files: { 'a.env': 'STRIPE_KEY=https://x' } }],
  ])(
    'refuses a %s variable that is a held secret before any prompt, with the Replace hint and exit 1',
    async (_label, source, run) => {
      const { setter, asked, events, patches } = secretSetter({
        ...run,
        terminal: {},
        heldSecrets: ['STRIPE_KEY', 'OTHER'],
      });

      const failure = await setter
        .set({ ...SCOPE, ...NO_SOURCES, ...source, secrets: ['DB_PASSWORD'] })
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(SecretKeyConflictError);
      expect((failure as SecretKeyConflictError).exitCode).toBe(1);
      expect((failure as Error).message).toBe('STRIPE_KEY is a secret. Use --secret STRIPE_KEY to replace its value.');
      expect(asked).toEqual([]);
      expect(wire(events).slice(0, 2)).toEqual(['get environment', 'list secrets']);
      expect(patches).toEqual([]);
    },
  );

  it('refuses a --from-stack variable that is a held secret before any prompt', async () => {
    const { setter, asked, patches } = secretSetter({
      terminal: {},
      heldSecrets: ['CONTENTSTACK_API_HOST'],
      stack: {
        saved: { token: gluedValue(), apiKey: 'blt9', environment: 'staging' },
        template: [{ key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' }],
      },
    });

    await expect(
      setter.set({ ...SCOPE, ...NO_SOURCES, fromStack: true, alias: 'prod', secrets: ['DB_PASSWORD'] }),
    ).rejects.toThrow('CONTENTSTACK_API_HOST is a secret. Use --secret CONTENTSTACK_API_HOST to replace its value.');
    expect(asked).toEqual([]);
    expect(patches).toEqual([]);
  });

  it('names each variable that is a held secret on its own line and does not count it twice towards the limit', async () => {
    const { setter, asked, patches } = secretSetter({
      terminal: {},
      heldVariables: Array.from({ length: 100 }, (_, index) => `V${index}`),
      heldSecrets: Array.from({ length: 28 }, (_, index) => `S${index}`),
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, vars: ['S0=1', 'S1=2', 'V1=3'], secrets: ['S2'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(SecretKeyConflictError);
    expect((failure as Error).message).toBe(
      'S0 is a secret. Use --secret S0 to replace its value.\nS1 is a secret. Use --secret S1 to replace its value.',
    );
    expect(asked).toEqual([]);
    expect(patches).toEqual([]);
  });

  it('refuses a blank answer at the prompt as an empty value and sends nothing', async () => {
    const { setter, patches } = secretSetter({ terminal: { 'Value for STRIPE_KEY': '   ' } });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'The value for STRIPE_KEY is empty. A secret needs a non-empty value; nothing was changed.',
    );
    expect(patches).toEqual([]);
  });

  it('refuses a piped value over the per-value limit and sends nothing', async () => {
    const { setter, patches } = secretSetter({ keyStdin: `${'v'.repeat(10_001)}\n` });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'The value for STRIPE_KEY is 10001 characters, and one value is limited to 10000 characters; nothing was changed.',
    );
    expect(patches).toEqual([]);
  });

  it('refuses a piped lone newline as an empty value and sends nothing', async () => {
    const { setter, patches } = secretSetter({ keyStdin: '\n' });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] })).rejects.toThrow(
      'The value for STRIPE_KEY is empty. A secret needs a non-empty value; nothing was changed.',
    );
    expect(patches).toEqual([]);
  });

  it('sends a value padded with spaces unchanged', async () => {
    const value = `  ${gluedValue()}  `;
    const { setter, patches } = secretSetter({ terminal: { 'Value for STRIPE_KEY': value } });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] });

    expect(patches[0].secrets).toEqual([{ key: 'STRIPE_KEY', value }]);
  });

  it('falls through to the prompt for a --secret key that is empty in the dotenv file', async () => {
    const value = gluedValue();
    const { setter, asked, patches, events } = secretSetter({
      files: { 'a.env': 'STRIPE_KEY=\nAPI_URL=https://x' },
      terminal: { 'Value for STRIPE_KEY': value },
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['STRIPE_KEY'] });

    expect(messagesOf(asked)).toEqual(['Value for STRIPE_KEY']);
    expect(events).toContain('print:Skipped 1 variable with an empty value in a.env: STRIPE_KEY.');
    expect(patches).toEqual([
      {
        ...SCOPE,
        set: [{ key: 'API_URL', value: 'https://x' }],
        secrets: [{ key: 'STRIPE_KEY', value }],
      },
    ]);
  });

  it('refuses a piped value with an inner line break, naming the key and neither line', async () => {
    const first = gluedValue();
    const second = gluedValue();
    const { setter, patches } = secretSetter({ keyStdin: `${first}\n${second}\n` });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'The value for STRIPE_KEY has more than one line. A secret value must be a single line; nothing was changed.',
    );
    expect((failure as Error).message).not.toContain(first);
    expect((failure as Error).message).not.toContain(second);
    expect(patches).toEqual([]);
  });

  it('refuses a piped value that ends in a lone carriage return, naming the key and not the value', async () => {
    const value = gluedValue();
    const { setter, patches } = secretSetter({ keyStdin: `${value}\r` });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'The value for STRIPE_KEY has more than one line. A secret value must be a single line; nothing was changed.',
    );
    expect((failure as Error).message).not.toContain(value);
    expect(patches).toEqual([]);
  });

  it('refuses a dotenv stream value with an inner carriage return before any write', async () => {
    const first = gluedValue();
    const second = gluedValue();
    const { setter, events, patches } = secretSetter({ dotenvStdin: `STRIPE_KEY="${first}\\r${second}"\n` });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toContain('A secret value must be a single line');
    expect((failure as Error).message).not.toContain(first);
    expect((failure as Error).message).not.toContain(second);
    expect(wire(events)).toEqual(['get environment', 'list secrets']);
    expect(patches).toEqual([]);
  });

  it('refuses a multi-line value from a dotenv file before any write', async () => {
    const first = gluedValue();
    const second = gluedValue();
    const { setter, events } = secretSetter({ files: { 'a.env': `STRIPE_KEY="${first}\\n${second}"` } });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, envFiles: ['a.env'], secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toContain('A secret value must be a single line');
    expect((failure as Error).message).not.toContain(first);
    expect((failure as Error).message).not.toContain(second);
    expect(wire(events)).toEqual(['get environment', 'list secrets', 'read:a.env']);
  });

  it('drops a trailing CRLF from a piped value and sends the rest', async () => {
    const value = gluedValue();
    const { setter, patches } = secretSetter({ keyStdin: `${value}\r\n` });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] });

    expect(patches[0].secrets).toEqual([{ key: 'STRIPE_KEY', value }]);
  });

  it('allows a change that makes exactly 128 entries and counts a replaced secret once', async () => {
    const held = Array.from({ length: 26 }, (_, index) => `S${index}`);
    const { setter, patches } = secretSetter({
      terminal: {
        'Value for S0 (1/3)': gluedValue(),
        'Value for N1 (2/3)': gluedValue(),
        'Value for N2 (3/3)': gluedValue(),
      },
      heldVariables: Array.from({ length: 100 }, (_, index) => `V${index}`),
      heldSecrets: held,
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['S0', 'N1', 'N2'] });

    expect(patches).toHaveLength(1);
  });

  it('refuses the 129th entry before any prompt or write', async () => {
    const { setter, asked, patches } = secretSetter({
      terminal: {},
      heldVariables: Array.from({ length: 100 }, (_, index) => `V${index}`),
      heldSecrets: Array.from({ length: 26 }, (_, index) => `S${index}`),
    });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, secrets: ['N1', 'N2', 'N3'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'This change would leave 129 variables and secrets in the environment, and the limit is 128. ' +
        'Nothing was changed.',
    );
    expect(asked).toEqual([]);
    expect(patches).toEqual([]);
  });

  it('counts a new variable of the same run and a held variable it sets again only once', async () => {
    const heldVariables = Array.from({ length: 127 }, (_, index) => `V${index}`);
    const allowed = secretSetter({ keyStdin: `${gluedValue()}\n`, heldVariables });
    const refused = secretSetter({ keyStdin: `${gluedValue()}\n`, heldVariables });

    await allowed.setter.set({ ...SCOPE, ...NO_SOURCES, vars: ['V0=1'], secrets: ['S'] });
    await expect(refused.setter.set({ ...SCOPE, ...NO_SOURCES, vars: ['NEW=1'], secrets: ['S'] })).rejects.toThrow(
      'would leave 129 variables and secrets',
    );

    expect(allowed.patches).toHaveLength(1);
    expect(refused.patches).toEqual([]);
  });

  it('allows a request that counts 14335 bytes with 4 per entry and refuses one that counts 14336, naming no value', async () => {
    const first = 'x'.repeat(7000);
    const room =
      14 * 1024 -
      1 -
      3 * 4 -
      Buffer.byteLength('A') -
      Buffer.byteLength('1') -
      Buffer.byteLength('STRIPE_KEY') -
      Buffer.byteLength('DB_PASSWORD') -
      first.length;
    const answers = (second: string) => ({
      'Value for STRIPE_KEY (1/2)': first,
      'Value for DB_PASSWORD (2/2)': second,
    });
    const allowed = secretSetter({ terminal: answers('y'.repeat(room)) });
    const refused = secretSetter({ terminal: answers('y'.repeat(room + 1)) });
    const request = { ...SCOPE, ...NO_SOURCES, vars: ['A=1'], secrets: ['STRIPE_KEY', 'DB_PASSWORD'] };

    await allowed.setter.set(request);
    const failure = await refused.setter.set(request).catch((error: unknown) => error);

    expect(allowed.patches).toHaveLength(1);
    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as Error).message).toBe(
      'This request counts 14336 bytes, which includes 4 bytes for each entry, ' +
        'and one request must stay under 14336 bytes (14 KB). Nothing was changed.',
    );
    expect((failure as Error).message).not.toContain('xxxx');
    expect((failure as Error).message).not.toContain('yyyy');
    expect(refused.patches).toEqual([]);
  });

  it('measures the limit in UTF-8 bytes, not characters', async () => {
    const value = 'é'.repeat(7166);
    const { setter, patches } = secretSetter({ terminal: { 'Value for K': value } });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['K'] })).rejects.toThrow('14337 bytes');
    expect(value.length).toBeLessThan(14 * 1024);
    expect(patches).toEqual([]);
  });

  it('ends with the timeout error after exactly the limit when standard input never ends, closing it and sending nothing', async () => {
    jest.useFakeTimers();

    try {
      const { setter, reads, patches } = secretSetter({ readsNeverEnd: true, stdinTimeoutMs: 1000 });
      const outcome = setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] }).catch((error: unknown) => error);
      let settled = false;
      void outcome.then(() => {
        settled = true;
      });

      await jest.advanceTimersByTimeAsync(999);
      expect(settled).toBe(false);
      expect(reads.closed).toBe(0);

      await jest.advanceTimersByTimeAsync(1);

      expect(await outcome).toBeInstanceOf(SecretInputTimeoutError);
      expect(reads.closed).toBe(1);
      expect(patches).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('prints the client-exposed warning before the write, then one line per kind with keys only', async () => {
    const value = gluedValue();
    const { setter, events } = secretSetter({
      terminal: {
        'Value for NEXT_PUBLIC_X (1/3)': value,
        'Value for STRIPE_KEY (2/3)': value,
        'Value for DB_PASSWORD (3/3)': value,
      },
      heldSecrets: ['DB_PASSWORD'],
    });

    await setter.set({
      ...SCOPE,
      ...NO_SOURCES,
      vars: ['API_URL=https://x'],
      secrets: ['NEXT_PUBLIC_X', 'STRIPE_KEY', 'DB_PASSWORD'],
    });

    expect(events.filter((event) => event.startsWith('print:') || event === 'patch')).toEqual([
      expect.stringContaining('print:Warning: NEXT_PUBLIC_X starts with NEXT_PUBLIC_'),
      'patch',
      'print:✔ 1 variable set: API_URL',
      'print:✔ 2 secrets added: NEXT_PUBLIC_X, STRIPE_KEY',
      'print:✔ 1 secret updated: DB_PASSWORD',
    ]);
    expect(events.join('\n')).not.toContain(value);
  });

  it('prints the client-exposed warning of every --secret key that has a prefix before the first prompt', async () => {
    const value = gluedValue();
    const { setter, events } = secretSetter({
      terminal: {
        'Value for NEXT_PUBLIC_X (1/3)': value,
        'Value for VITE_Y (2/3)': value,
        'Value for DB_PASSWORD (3/3)': value,
      },
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEXT_PUBLIC_X', 'VITE_Y', 'DB_PASSWORD'] });

    expect(events.filter((event) => event.startsWith('print:Warning') || event.startsWith('ask:'))).toEqual([
      expect.stringContaining('print:Warning: NEXT_PUBLIC_X starts with NEXT_PUBLIC_'),
      expect.stringContaining('print:Warning: VITE_Y starts with VITE_'),
      'ask:Value for NEXT_PUBLIC_X (1/3)',
      'ask:Value for VITE_Y (2/3)',
      'ask:Value for DB_PASSWORD (3/3)',
    ]);
    expect(events.join('\n')).not.toContain(value);
  });

  it('prints the client-exposed warning before reading a piped value and before reading a --dotenv - stream', async () => {
    const piped = secretSetter({ keyStdin: `${gluedValue()}\n` });
    const streamed = secretSetter({ dotenvStdin: `VITE_Y=${gluedValue()}\n` });

    await piped.setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEXT_PUBLIC_X'] });
    await streamed.setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['-'], secrets: ['VITE_Y'] });

    expect(piped.events.indexOf('read stdin')).toBeGreaterThan(
      piped.events.findIndex((event) => event.startsWith('print:Warning: NEXT_PUBLIC_X')),
    );
    expect(streamed.events.findIndex((event) => event.startsWith('print:Warning: VITE_Y'))).toBeGreaterThanOrEqual(0);
    expect(streamed.events.indexOf('read stdin')).toBeGreaterThan(
      streamed.events.findIndex((event) => event.startsWith('print:Warning: VITE_Y')),
    );
  });

  it('prints no client-exposed warning when a key check refuses the run first', async () => {
    const { setter, events } = secretSetter({ terminal: {} });

    await expect(
      setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['NEXT_PUBLIC_X', 'NEXT_PUBLIC_X'] }),
    ).rejects.toBeInstanceOf(UsageError);
    expect(events).toEqual([]);
  });

  it('prints no summary when the write fails', async () => {
    const { setter, events } = secretSetter({
      keyStdin: `${gluedValue()}\n`,
      fail: { patch: new Error('patch failed') },
    });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] })).rejects.toThrow('patch failed');
    expect(events.filter((event) => event.startsWith('print:'))).toEqual([]);
  });

  it.each([
    ['reading the environment', { environment: new Error('environment failed') }],
    ['listing the secrets', { secrets: new Error('secrets failed') }],
    ['reading standard input', { keyStdin: new Error('stdin failed') }],
  ])('propagates a failure %s and sends nothing', async (_label, fail) => {
    const { setter, patches } = secretSetter({ keyStdin: `${gluedValue()}\n`, fail });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] })).rejects.toThrow(
      /failed$/,
    );
    expect(patches).toEqual([]);
  });

  it.each([[undefined], [null], ['']])('cancels when the prompt answers %p and sends nothing', async (answer) => {
    const { setter, patches } = secretSetter({ terminal: { 'Value for STRIPE_KEY': answer } });

    await expect(setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] })).rejects.toBeInstanceOf(
      CancelledError,
    );
    expect(patches).toEqual([]);
  });

  it('refuses a blank answer at the masked prompt itself, naming the prompt and echoing nothing', async () => {
    const { setter, asked } = secretSetter({ terminal: { 'Value for STRIPE_KEY': gluedValue() } });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] });
    const validate = asked[0].payload.validate as (value: string) => true | string;

    expect(validate('')).toBe("Value for STRIPE_KEY can't be empty.");
    expect(validate('   ')).toBe("Value for STRIPE_KEY can't be empty.");
    expect(validate('x')).toBe(true);
  });

  it('skips a held variable or secret the service listed without a key when counting and checking', async () => {
    const value = gluedValue();
    const { setter, patches } = secretSetter({
      terminal: { 'Value for STRIPE_KEY': value },
      heldVariables: [undefined, 'API_URL'],
      heldSecrets: [undefined, 'OTHER'],
    });

    await setter.set({ ...SCOPE, ...NO_SOURCES, secrets: ['STRIPE_KEY'] });

    expect(patches).toEqual([{ ...SCOPE, secrets: [{ key: 'STRIPE_KEY', value }] }]);
  });

  it('reports a --dotenv file that does not exist as a usage error before any write', async () => {
    const { setter, events } = secretSetter({ terminal: {} });

    await expect(
      setter.set({ ...SCOPE, ...NO_SOURCES, envFiles: ['missing.env'], secrets: ['STRIPE_KEY'] }),
    ).rejects.toThrow('--dotenv missing.env was not found.');
    expect(wire(events)).toEqual(['get environment', 'list secrets', 'read:missing.env']);
  });

  it('reports a --dotenv folder as a usage error before any write', async () => {
    const { setter, events } = secretSetter({ terminal: {}, folders: ['site-folder'] });

    const failure = await setter
      .set({ ...SCOPE, ...NO_SOURCES, envFiles: ['site-folder'], secrets: ['STRIPE_KEY'] })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe('--dotenv site-folder is a folder. Pass the path to a dotenv file.');
    expect(wire(events)).toEqual([]);
  });
});

describe('default variable io', () => {
  let directory: string;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'launch-variable-io-'));
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('reads a file as utf8 text', async () => {
    const path = join(directory, 'a.env');
    writeFileSync(path, 'A=caf\u00e9\n');

    expect(await DEFAULT_VARIABLE_IO.readFile(path)).toBe('A=caf\u00e9\n');
  });

  it('rejects reading a file that does not exist with the not-found code', async () => {
    await expect(DEFAULT_VARIABLE_IO.readFile(join(directory, 'missing.env'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reports whether a path exists', () => {
    const path = join(directory, 'a.env');
    writeFileSync(path, 'A=1');

    expect(DEFAULT_VARIABLE_IO.exists(path)).toBe(true);
    expect(DEFAULT_VARIABLE_IO.exists(join(directory, 'missing.env'))).toBe(false);
  });

  it('reports a folder as a folder and a file, a missing path and a dash as not', () => {
    const path = join(directory, 'a.env');
    writeFileSync(path, 'A=1');

    expect(DEFAULT_VARIABLE_IO.isFolder?.(directory)).toBe(true);
    expect(DEFAULT_VARIABLE_IO.isFolder?.(path)).toBe(false);
    expect(DEFAULT_VARIABLE_IO.isFolder?.(join(directory, 'missing.env'))).toBe(false);
    expect(DEFAULT_VARIABLE_IO.isFolder?.('-')).toBe(false);
  });

  it('reads everything piped on standard input', async () => {
    const original = Object.getOwnPropertyDescriptor(process, 'stdin');
    Object.defineProperty(process, 'stdin', { value: Readable.from(['A=1\n', 'B=2\n']), configurable: true });

    try {
      expect(await DEFAULT_VARIABLE_IO.readStdin()).toBe('A=1\nB=2\n');
    } finally {
      Object.defineProperty(process, 'stdin', original as PropertyDescriptor);
    }
  });

  describe('asking which sources to use', () => {
    const STACK = 'Import variables from a stack';
    const FILE = 'Import variables from a dotenv file';
    const TYPED = 'Manually add custom variables';

    it('offers the three sources, with no Skip, on a terminal when no source flag was given', async () => {
      const { setter, asked } = fakes({}, { 'Add variables from': [] });

      await setter.set({ ...SCOPE, vars: undefined, envFiles: undefined, dataDir: '/work' });

      expect(asked).toHaveLength(1);
      expect(asked[0].payload).toMatchObject({
        type: 'checkbox',
        message: 'Add variables from',
        choices: [
          { name: STACK, value: STACK },
          { name: FILE, value: FILE },
          { name: TYPED, value: TYPED },
        ],
      });
    });

    it('names the detected dotenv file in its choice', async () => {
      const { setter, asked } = fakes({ '/work/.env.local': 'A=1' }, { 'Add variables from': [] });

      await setter.set({ ...SCOPE, vars: undefined, envFiles: undefined, dataDir: '/work' });

      expect(asked[0].payload).toMatchObject({
        choices: [{ name: STACK }, { name: `${FILE} (.env.local found)`, value: FILE }, { name: TYPED }],
      });
    });

    it('says it skipped adding variables, and never reads the environment, when nothing is ticked', async () => {
      const { setter, printed, order } = fakes({}, { 'Add variables from': [] });

      await setter.set({ ...SCOPE, vars: undefined, envFiles: undefined, dataDir: '/work' });

      expect(printed).toEqual(['Skipped adding variables.']);
      expect(order).toEqual([]);
    });

    it('sets what the ticked sources supply and prints the provenance', async () => {
      const { setter, printed, patches, order } = fakes(
        { '/work/.env.local': 'FROM_FILE=1' },
        {
          'Add variables from': [FILE, TYPED],
          'Path to the dotenv file': '/work/.env.local',
          'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'TYPED=2',
        },
      );

      await setter.set({ ...SCOPE, vars: undefined, envFiles: undefined, dataDir: '/work' });

      expect(order).toEqual(['read:/work/.env.local', 'patch']);
      expect(patches[0].set).toEqual([
        { key: 'FROM_FILE', value: '1' },
        { key: 'TYPED', value: '2' },
      ]);
      expect(printed.at(-1)).toBe('✔ 2 variables set: 1 from /work/.env.local, 1 from manual entry.');
    });

    it.each([
      [{ vars: ['A=1'] }],
      [{ envFiles: ['a.env'] }],
      [{ fromStack: true, alias: 'prod' }],
    ])('does not ask when a source flag was given (%p)', async (flags) => {
      const { setter, asked } = fakes({ 'a.env': 'FROM_FILE=1' }, {});

      await setter
        .set({ ...SCOPE, vars: undefined, envFiles: undefined, dataDir: '/work', ...flags })
        .catch(() => undefined);

      expect(asked).toEqual([]);
    });
  });
});
