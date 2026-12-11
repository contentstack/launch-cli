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

function pinnedEnv(name: string, value: string | undefined): () => void {
  const before = process.env[name];

  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }

  return () => {
    if (before === undefined) {
      delete process.env[name];
      return;
    }

    process.env[name] = before;
  };
}

export function colourTerminal(options: { tty: boolean; noColor?: string }): () => void {
  const restores = [
    stdoutReportingTTY(options.tty),
    pinnedEnv('TERM', 'xterm-256color'),
    pinnedEnv('FORCE_COLOR', undefined),
    pinnedEnv('NO_COLOR', options.noColor),
  ];

  return () => restores.reverse().forEach((restore) => restore());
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

function deferred<V>(): { promise: Promise<V>; resolve(value: V): void } {
  let resolve: (value: V) => void = () => undefined;
  const promise = new Promise<V>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

const ENTER = '\r';
const QUIET_MS = 25;

interface Watch {
  output: PassThrough;
  drawn: string[];
  message: Promise<string>;
  waitMs: number;
}

function watchFor({ output, drawn, message, waitMs }: Watch) {
  const timers: NodeJS.Timeout[] = [];
  const stop = (): void => {
    timers.forEach(clearTimeout);
    timers.length = 0;
  };
  const shown = message.then(
    (text) =>
      new Promise<void>((resolve, reject) => {
        const settle = (): void => {
          timers.splice(1).forEach(clearTimeout);
          if (plain(drawn.join('')).includes(text)) {
            timers.push(setTimeout(resolve, QUIET_MS));
          }
        };

        timers.push(
          setTimeout(() => {
            reject(new Error(`the prompt did not draw "${text}" within ${waitMs}ms; drawn so far: ${JSON.stringify(drawn)}`));
          }, waitMs),
        );
        output.on('data', settle);
        settle();
      }),
  );

  return { shown, stop };
}

export async function throughRegistry<T>(
  ask: (ux: UxLike) => Promise<T>,
  typing: string[] = [ENTER],
  waitMs = 2000,
): Promise<RenderedPrompt<T>> {
  const { createPromptModule } = utilitiesLoader()('inquirer') as { createPromptModule(streams: Streams): PromptModule };
  const input = new PassThrough();
  const output = new PassThrough();
  const drawn: string[] = [];
  const asked = deferred<string>();
  output.on('data', (chunk: Buffer) => drawn.push(chunk.toString()));
  const promptModule = createPromptModule({ input, output });
  promptModule.prompts = promptLibrary().prompt.prompts;
  const answering = ask(
    libraryUx(
      () => ({
        prompt: async (question) => {
          asked.resolve(String((question as { message: unknown }).message));
          return promptModule(question);
        },
      }),
      () => undefined,
    ),
  );

  const waiting = watchFor({ output, drawn, message: asked.promise, waitMs });

  try {
    await Promise.race([waiting.shown, answering]);
  } finally {
    waiting.stop();
  }

  const first = drawn.join('');
  typing.forEach((text) => input.write(text));
  const answer = await answering;

  return { answer, first, rest: drawn.join('').slice(first.length) };
}
