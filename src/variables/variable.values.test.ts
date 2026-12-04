import { CancelledError, UsageError } from '../core/errors';
import type { UxLike } from '../core/prompt';
import type { ServiceContext } from '../core/service-context';
import { emptyValueError, SECRETS_WITHOUT_TERMINAL_MESSAGE } from '../secrets/secret.rules';
import { gluedValue } from '../../test/support/glued-value';
import { completeSecrets, completeValues, pipedSecrets } from './variable.values';

function fakes(answers: string[] = [], stdin = '') {
  const prompts: { message: string; type: string }[] = [];
  const stdinReads: number[] = [];
  const queue = [...answers];
  const ux: UxLike = {
    print: () => undefined,
    inquire: (async (payload: { message: string; type: string }) => {
      prompts.push({ message: payload.message, type: payload.type });
      return queue.shift();
    }) as UxLike['inquire'],
  };

  return {
    prompts,
    stdinReads,
    deps: (isTTY: boolean) => ({
      services: { isTTY, ux } as unknown as ServiceContext,
      readStdin: async () => {
        stdinReads.push(1);
        return stdin;
      },
    }),
  };
}

describe('variable values', () => {
  it('passes every assignment that already has a value through without prompting or reading stdin', async () => {
    const { deps, prompts, stdinReads } = fakes();

    const completed = await completeValues([{ key: 'A', value: '1' }, { key: 'B', value: 'x y' }], deps(true));

    expect(completed).toEqual([{ key: 'A', value: '1' }, { key: 'B', value: 'x y' }]);
    expect(prompts).toEqual([]);
    expect(stdinReads).toEqual([]);
  });

  it('asks one hidden prompt for a lone bare key on a terminal, with no counter', async () => {
    const { deps, prompts } = fakes(['s3cret']);

    const completed = await completeValues([{ key: 'API_KEY', value: undefined }], deps(true));

    expect(completed).toEqual([{ key: 'API_KEY', value: 's3cret' }]);
    expect(prompts).toEqual([{ message: 'Value for API_KEY', type: 'password' }]);
  });

  it('asks in the order the keys were given with an n/m counter when there are several, skipping those with values', async () => {
    const { deps, prompts } = fakes(['one', 'two']);

    const completed = await completeValues(
      [{ key: 'A', value: undefined }, { key: 'B', value: 'given' }, { key: 'C', value: undefined }],
      deps(true),
    );

    expect(completed).toEqual([
      { key: 'A', value: 'one' },
      { key: 'B', value: 'given' },
      { key: 'C', value: 'two' },
    ]);
    expect(prompts.map((prompt) => prompt.message)).toEqual(['Value for A (1/2)', 'Value for C (2/2)']);
  });

  it.each([['  tok \n', '  tok '], ['tok\r\n', 'tok'], ['tok', 'tok']])(
    'keeps the whitespace of a piped value apart from its final line break (%p)',
    async (piped, expected) => {
      const { deps } = fakes([], piped);

      expect(await completeValues([{ key: 'API_KEY', value: undefined }], deps(false))).toEqual([
        { key: 'API_KEY', value: expected },
      ]);
    },
  );

  it('reads a lone bare key from stdin without a terminal and drops only the trailing newline', async () => {
    const { deps, prompts, stdinReads } = fakes([], 'piped-value\n');

    const completed = await completeValues([{ key: 'API_KEY', value: undefined }], deps(false));

    expect(completed).toEqual([{ key: 'API_KEY', value: 'piped-value' }]);
    expect(stdinReads).toHaveLength(1);
    expect(prompts).toEqual([]);
  });

  it('exits as a usage error naming --dotenv <path> for two bare keys without a terminal, reading nothing', async () => {
    const { deps, prompts, stdinReads } = fakes([], 'ignored');
    const bare = [{ key: 'A', value: undefined }, { key: 'B', value: undefined }];

    await expect(completeValues(bare, deps(false))).rejects.toThrow(UsageError);
    await expect(completeValues(bare, deps(false))).rejects.toThrow(
      '2 variables have no value, and only one value can be piped in. ' +
        'Pass the others as --var <KEY>=<value>, or use --dotenv <path>.',
    );
    expect(stdinReads).toEqual([]);
    expect(prompts).toEqual([]);
  });

  it.each([[''], ['\n'], ['   \n']])('refuses an empty stdin value and names the key (%p)', async (stdin) => {
    const { deps } = fakes([], stdin);

    await expect(completeValues([{ key: 'API_KEY', value: undefined }], deps(false))).rejects.toThrow(UsageError);
    await expect(completeValues([{ key: 'API_KEY', value: undefined }], deps(false))).rejects.toThrow(
      'No value for API_KEY was piped in. Pipe the value into --var API_KEY.',
    );
  });

  it('propagates a cancelled prompt and a failed stdin read', async () => {
    const { deps } = fakes([undefined as unknown as string]);

    await expect(completeValues([{ key: 'A', value: undefined }], deps(true))).rejects.toThrow(CancelledError);

    const failure = new Error('stdin closed');

    await expect(
      completeValues([{ key: 'A', value: undefined }], {
        services: fakes().deps(false).services,
        readStdin: async () => Promise.reject(failure),
      }),
    ).rejects.toBe(failure);
  });

  it('never puts a typed value in an error or a prompt message', async () => {
    const { deps, prompts } = fakes(['never-printed-value']);

    await completeValues([{ key: 'A', value: undefined }], deps(true));

    expect(JSON.stringify(prompts)).not.toContain('never-printed-value');
  });
});

describe('secret values', () => {
  it('asks a masked prompt per key in the order given, with an n/m counter, and reads no stdin on a terminal', async () => {
    const [first, second] = [gluedValue(), gluedValue()];
    const { deps, prompts, stdinReads } = fakes([first, second]);

    const completed = await completeSecrets(['A', 'B'], deps(true));

    expect(completed).toEqual([
      { key: 'A', value: first },
      { key: 'B', value: second },
    ]);
    expect(prompts).toEqual([
      { message: 'Value for A (1/2)', type: 'password' },
      { message: 'Value for B (2/2)', type: 'password' },
    ]);
    expect(stdinReads).toEqual([]);
  });

  it('asks a lone key with no counter', async () => {
    const value = gluedValue();
    const { deps, prompts } = fakes([value]);

    expect(await completeSecrets(['A'], deps(true))).toEqual([{ key: 'A', value }]);
    expect(prompts).toEqual([{ message: 'Value for A', type: 'password' }]);
  });

  it('reads the one piped value, drops its final line break and asks nothing, without a terminal', async () => {
    const value = gluedValue();
    const { deps, prompts, stdinReads } = fakes([], `${value}\n`);

    expect(await completeSecrets(['A'], deps(false))).toEqual([{ key: 'A', value }]);
    expect(prompts).toEqual([]);
    expect(stdinReads).toEqual([1]);
  });

  it('does nothing for no keys', async () => {
    const { deps, prompts, stdinReads } = fakes();

    expect(await completeSecrets([], deps(false))).toEqual([]);
    expect(prompts).toEqual([]);
    expect(stdinReads).toEqual([]);
  });

  it('refuses a piped empty value as the empty-value usage error for that key', async () => {
    const { deps } = fakes([], '\n');

    await expect(completeSecrets(['A'], deps(false))).rejects.toThrow(emptyValueError('A').message);
  });

  it('refuses more than one secret without a terminal before reading stdin', async () => {
    const { deps, prompts, stdinReads } = fakes([], gluedValue());

    await expect(completeSecrets(['A', 'B'], deps(false))).rejects.toThrow(SECRETS_WITHOUT_TERMINAL_MESSAGE);
    expect(prompts).toEqual([]);
    expect(stdinReads).toEqual([]);
  });

  it('refuses a secret next to a bare --var KEY without a terminal, naming both, before reading stdin', async () => {
    const { deps, stdinReads } = fakes([], gluedValue());
    const refused = completeSecrets(['A'], deps(false), [{ key: 'TOKEN', value: undefined }]);

    await expect(refused).rejects.toThrow(UsageError);
    await expect(refused).rejects.toThrow(
      '--var TOKEN and --secret A both read standard input, and only one value can be piped in. ' +
        'Give TOKEN a value as --var TOKEN=<value> or in a --dotenv file, or run on a terminal.',
    );
    expect(stdinReads).toEqual([]);
  });

  it('accepts a secret next to a --var that has a value without a terminal', async () => {
    const value = gluedValue();
    const { deps } = fakes([], value);

    expect(await completeSecrets(['A'], deps(false), [{ key: 'TOKEN', value: 'x' }])).toEqual([{ key: 'A', value }]);
  });

  it('accepts a secret next to a bare --var KEY on a terminal, where both are asked', async () => {
    const value = gluedValue();
    const { deps } = fakes([value]);

    expect(await completeSecrets(['A'], deps(true), [{ key: 'TOKEN', value: undefined }])).toEqual([
      { key: 'A', value },
    ]);
  });

  it('propagates a cancelled prompt', async () => {
    const { deps } = fakes([undefined as unknown as string]);

    await expect(completeSecrets(['A'], deps(true))).rejects.toThrow(CancelledError);
  });
});

describe('pipedSecrets', () => {
  it.each([
    [true, ['A'], false],
    [true, ['A', 'B'], false],
    [false, [], false],
    [false, ['A'], true],
  ])('on a terminal %p with keys %p says the values are piped: %p', (isTTY, keys, expected) => {
    const { deps } = fakes();

    expect(pipedSecrets(keys, [], deps(isTTY).services)).toBe(expected);
  });

  it('refuses more than one secret without a terminal', () => {
    const { deps } = fakes();

    expect(() => pipedSecrets(['A', 'B'], [], deps(false).services)).toThrow(SECRETS_WITHOUT_TERMINAL_MESSAGE);
  });

  it('refuses a secret next to a bare --var without a terminal, and only then', () => {
    const { deps } = fakes();
    const bare = [{ key: 'TOKEN', value: undefined }];

    expect(() => pipedSecrets(['A'], bare, deps(false).services)).toThrow('--var TOKEN and --secret A both read');
    expect(() => pipedSecrets([], bare, deps(false).services)).not.toThrow();
    expect(() => pipedSecrets(['A'], bare, deps(true).services)).not.toThrow();
  });
});
