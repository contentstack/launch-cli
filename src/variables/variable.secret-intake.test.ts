import { UsageError } from '../core/errors';
import type { UxLike } from '../core/prompt';
import type { ServiceContext } from '../core/service-context';
import { gluedValue } from '../../test/support/glued-value';
import { keyEqualsValue } from '../../test/support/key-value';
import { emptyValueError, secretOverlapError, SECRETS_WITHOUT_TERMINAL_MESSAGE } from '../secrets/secret.rules';
import { SecretInputTimeoutError } from '../core/secret-input';
import type { SecretValueIo } from '../secrets/secret.value';
import type { VariableIo } from './variable.io';
import { prepareSecretInput } from './variable.secret-intake';

const CREATE_COMMAND = 'launch:env:create';

function harness(options: { isTTY?: boolean; piped?: string | Promise<string>; files?: Record<string, string> } = {}) {
  const prompts: string[] = [];
  const fileReads: string[] = [];
  const stdinReads: number[] = [];
  const closed: number[] = [];
  const files = options.files ?? {};
  const ux: UxLike = {
    print: () => undefined,
    inquire: (async (payload: { message: string }) => {
      prompts.push(payload.message);
      return undefined;
    }) as UxLike['inquire'],
  };
  const services = { ux, isTTY: options.isTTY ?? false } as unknown as ServiceContext;
  const base: VariableIo = {
    readFile: async (path: string) => {
      fileReads.push(path);

      if (!(path in files)) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }

      return files[path];
    },
    exists: () => false,
    readStdin: async () => {
      throw new Error('the base stdin must not be read');
    },
  };
  const secretIo: SecretValueIo = {
    readStdin: async () => {
      stdinReads.push(1);
      return options.piped ?? '';
    },
    closeStdin: () => {
      closed.push(1);
    },
    stdinTimeoutMs: 20,
  };

  return { services, base, secretIo, prompts, fileReads, stdinReads, closed };
}

describe('prepareSecretInput', () => {
  it.each([[undefined], [[]], [['', '  ']]])(
    'hands back the io it was given and reads nothing when no secret was passed (%p)',
    async (secrets) => {
      const { services, base, secretIo, fileReads, stdinReads, prompts } = harness({ isTTY: false });

      const io = await prepareSecretInput({ secrets, envFiles: ['x.env'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND);

      expect(io).toBe(base);
      expect(fileReads).toEqual([]);
      expect(stdinReads).toEqual([]);
      expect(prompts).toEqual([]);
    },
  );

  it('refuses a secret whose key is a variable of the --dotenv file, naming it and --dotenv and never its value', async () => {
    const value = gluedValue();
    const { services, base, secretIo, stdinReads, prompts } = harness({
      files: { 'staging.env': `${keyEqualsValue('A', value)}\nB=2\n` },
    });

    const refused = prepareSecretInput({ secrets: ['A'], envFiles: ['staging.env'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND);

    await expect(refused).rejects.toThrow(UsageError);
    await expect(refused).rejects.toThrow(secretOverlapError('A', '--dotenv').message);
    await expect(refused).rejects.not.toThrow(value);
    expect(stdinReads).toEqual([]);
    expect(prompts).toEqual([]);
  });

  it('checks the --dotenv file on a terminal too, and reads no stdin there', async () => {
    const { services, base, secretIo, stdinReads } = harness({ isTTY: true, files: { 'staging.env': 'A=1\n' } });

    await expect(
      prepareSecretInput({ secrets: ['A'], envFiles: ['staging.env'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND),
    ).rejects.toThrow(secretOverlapError('A', '--dotenv').message);
    expect(stdinReads).toEqual([]);
  });

  it('refuses a secret whose key is in the dotenv file with an empty value, the same as one with a value', async () => {
    const { services, base, secretIo, stdinReads } = harness({ piped: gluedValue(), files: { 'staging.env': 'A=\nB=2\n' } });

    const refused = prepareSecretInput({ secrets: ['A'], envFiles: ['staging.env'] }, services, {
      secrets: secretIo,
      variables: base,
    }, CREATE_COMMAND);

    await expect(refused).rejects.toThrow(UsageError);
    await expect(refused).rejects.toThrow(secretOverlapError('A', '--dotenv').message);
    expect(stdinReads).toEqual([]);
  });

  it('accepts a dotenv file that does not name the secret key at all, empty entries included', async () => {
    const { services, base, secretIo } = harness({ piped: gluedValue(), files: { 'staging.env': 'OTHER=\nB=2\n' } });

    await expect(
      prepareSecretInput({ secrets: ['A'], envFiles: ['staging.env'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND),
    ).resolves.toBeDefined();
  });

  it('propagates an unreadable --dotenv file', async () => {
    const { services, base, secretIo } = harness();

    await expect(
      prepareSecretInput({ secrets: ['A'], envFiles: ['nope.env'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND),
    ).rejects.toThrow('--dotenv nope.env was not found.');
  });

  it('refuses more than one secret without a terminal before reading the file or stdin', async () => {
    const { services, base, secretIo, stdinReads, fileReads } = harness({ piped: gluedValue() });

    await expect(prepareSecretInput({ secrets: ['A', 'B'], envFiles: ['x.env'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND)).rejects.toThrow(
      SECRETS_WITHOUT_TERMINAL_MESSAGE,
    );
    expect(stdinReads).toEqual([]);
    expect(fileReads).toEqual([]);
  });

  it('refuses a secret next to a bare --var KEY without a terminal before reading stdin', async () => {
    const { services, base, secretIo, stdinReads } = harness({ piped: gluedValue() });

    await expect(prepareSecretInput({ secrets: ['A'], vars: ['TOKEN'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND)).rejects.toThrow(
      '--var TOKEN and --secret A both read standard input',
    );
    expect(stdinReads).toEqual([]);
  });

  it('reads and checks the one piped value without a terminal, and hands it on for the single later read', async () => {
    const value = gluedValue();
    const { services, base, secretIo, stdinReads } = harness({ piped: `${value}\n` });

    const io = await prepareSecretInput({ secrets: ['A'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND);

    expect(stdinReads).toEqual([1]);
    expect(await io.readStdin()).toBe(value);
    expect(await io.readStdin()).toBe(value);
    expect(stdinReads).toEqual([1]);
    expect(io.readFile).toBe(base.readFile);
    expect(io.exists).toBe(base.exists);
  });

  it.each([['an empty pipe', ''], ['a lone newline', '\n']])('refuses %s as the empty-value error', async (_label, piped) => {
    const { services, base, secretIo } = harness({ piped });

    await expect(prepareSecretInput({ secrets: ['A'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND)).rejects.toThrow(
      emptyValueError('A').message,
    );
  });

  it('refuses a piped value with a line break without echoing it', async () => {
    const [first, second] = [gluedValue(), gluedValue()];
    const { services, base, secretIo } = harness({ piped: `${first}\n${second}` });

    const refused = prepareSecretInput({ secrets: ['A'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND);

    await expect(refused).rejects.toThrow('The value for A has a line break.');
    await expect(refused).rejects.not.toThrow(first);
    await expect(refused).rejects.not.toThrow(second);
  });

  it('ends with the timeout error, closing stdin, when nothing arrives', async () => {
    const { services, base, secretIo, closed } = harness({ piped: new Promise<string>(() => undefined) });

    await expect(prepareSecretInput({ secrets: ['A'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND)).rejects.toBeInstanceOf(
      SecretInputTimeoutError,
    );
    expect(closed).toEqual([1]);
  });

  it.each(['launch:env:create', 'launch:projects:create'])(
    'says in the timeout error to pipe the value into the same %s command with --secret <KEY>, not into a secrets command',
    async (command) => {
      const { services, base, secretIo } = harness({ piped: new Promise<string>(() => undefined) });

      const error: unknown = await prepareSecretInput({ secrets: ['A'] }, services, { secrets: secretIo, variables: base }, command).catch(
        (failure: unknown) => failure,
      );

      expect(error).toBeInstanceOf(SecretInputTimeoutError);
      expect((error as Error).message).toContain(`csdx ${command} <same flags> --secret <KEY>`);
      expect((error as Error).message).not.toContain('launch:secrets');
    },
  );

  it('leaves the values to the prompts on a terminal, reading no stdin and asking nothing yet', async () => {
    const { services, base, secretIo, stdinReads, prompts } = harness({ isTTY: true });

    const io = await prepareSecretInput({ secrets: ['A'] }, services, { secrets: secretIo, variables: base }, CREATE_COMMAND);

    expect(io).toBe(base);
    expect(stdinReads).toEqual([]);
    expect(prompts).toEqual([]);
  });
});
