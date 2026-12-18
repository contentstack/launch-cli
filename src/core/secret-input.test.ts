import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';

import { UsageError } from './errors';
import type { SecretValueIo } from './secret-input';
import {
  CLIENT_EXPOSED_PREFIXES,
  DEFAULT_SECRET_IO,
  STDIN_TIMEOUT_MS,
  SecretInputTimeoutError,
  clientExposedPrefix,
  clientExposedWarning,
  emptyValueError,
  readWithin,
} from './secret-input';

function ioOf(read: (onData?: () => void) => Promise<string>, stdinTimeoutMs = 1000) {
  const closed: string[] = [];
  const io: SecretValueIo = {
    readStdin: read,
    closeStdin: () => {
      closed.push('closed');
    },
    stdinTimeoutMs,
  };

  return { io, closed };
}

describe('readWithin', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('answers with what was read and leaves no timer running', async () => {
    const { io, closed } = ioOf(async () => 'abc');

    await expect(readWithin(io)).resolves.toBe('abc');
    expect(jest.getTimerCount()).toBe(0);
    expect(closed).toEqual([]);
  });

  it('propagates a read failure and leaves no timer running', async () => {
    const failure = new Error('stdin broke');
    const { io, closed } = ioOf(async () => Promise.reject(failure));

    await expect(readWithin(io)).rejects.toBe(failure);
    expect(jest.getTimerCount()).toBe(0);
    expect(closed).toEqual([]);
  });

  it('ends with a timeout error at exactly the limit, not a millisecond before, and closes stdin', async () => {
    const { io, closed } = ioOf(() => new Promise<string>(() => undefined), 2500);
    const outcome = readWithin(io).catch((error: unknown) => error);
    let settled = false;
    void outcome.then(() => {
      settled = true;
    });

    await jest.advanceTimersByTimeAsync(2499);
    expect(settled).toBe(false);
    expect(closed).toEqual([]);

    await jest.advanceTimersByTimeAsync(1);
    const error = await outcome;

    expect(error).toBeInstanceOf(SecretInputTimeoutError);
    expect((error as Error).message).toContain('within 3 seconds');
    expect(closed).toEqual(['closed']);
  });

  it('stops the timer on the first chunk, so a producer that writes the value and keeps the pipe open is not cut off', async () => {
    let finish: (text: string) => void = () => undefined;
    const { io, closed } = ioOf(
      (onData) =>
        new Promise<string>((resolve) => {
          onData?.();
          finish = resolve;
        }),
      2500,
    );
    const outcome = readWithin(io);

    await jest.advanceTimersByTimeAsync(60_000);
    finish('abc');

    await expect(outcome).resolves.toBe('abc');
    expect(closed).toEqual([]);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('keeps the timer running until the first chunk arrives', async () => {
    let firstChunk: () => void = () => undefined;
    const { io, closed } = ioOf(
      (onData) =>
        new Promise<string>(() => {
          firstChunk = () => onData?.();
        }),
      2500,
    );

    readWithin(io).catch(() => undefined);
    await jest.advanceTimersByTimeAsync(2499);
    expect(jest.getTimerCount()).toBe(1);
    firstChunk();
    await jest.advanceTimersByTimeAsync(10_000);

    expect(jest.getTimerCount()).toBe(0);
    expect(closed).toEqual([]);
  });

  it('names one second in the singular when the limit is one', async () => {
    const { io } = ioOf(() => new Promise<string>(() => undefined), 1000);
    const outcome = readWithin(io).catch((error: unknown) => error);

    await jest.advanceTimersByTimeAsync(1000);

    expect(((await outcome) as Error).message).toContain('within 1 second,');
  });

  it('words the timeout for a dotenv stream when told the stream is a dotenv', async () => {
    const { io } = ioOf(() => new Promise<string>(() => undefined), 1000);
    const outcome = readWithin(io, 'dotenv').catch((error: unknown) => error);

    await jest.advanceTimersByTimeAsync(1000);

    expect(await outcome).toEqual(new SecretInputTimeoutError(1, 'dotenv'));
    expect(((await outcome) as Error).message).toContain('No dotenv text arrived');
  });

  it('ignores a read that fails after the timeout has already ended it', async () => {
    let fail: (error: Error) => void = () => undefined;
    const { io } = ioOf(
      () =>
        new Promise<string>((_resolve, reject) => {
          fail = reject;
        }),
      10,
    );
    const outcome = readWithin(io).catch((error: unknown) => error);

    await jest.advanceTimersByTimeAsync(10);
    fail(new Error('premature close'));
    await Promise.resolve();

    expect(await outcome).toBeInstanceOf(SecretInputTimeoutError);
  });
});

describe('DEFAULT_SECRET_IO', () => {
  it('waits 30 seconds for standard input', () => {
    expect(STDIN_TIMEOUT_MS).toBe(30_000);
    expect(DEFAULT_SECRET_IO.stdinTimeoutMs).toBe(STDIN_TIMEOUT_MS);
  });

  it('reads the piped stream of the process', async () => {
    const value = randomUUID();
    const stream = Readable.from([`${value}\n`]);
    const original = Object.getOwnPropertyDescriptor(process, 'stdin');

    Object.defineProperty(process, 'stdin', { value: stream, configurable: true });

    try {
      await expect(DEFAULT_SECRET_IO.readStdin()).resolves.toBe(`${value}\n`);
    } finally {
      Object.defineProperty(process, 'stdin', original as PropertyDescriptor);
    }
  });

  it('closes the stream of the process by destroying it', () => {
    const destroyed: string[] = [];
    const original = Object.getOwnPropertyDescriptor(process, 'stdin');
    const stream = { destroy: () => destroyed.push('destroyed') };

    Object.defineProperty(process, 'stdin', { value: stream, configurable: true });

    try {
      DEFAULT_SECRET_IO.closeStdin();
    } finally {
      Object.defineProperty(process, 'stdin', original as PropertyDescriptor);
    }

    expect(destroyed).toEqual(['destroyed']);
  });
});

describe('CLIENT_EXPOSED_PREFIXES', () => {
  it('lists the public prefixes, in order', () => {
    expect([...CLIENT_EXPOSED_PREFIXES]).toEqual([
      'NEXT_PUBLIC_',
      'NUXT_PUBLIC_',
      'VITE_',
      'GATSBY_',
      'PUBLIC_',
      'REACT_APP_',
      'NG_APP_',
    ]);
  });
});

describe('clientExposedPrefix', () => {
  it.each(CLIENT_EXPOSED_PREFIXES.map((prefix) => [prefix]))('finds %s at the start of a key', (prefix) => {
    expect(clientExposedPrefix(`${prefix}TOKEN`)).toBe(prefix);
    expect(clientExposedPrefix(prefix)).toBe(prefix);
  });

  it.each([
    ['API_TOKEN'],
    ['MY_NEXT_PUBLIC_X'],
    ['NEXT_PUBLIC'],
    ['next_public_x'],
    ['VITE'],
    ['XPUBLIC_X'],
    ['MY_REACT_APP_X'],
    ['REACT_APP'],
    ['NG_APP'],
    [''],
  ])('finds none in %p', (key) => {
    expect(clientExposedPrefix(key)).toBeUndefined();
  });
});

describe('clientExposedWarning', () => {
  it.each(CLIENT_EXPOSED_PREFIXES.map((prefix) => [prefix]))(
    'names the key and the prefix and says the value is inlined into client JavaScript at build time for %s',
    (prefix) => {
      const key = `${prefix}ANALYTICS`;

      expect(clientExposedWarning(key)).toBe(
        `Warning: ${key} starts with ${prefix}, so its value is inlined into client JavaScript at build time ` +
          'and is readable by anyone who loads the site. Do not keep a credential under this name.',
      );
    },
  );

  it.each([['API_TOKEN'], ['MY_NEXT_PUBLIC_X']])('is undefined for %s', (key) => {
    expect(clientExposedWarning(key)).toBeUndefined();
  });
});

describe('emptyValueError', () => {
  it('is a usage error that names the key and says nothing was changed', () => {
    const error = emptyValueError('API_TOKEN');

    expect(error).toBeInstanceOf(UsageError);
    expect(error.exitCode).toBe(2);
    expect(error.message).toBe(
      'The value for API_TOKEN is empty. A secret needs a non-empty value; nothing was changed.',
    );
  });
});
