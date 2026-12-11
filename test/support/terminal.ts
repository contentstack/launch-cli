import { PassThrough } from 'node:stream';

import type { UxLike } from '../../src/core/prompt';
import { promptLibrary, utilitiesLoader } from '../../src/core/search-list';
import { libraryUx, terminalUx } from '../../src/core/terminal-ux';

type Stream = NodeJS.ReadStream | NodeJS.WriteStream;

function pinned(stream: Stream, property: 'isTTY' | 'columns', value: unknown): () => void {
  const descriptor = Object.getOwnPropertyDescriptor(stream, property);

  Object.defineProperty(stream, property, { value, configurable: true, writable: true });

  return () => {
    if (descriptor === undefined) {
      delete (stream as unknown as Record<string, unknown>)[property];
      return;
    }

    Object.defineProperty(stream, property, descriptor);
  };
}

export function stdinReportingTTY(isTTY: boolean | undefined): () => void {
  return pinned(process.stdin, 'isTTY', isTTY);
}

export function stdoutReportingTTY(isTTY: boolean | undefined): () => void {
  return pinned(process.stdout, 'isTTY', isTTY);
}

export function stdoutOfWidth(columns: number | undefined): () => void {
  return pinned(process.stdout, 'columns', columns);
}

export function pretendTerminal(): () => void {
  return stdinReportingTTY(true);
}

export async function onTerminal<T>(run: () => Promise<T>): Promise<T> {
  const restore = pretendTerminal();

  try {
    return await run();
  } finally {
    restore();
  }
}

export const CTRL_C = Symbol('Ctrl-C');

export interface AnsweredPrompts {
  messages: string[];
  payloads: Record<string, unknown>[];
}

export type PromptHandler = (payload: Record<string, unknown>) => unknown;

export function stubPrompts(answer: PromptHandler): jest.SpyInstance {
  return jest
    .spyOn(terminalUx, 'inquire')
    .mockImplementation(async (payload: unknown) => answer(payload as Record<string, unknown>) as never);
}

export function ctrlC(): Error {
  return Object.assign(new Error('User force closed the prompt with SIGINT'), { name: 'ExitPromptError' });
}

export function ctrlCAtSearchList(): Error {
  setImmediate(() => process.emit('SIGINT'));

  return Object.assign(new Error('Prompt was aborted'), { name: 'AbortPromptError' });
}

export function answerPrompts(answers: Record<string, unknown>): AnsweredPrompts {
  const recorded: AnsweredPrompts = { messages: [], payloads: [] };

  stubPrompts((payload) => {
    const message = String(payload.message);
    recorded.messages.push(message);
    recorded.payloads.push(payload);

    if (!(message in answers)) {
      throw new Error(`Unexpected prompt: ${message}`);
    }

    if (answers[message] === CTRL_C) {
      throw payload.type === 'search-list' ? ctrlCAtSearchList() : ctrlC();
    }

    return answers[message];
  });

  return recorded;
}

export interface RenderedPrompt<T> {
  answer: T;
  first: string;
  rest: string;
}

const ESCAPE = String.fromCharCode(27);
const TERMINAL_CODES = new RegExp(`${ESCAPE}\\[[0-9;?]*[A-Za-z]`, 'g');

export function plain(frame: string): string {
  return frame.replace(TERMINAL_CODES, '');
}

interface Streams {
  input: PassThrough;
  output: PassThrough;
}

interface PromptModule {
  (question: unknown): Promise<Record<string, unknown>>;
  prompts: unknown;
}

const ENTER = '\r';

export async function throughRegistry<T>(
  ask: (ux: UxLike) => Promise<T>,
  typing: string[] = [ENTER],
): Promise<RenderedPrompt<T>> {
  const { createPromptModule } = utilitiesLoader()('inquirer') as { createPromptModule(streams: Streams): PromptModule };
  const input = new PassThrough();
  const output = new PassThrough();
  const drawn: string[] = [];
  const firstDrawn = new Promise<void>((resolve) => output.once('data', () => resolve()));
  output.on('data', (chunk: Buffer) => drawn.push(chunk.toString()));
  const module = createPromptModule({ input, output });
  module.prompts = promptLibrary().prompt.prompts;
  const answering = ask(libraryUx(() => ({ prompt: async (question) => module(question) }), () => undefined));

  await Promise.race([firstDrawn, answering]);
  await new Promise((resolve) => setImmediate(resolve));
  const first = drawn.join('');
  typing.forEach((text) => input.write(text));
  const answer = await answering;

  return { answer, first, rest: drawn.join('').slice(first.length) };
}
