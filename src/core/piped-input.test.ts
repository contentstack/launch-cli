import { Readable } from 'node:stream';

import { readPipedInput } from './piped-input';

describe('readPipedInput', () => {
  it('reads every chunk piped in, in order, as text', async () => {
    await expect(readPipedInput(Readable.from(['ab', Buffer.from('cd'), 'e\n']))).resolves.toBe('abcde\n');
  });

  it('reads nothing as an empty string', async () => {
    await expect(readPipedInput(Readable.from([]))).resolves.toBe('');
  });

  it('tells the listener once, as soon as the first chunk arrives and before the next one is asked for', async () => {
    const log: string[] = [];
    async function* chunks(): AsyncGenerator<string> {
      log.push('produce ab');
      yield 'ab';
      log.push('produce cd');
      yield 'cd';
    }

    const text = await readPipedInput(chunks(), () => log.push('first chunk'));

    expect(text).toBe('abcd');
    expect(log).toEqual(['produce ab', 'first chunk', 'produce cd']);
  });

  it('never calls the listener when nothing is piped in', async () => {
    const listener = jest.fn();

    await readPipedInput(Readable.from([]), listener);

    expect(listener).not.toHaveBeenCalled();
  });
});
