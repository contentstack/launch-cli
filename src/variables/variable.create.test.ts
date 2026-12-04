import { randomBytes, randomUUID } from 'node:crypto';
import { CancelledError, UsageError } from '../core/errors';
import type { UxLike } from '../core/prompt';
import type { ServiceContext } from '../core/service-context';
import { gluedValue } from '../../test/support/glued-value';
import { keyEqualsValue } from '../../test/support/key-value';
import {
  chosenDotenvKeyError,
  chosenVariableError,
  clientExposedWarning,
  SECRETS_WITHOUT_TERMINAL_MESSAGE,
} from '../secrets/secret.rules';
import { variablesForCreate } from './variable.create';

const PICKED_TOKEN = `cs-${randomUUID()}`;
const SAVED_TOKEN = `cs-${randomUUID()}`;

const STACK = 'Import variables from a stack';
const SKIP = 'Skip adding environment variables';
const FILE = 'Import variables from a dotenv file';
const TYPED = 'Manually add custom variables';
const SECRETS = 'Add secrets (write-only)';
const SECRET_KEYS_QUESTION = 'Enter secret key names only, separated by spaces, no values (e.g. KEY1 KEY2)';

function fakes(
  options: {
    isTTY?: boolean;
    outputIsTTY?: boolean;
    answers?: Record<string, unknown>;
    files?: Record<string, string>;
    stdin?: string;
    template?: { key: string; value: string }[];
  } = {},
) {
  const files = options.files ?? {};
  const printed: string[] = [];
  const asked: { message: string; payload: Record<string, unknown> }[] = [];
  const reads: string[] = [];
  const stdinReads: number[] = [];
  const ux: UxLike = {
    print: (message: string) => {
      printed.push(message);
    },
    inquire: (async (payload: Record<string, unknown>) => {
      const message = String(payload.message);
      asked.push({ message, payload });

      if (!(message in (options.answers ?? {}))) {
        throw new Error(`Unexpected prompt: ${message}`);
      }

      return (options.answers ?? {})[message];
    }) as UxLike['inquire'],
  };

  return {
    printed,
    asked,
    reads,
    stdinReads,
    services: {
      ux,
      isTTY: options.isTTY ?? true,
      outputIsTTY: options.outputIsTTY ?? false,
      api: {
        stacks: {
          list: async () => [{ name: 'Shop', apiKey: 'blt1' }],
          deliveryTokens: async () => [{ name: 'prod-token', token: PICKED_TOKEN, environment: 'production' }],
        },
        variables: {
          stackTemplate: async () => options.template ?? [{ key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' }],
        },
      },
    } as unknown as ServiceContext,
    io: {
      readFile: async (path: string) => {
        reads.push(path);

        if (!(path in files)) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }

        return files[path];
      },
      exists: (path: string) => path in files,
      readStdin: async () => {
        stdinReads.push(1);
        return options.stdin ?? '';
      },
    },
  };
}

const NONE = { vars: undefined, envFiles: undefined, dataDir: '/work', org: 'org1' };

describe('variable create', () => {
  it('uses the flags as given, never asks, never auto-detects, and prints the provenance', async () => {
    const { services, io, asked, reads, printed } = fakes({ files: { 'a.env': 'FROM_FILE=1', '/work/.env': 'X=1' } });

    const { environmentVariables: variables } = await variablesForCreate({ vars: ['TYPED=2'], envFiles: ['a.env'], dataDir: '/work', org: 'org1' }, services, io);

    expect(variables).toEqual([
      { key: 'FROM_FILE', value: '1' },
      { key: 'TYPED', value: '2' },
    ]);
    expect(asked).toEqual([]);
    expect(reads).toEqual(['a.env']);
    expect(printed).toEqual(['✔ 2 variables ready to set: 1 from a.env, 1 from --var.']);
  });

  it('returns nothing without a terminal and without flags, asking nothing and reading nothing', async () => {
    const { services, io, asked, reads, printed } = fakes({ isTTY: false, files: { '/work/.env': 'X=1' } });

    expect((await variablesForCreate(NONE, services, io)).environmentVariables).toEqual([]);
    expect(asked).toEqual([]);
    expect(reads).toEqual([]);
    expect(printed).toEqual([]);
  });

  it('treats empty flag lists as no flags', async () => {
    const { services, io, asked } = fakes({ answers: { 'Add environment variables': [SKIP] } });

    expect((await variablesForCreate({ vars: [], envFiles: [], dataDir: '/work', org: 'org1' }, services, io)).environmentVariables).toEqual([]);
    expect(asked.map((entry) => entry.message)).toEqual(['Add environment variables']);
  });

  it('offers a checkbox of the sources and Skip as the last choice', async () => {
    const { services, io, asked } = fakes({ answers: { 'Add environment variables': [SKIP] } });

    await variablesForCreate(NONE, services, io);

    expect(asked[0].payload).toMatchObject({
      type: 'checkbox',
      choices: [
        { name: STACK, value: STACK },
        { name: FILE, value: FILE },
        { name: TYPED, value: TYPED },
        { name: SECRETS, value: SECRETS },
        { name: SKIP, value: SKIP },
      ],
    });
  });

  it('lets a bare Enter through the checkbox with nothing selected', async () => {
    const { services, io, asked } = fakes({ answers: { 'Add environment variables': [] } });

    await variablesForCreate(NONE, services, io);

    const validate = asked[0].payload.validate as (picked: unknown) => true | string;
    expect(validate([])).toBe(true);
  });

  it('returns nothing and says so when Skip is chosen', async () => {
    const { services, io, printed } = fakes({ answers: { 'Add environment variables': [SKIP] } });

    expect((await variablesForCreate(NONE, services, io)).environmentVariables).toEqual([]);
    expect(printed).toEqual(['Skipped adding environment variables.']);
  });

  it('refuses Skip combined with another choice as a usage error before asking anything else', async () => {
    const { services, io, asked } = fakes({ answers: { 'Add environment variables': [SKIP, FILE] } });

    await expect(variablesForCreate(NONE, services, io)).rejects.toThrow(UsageError);
    await expect(variablesForCreate(NONE, services, io)).rejects.toThrow(
      '"Skip adding environment variables" can\'t be combined with other options.',
    );
    expect(asked.map((entry) => entry.message)).toEqual(['Add environment variables', 'Add environment variables']);
  });

  it('asks for a dotenv path defaulting to the detected file and reads it', async () => {
    const { services, io, asked, reads, printed } = fakes({
      files: { '/work/.env.local': 'A=1', '/work/other.env': 'B=2' },
      answers: { 'Add environment variables': [FILE], 'Path to the dotenv file': '/work/other.env' },
    });

    const { environmentVariables: variables } = await variablesForCreate(NONE, services, io);

    expect(asked[1].payload).toMatchObject({ default: '/work/.env.local' });
    expect(reads).toEqual(['/work/other.env']);
    expect(variables).toEqual([{ key: 'B', value: '2' }]);
    expect(printed).toEqual(['✔ 1 variable ready to set: 1 from /work/other.env.']);
  });

  it('reports the empty-value entries of a dotenv file it was pointed at, as the flag path does', async () => {
    const { services, io, printed } = fakes({
      files: { 'x.env': 'A=1\nSECRET=\n' },
      answers: { 'Add environment variables': [FILE], 'Path to the dotenv file': 'x.env' },
    });

    const { environmentVariables: variables } = await variablesForCreate(NONE, services, io);

    expect(variables).toEqual([{ key: 'A', value: '1' }]);
    expect(printed).toContain('Skipped 1 variable with an empty value in x.env: SECRET.');
  });

  it('offers no default path when no dotenv file is detected', async () => {
    const { services, io, asked } = fakes({
      files: { 'x.env': 'A=1' },
      answers: { 'Add environment variables': [FILE], 'Path to the dotenv file': 'x.env' },
    });

    await variablesForCreate(NONE, services, io);

    expect(asked[1].payload.default).toBeUndefined();
  });

  it('parses a typed line with quotes, merges it after the file and names the override without printing a value', async () => {
    const { services, io, printed } = fakes({
      files: { 'a.env': 'API_URL=file\nF=1' },
      answers: {
        'Add environment variables': [FILE, TYPED],
        'Path to the dotenv file': 'a.env',
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'API_URL="sk live secret" N=2',
      },
    });

    const { environmentVariables: variables } = await variablesForCreate(NONE, services, io);

    expect(variables).toEqual([
      { key: 'API_URL', value: 'sk live secret' },
      { key: 'F', value: '1' },
      { key: 'N', value: '2' },
    ]);
    expect(printed.join('\n')).toContain('API_URL overridden by manual entry');
    expect(printed.join('\n')).not.toContain('--var');
    expect(printed.join('\n')).not.toContain('sk live secret');
  });

  it('asks for at least one variable, not the whole prompt again, when the manual entry is left empty', async () => {
    const { services, io, asked } = fakes({
      answers: {
        'Add environment variables': [TYPED],
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'A=1',
      },
    });

    await variablesForCreate(NONE, services, io);
    const { validate } = asked[1].payload as { validate: (value: string) => true | string };

    expect(validate('   ')).toBe('Enter at least one variable.');
    expect(validate('')).toBe('Enter at least one variable.');
  });

  it('asks a hidden prompt for a typed key that has no value', async () => {
    const { services, io, asked } = fakes({
      answers: {
        'Add environment variables': [TYPED],
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'API_KEY',
        'Value for API_KEY': 's3cret',
      },
    });

    const { environmentVariables: variables } = await variablesForCreate(NONE, services, io);

    expect(variables).toEqual([{ key: 'API_KEY', value: 's3cret' }]);
    expect(asked[2].payload).toMatchObject({ type: 'password' });
  });

  it('echoes the typed keys with masked values and never a value', async () => {
    const { services, io, printed } = fakes({
      answers: { 'Add environment variables': [TYPED], 'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'A=never-printed-value' },
    });

    await variablesForCreate(NONE, services, io);

    const output = printed.join('\n');

    expect(output).toContain('A');
    expect(output).toContain('••••••');
    expect(output).not.toContain('never-printed-value');
  });

  it.each([[undefined], [[]]])('skips and says so, as Skip does, when nothing was selected (%p)', async (answer) => {
    const { services, io, printed } = fakes({ answers: { 'Add environment variables': answer } });

    expect((await variablesForCreate(NONE, services, io)).environmentVariables).toEqual([]);
    expect(printed).toEqual(['Skipped adding environment variables.']);
  });

  it('propagates a cancelled path prompt, an unreadable file and a malformed typed line', async () => {
    const cancelled = fakes({ answers: { 'Add environment variables': [FILE], 'Path to the dotenv file': undefined } });

    await expect(variablesForCreate(NONE, cancelled.services, cancelled.io)).rejects.toThrow(CancelledError);

    const missing = fakes({ answers: { 'Add environment variables': [FILE], 'Path to the dotenv file': 'nope.env' } });

    await expect(variablesForCreate(NONE, missing.services, missing.io)).rejects.toThrow(
      '--dotenv nope.env was not found.',
    );

    const malformed = fakes({
      answers: { 'Add environment variables': [TYPED], 'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'A="oops' },
    });

    await expect(variablesForCreate(NONE, malformed.services, malformed.io)).rejects.toThrow(
      'The line has an opening quote with no closing quote.',
    );
  });

  it('imports through --from-stack and --alias without asking, merging it before a typed --var', async () => {
    const { services, io, asked, printed } = fakes();
    const savedToken = (alias: string) =>
      alias === 'my-prod' ? { token: SAVED_TOKEN, apiKey: 'blt9', environment: 'staging' } : undefined;

    const { environmentVariables: variables } = await variablesForCreate(
      { vars: ['CONTENTSTACK_ENVIRONMENT=override'], envFiles: undefined, dataDir: '/work', org: 'org1', fromStack: true, alias: 'my-prod' },
      services,
      io,
      savedToken,
    );

    expect(variables).toEqual([
      { key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' },
      { key: 'CONTENTSTACK_API_KEY', value: 'blt9' },
      { key: 'CONTENTSTACK_DELIVERY_TOKEN', value: SAVED_TOKEN },
      { key: 'CONTENTSTACK_ENVIRONMENT', value: 'override' },
    ]);
    expect(asked).toEqual([]);
    expect(printed).toEqual([
      'Using the saved delivery token "my-prod" (environment staging).',
      'No value was available for CONTENTSTACK_CDN, so it was not imported.',
      '\u2714 4 variables ready to set: 4 from stack, CONTENTSTACK_ENVIRONMENT overridden by --var.',
    ]);
    expect(printed.join('\n')).not.toContain(SAVED_TOKEN);
  });

  it('refuses --from-stack without --alias when there is no terminal, asking nothing', async () => {
    const { services, io, asked } = fakes({ isTTY: false });

    await expect(
      variablesForCreate({ vars: undefined, envFiles: undefined, dataDir: '/work', org: 'org1', fromStack: true }, services, io),
    ).rejects.toThrow('--alias is required with --from-stack.');
    expect(asked).toEqual([]);
  });

  it('offers the stack as a source, asks the stack and token pickers, and merges it before the other sources', async () => {
    const { services, io, asked, printed } = fakes({
      answers: {
        'Add environment variables': [STACK, TYPED],
        Stack: '0',
        'Delivery token': '0',
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'EXTRA=1',
      },
    });

    const { environmentVariables: variables } = await variablesForCreate(NONE, services, io);

    expect(asked.map((entry) => entry.message)).toEqual([
      'Add environment variables',
      'Stack',
      'Delivery token',
      'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")',
    ]);
    expect(variables.map((variable) => variable.key)).toEqual([
      'CONTENTSTACK_API_HOST',
      'CONTENTSTACK_API_KEY',
      'CONTENTSTACK_DELIVERY_TOKEN',
      'CONTENTSTACK_ENVIRONMENT',
      'EXTRA',
    ]);
    expect(printed.join('\n')).toContain('4 from stack');
    expect(printed.join('\n')).not.toContain(PICKED_TOKEN);
  });

  it('refuses Skip combined with the stack choice', async () => {
    const { services, io } = fakes({ answers: { 'Add environment variables': [SKIP, STACK] } });

    await expect(variablesForCreate(NONE, services, io)).rejects.toThrow(
      '"Skip adding environment variables" can\'t be combined with other options.',
    );
  });

  it('sends every dotenv key as a variable, and the piped value of the one --secret as a secret, asking nothing', async () => {
    const value = gluedValue();
    const { services, io, asked, stdinReads } = fakes({
      isTTY: false,
      files: { 'staging.env': 'API_URL=from-file\nFROM_FILE=1\n' },
      stdin: `${value}\n`,
    });

    const created = await variablesForCreate({ ...NONE, envFiles: ['staging.env'], secrets: ['A'] }, services, io);

    expect(created.environmentVariables).toEqual([
      { key: 'API_URL', value: 'from-file' },
      { key: 'FROM_FILE', value: '1' },
    ]);
    expect(created.secrets).toEqual([{ key: 'A', value }]);
    expect(stdinReads).toEqual([1]);
    expect(asked).toEqual([]);
  });

  it('keeps every key of --from-stack, the delivery token included, a variable when --secret is passed too', async () => {
    const stackToken = randomBytes(16).toString('hex');
    const value = gluedValue();
    const { services, io } = fakes({
      answers: { 'Value for A': value },
      template: [
        { key: 'CONTENTSTACK_API_HOST', value: 'api.example.test' },
        { key: 'CONTENTSTACK_CDN', value: 'cdn.example.test' },
      ],
    });
    const savedToken = () => ({ token: stackToken, apiKey: 'blt9', environment: 'staging' });

    const created = await variablesForCreate(
      { ...NONE, fromStack: true, alias: 'prod', secrets: ['A'] },
      services,
      io,
      savedToken,
    );

    expect(created.environmentVariables.map((variable) => variable.key)).toEqual([
      'CONTENTSTACK_API_HOST',
      'CONTENTSTACK_CDN',
      'CONTENTSTACK_API_KEY',
      'CONTENTSTACK_DELIVERY_TOKEN',
      'CONTENTSTACK_ENVIRONMENT',
    ]);
    expect(created.environmentVariables).toContainEqual({ key: 'CONTENTSTACK_DELIVERY_TOKEN', value: stackToken });
    expect(created.secrets).toEqual([{ key: 'A', value }]);
  });

  it('skips the checklist and asks only the masked prompts when secrets are the only thing given on a terminal', async () => {
    const [first, second] = [gluedValue(), gluedValue()];
    const { services, io, asked, printed } = fakes({
      answers: { 'Value for A (1/2)': first, 'Value for B (2/2)': second },
    });

    const created = await variablesForCreate({ ...NONE, secrets: ['A', 'B'] }, services, io);

    expect(asked.map((entry) => entry.message)).toEqual(['Value for A (1/2)', 'Value for B (2/2)']);
    expect(asked.map((entry) => entry.payload.type)).toEqual(['password', 'password']);
    expect(created.environmentVariables).toEqual([]);
    expect(created.secrets).toEqual([
      { key: 'A', value: first },
      { key: 'B', value: second },
    ]);
    expect(printed).toEqual(['✔ 2 secrets (A, B) ready to set']);
    expect(printed.join('\n')).not.toContain(first);
    expect(printed.join('\n')).not.toContain(second);
  });

  it('names the variables and the secret keys together in the summary of a create with both', async () => {
    const { services, io, printed } = fakes({ answers: { 'Value for A': gluedValue() } });

    await variablesForCreate({ ...NONE, vars: ['X=1'], secrets: ['A'] }, services, io);

    expect(printed).toEqual(['✔ 1 variable (1 from --var) and 1 secret (A) ready to set']);
  });

  it.each([[undefined], [[]], [['', '   ']]])('treats secrets of %p as none and keeps the checklist', async (secrets) => {
    const { services, io, asked } = fakes({ answers: { 'Add environment variables': [SKIP] } });

    const created = await variablesForCreate({ ...NONE, secrets }, services, io);

    expect(asked.map((entry) => entry.message)).toEqual(['Add environment variables']);
    expect(created.secrets).toEqual([]);
  });

  it('refuses more than one secret without a terminal before reading stdin', async () => {
    const { services, io, stdinReads } = fakes({ isTTY: false, stdin: gluedValue() });

    await expect(variablesForCreate({ ...NONE, secrets: ['A', 'B'] }, services, io)).rejects.toThrow(
      SECRETS_WITHOUT_TERMINAL_MESSAGE,
    );
    expect(stdinReads).toEqual([]);
  });

  it('offers Add secrets (write-only) after the other sources and before Skip', async () => {
    const { services, io, asked } = fakes({ answers: { 'Add environment variables': [SKIP] } });

    await variablesForCreate(NONE, services, io);

    expect((asked[0].payload.choices as { name: string }[]).map((choice) => choice.name)).toEqual([
      STACK,
      FILE,
      TYPED,
      SECRETS,
      SKIP,
    ]);
  });

  it('asks for the secret keys then one masked prompt per key, and adds nothing to the variables, when picked', async () => {
    const [first, second] = [gluedValue(), gluedValue()];
    const { services, io, asked, printed } = fakes({
      answers: {
        'Add environment variables': [SECRETS],
        [SECRET_KEYS_QUESTION]: 'A B',
        'Value for A (1/2)': first,
        'Value for B (2/2)': second,
      },
    });

    const created = await variablesForCreate(NONE, services, io);

    expect(asked.map((entry) => entry.message)).toEqual([
      'Add environment variables',
      SECRET_KEYS_QUESTION,
      'Value for A (1/2)',
      'Value for B (2/2)',
    ]);
    expect(asked[2].payload).toMatchObject({ type: 'password' });
    expect(created.environmentVariables).toEqual([]);
    expect(created.secrets).toEqual([
      { key: 'A', value: first },
      { key: 'B', value: second },
    ]);
    expect(printed).toEqual(['✔ 2 secrets (A, B) ready to set']);
  });

  it('takes the secret keys of the prompt separated by commas as well as spaces', async () => {
    const { services, io } = fakes({
      answers: {
        'Add environment variables': [SECRETS],
        [SECRET_KEYS_QUESTION]: 'A, B,C',
        'Value for A (1/3)': gluedValue(),
        'Value for B (2/3)': gluedValue(),
        'Value for C (3/3)': gluedValue(),
      },
    });

    const created = await variablesForCreate(NONE, services, io);

    expect(created.secrets.map((secret) => secret.key)).toEqual(['A', 'B', 'C']);
  });

  it('keeps the typed variables of the checklist and the secrets apart', async () => {
    const value = gluedValue();
    const { services, io, printed } = fakes({
      answers: {
        'Add environment variables': [TYPED, SECRETS],
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'X=1',
        [SECRET_KEYS_QUESTION]: 'A',
        'Value for A': value,
      },
    });

    const created = await variablesForCreate(NONE, services, io);

    expect(created.environmentVariables).toEqual([{ key: 'X', value: '1' }]);
    expect(created.secrets).toEqual([{ key: 'A', value }]);
    expect(printed.join('\n')).toContain('1 variable (1 from manual entry) and 1 secret (A) ready to set');
  });

  it("refuses 'Skip adding environment variables' combined with the secrets choice before asking for any key", async () => {
    const { services, io, asked } = fakes({ answers: { 'Add environment variables': [SECRETS, SKIP] } });

    await expect(variablesForCreate(NONE, services, io)).rejects.toThrow(
      "'Skip adding environment variables' cannot be combined with the other options.",
    );
    expect(asked.map((entry) => entry.message)).toEqual(['Add environment variables']);
  });

  it('refuses a secret key at the prompt that is also a variable chosen in the same run, before any value is asked', async () => {
    const { services, io, asked } = fakes({
      answers: {
        'Add environment variables': [TYPED, SECRETS],
        'Enter variables separated by spaces (e.g. KEY1=value1 KEY2:value2 KEY3="value with spaces")': 'A=1',
        [SECRET_KEYS_QUESTION]: 'A',
      },
    });

    await expect(variablesForCreate(NONE, services, io)).rejects.toThrow(chosenVariableError('A').message);
    expect(asked.map((entry) => entry.message)).not.toContain('Value for A');
  });

  it.each([
    ['KEY=value', 'Enter keys only, not KEY=value.'],
    ['KEY:value', 'Enter keys only, not KEY=value.'],
    ['A A', 'A was entered more than once. Enter each key once.'],
    ['..', '".." cannot be used as a secret key'],
  ])('refuses the secret keys %p typed at the prompt in prompt wording, before any value is asked', async (typed, message) => {
    const { services, io, asked } = fakes({
      answers: { 'Add environment variables': [SECRETS], [SECRET_KEYS_QUESTION]: typed },
    });

    const failure = await variablesForCreate(NONE, services, io).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toContain(message);
    expect((failure as UsageError).message).not.toContain('--secret');
    expect(asked.map((entry) => entry.message)).toEqual(['Add environment variables', SECRET_KEYS_QUESTION]);
  });

  it.each([['   '], [' , '], [',,']])(
    'refuses %p at the keys prompt as no key entered, before any value is asked and without naming --secret',
    async (typed) => {
      const { services, io, asked } = fakes({
        answers: { 'Add environment variables': [SECRETS], [SECRET_KEYS_QUESTION]: typed },
      });

      const failure = await variablesForCreate(NONE, services, io).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(UsageError);
      expect((failure as UsageError).exitCode).toBe(2);
      expect((failure as UsageError).message).toBe(
        'No secret key was entered. Enter at least one key name, or leave Add secrets (write-only) unticked.',
      );
      expect(asked.map((entry) => entry.message)).toEqual(['Add environment variables', SECRET_KEYS_QUESTION]);
    },
  );

  it('asks the secret keys as plain text naming keys only and no values, never masked', async () => {
    const { services, io, asked } = fakes({
      answers: { 'Add environment variables': [SECRETS], [SECRET_KEYS_QUESTION]: 'A', 'Value for A': gluedValue() },
    });

    await variablesForCreate(NONE, services, io);

    expect(asked[1].payload).toMatchObject({ type: 'input' });
    expect(asked[1].message).toContain('names only');
    expect(asked[1].message).toContain('no values');
    expect(asked[1].message).not.toContain('KEY1=');
  });

  it('refuses a secret key at the prompt that is an empty entry of the picked dotenv file, as --dotenv with --secret does', async () => {
    const { services, io, asked } = fakes({
      files: { 'x.env': `${keyEqualsValue('API_KEY', '')}\nB=1\n` },
      answers: {
        'Add environment variables': [FILE, SECRETS],
        'Path to the dotenv file': 'x.env',
        [SECRET_KEYS_QUESTION]: 'API_KEY',
      },
    });

    const failure = await variablesForCreate(NONE, services, io).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(UsageError);
    expect((failure as UsageError).message).toBe(chosenDotenvKeyError('API_KEY').message);
    expect((failure as UsageError).message).not.toContain('--secret');
    expect(asked.map((entry) => entry.message)).not.toContain('Value for API_KEY');
  });

  it('accepts a secret key at the prompt that is not in the picked dotenv file, empty entries included', async () => {
    const value = gluedValue();
    const { services, io } = fakes({
      files: { 'x.env': `${keyEqualsValue('API_KEY', '')}\nB=1\n` },
      answers: {
        'Add environment variables': [FILE, SECRETS],
        'Path to the dotenv file': 'x.env',
        [SECRET_KEYS_QUESTION]: 'OTHER',
        'Value for OTHER': value,
      },
    });

    const created = await variablesForCreate(NONE, services, io);

    expect(created.environmentVariables).toEqual([{ key: 'B', value: '1' }]);
    expect(created.secrets).toEqual([{ key: 'OTHER', value }]);
  });

  it('never echoes a value typed after the key at the keys prompt', async () => {
    const value = gluedValue();
    const { services, io, printed } = fakes({
      answers: { 'Add environment variables': [SECRETS], [SECRET_KEYS_QUESTION]: `KEY:${value}` },
    });

    const failure = await variablesForCreate(NONE, services, io).catch((error: unknown) => error);

    expect(`${(failure as Error).message}${printed.join('\n')}`).not.toContain(value);
  });

  it('prints the client-exposed warning once for a secret key with a public prefix, and none for a variable', async () => {
    const { services, io, printed } = fakes({ isTTY: false, stdin: gluedValue() });

    await variablesForCreate({ ...NONE, vars: ['NEXT_PUBLIC_URL=1'], secrets: ['NEXT_PUBLIC_KEY'] }, services, io);

    const warning = clientExposedWarning('NEXT_PUBLIC_KEY') as string;

    expect(printed.filter((line) => line === warning)).toHaveLength(1);
    expect(printed.filter((line) => line.includes('NEXT_PUBLIC_URL'))).toEqual([]);
  });

  it('colours the warning yellow only when the output is a terminal', async () => {
    const plain = fakes({ isTTY: false, stdin: gluedValue(), outputIsTTY: false });
    const coloured = fakes({ isTTY: false, stdin: gluedValue(), outputIsTTY: true });

    await variablesForCreate({ ...NONE, secrets: ['VITE_KEY'] }, plain.services, plain.io);
    await variablesForCreate({ ...NONE, secrets: ['VITE_KEY'] }, coloured.services, coloured.io);

    const warning = clientExposedWarning('VITE_KEY') as string;

    expect(plain.printed).toContain(warning);
    expect(coloured.printed).not.toContain(warning);
    expect(coloured.printed.some((line) => line.includes(warning) && line.includes('\u001b['))).toBe(true);
  });

  it('prints no warning for a secret key without a public prefix', async () => {
    const { services, io, printed } = fakes({ isTTY: false, stdin: gluedValue() });

    await variablesForCreate({ ...NONE, secrets: ['API_KEY'] }, services, io);

    expect(printed.filter((line) => line.startsWith('Warning'))).toEqual([]);
  });

  it('propagates a cancelled secret prompt', async () => {
    const { services, io } = fakes({ answers: { 'Value for A': undefined } });

    await expect(variablesForCreate({ ...NONE, secrets: ['A'] }, services, io)).rejects.toThrow(CancelledError);
  });

  it('refuses a piped empty value for a secret without sending anything', async () => {
    const { services, io } = fakes({ isTTY: false, stdin: '\n' });

    await expect(variablesForCreate({ ...NONE, secrets: ['A'] }, services, io)).rejects.toThrow(UsageError);
  });
});
