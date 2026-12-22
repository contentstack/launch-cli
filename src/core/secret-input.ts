import { EXIT_RUNTIME } from './constants';
import { LaunchError, UsageError } from './errors';
import { readPipedInput } from './piped-input';

export const STDIN_TIMEOUT_MS = 30_000;

export const CLIENT_EXPOSED_PREFIXES = [
  'NEXT_PUBLIC_',
  'NUXT_PUBLIC_',
  'VITE_',
  'GATSBY_',
  'PUBLIC_',
  'REACT_APP_',
  'NG_APP_',
] as const;

export type StdinContent = 'value' | 'dotenv';

const TIMEOUT_WORDING: Record<StdinContent, { arrived: string; hint: string }> = {
  value: {
    arrived: 'No value arrived',
    hint: 'Pipe the value in, for example: printf \'%s\' "$TOKEN" | csdx launch:variables:set --secret <KEY>',
  },
  dotenv: {
    arrived: 'No dotenv text arrived',
    hint:
      'Pipe KEY=value lines in, for example: printf \'STRIPE_KEY=%s\\n\' "$STRIPE_KEY" | ' +
      'csdx launch:variables:set --secret STRIPE_KEY --dotenv -',
  },
};

export class SecretInputTimeoutError extends LaunchError {
  readonly exitCode = EXIT_RUNTIME;

  constructor(seconds: number, content: StdinContent = 'value', pipeExample?: string) {
    const { arrived, hint: defaultHint } = TIMEOUT_WORDING[content];
    const hint =
      pipeExample === undefined
        ? defaultHint
        : `Pipe the value in, for example: printf '%s' "$TOKEN" | csdx ${pipeExample}`;

    super(
      `${arrived} on standard input within ${seconds} ${seconds === 1 ? 'second' : 'seconds'}, ` +
        `so nothing was changed. ${hint}`,
    );
    this.name = 'SecretInputTimeoutError';
  }
}

export interface SecretValueIo {
  readStdin(onFirstChunk?: () => void): Promise<string>;
  closeStdin(): void;
  stdinTimeoutMs: number;
}

function destroy(stream: { destroy(): unknown }): void {
  stream.destroy();
}

export const DEFAULT_SECRET_IO: SecretValueIo = {
  readStdin: (onFirstChunk) => readPipedInput(process.stdin, onFirstChunk),
  closeStdin: () => destroy(process.stdin),
  stdinTimeoutMs: STDIN_TIMEOUT_MS,
};

const MS_PER_SECOND = 1000;

export function readWithin(
  io: SecretValueIo,
  content: StdinContent = 'value',
  pipeExample?: string,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      io.closeStdin();
      reject(new SecretInputTimeoutError(Math.ceil(io.stdinTimeoutMs / MS_PER_SECOND), content, pipeExample));
    }, io.stdinTimeoutMs);

    io.readStdin(() => clearTimeout(timer)).then(
      (text) => {
        clearTimeout(timer);
        resolve(text);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function clientExposedPrefix(key: string): string | undefined {
  return CLIENT_EXPOSED_PREFIXES.find((prefix) => key.startsWith(prefix));
}

export function clientExposedWarning(key: string): string | undefined {
  const prefix = clientExposedPrefix(key);

  return prefix === undefined
    ? undefined
    : `Warning: ${key} starts with ${prefix}, so its value is inlined into client JavaScript at build time ` +
        'and is readable by anyone who loads the site. Do not keep a credential under this name.';
}

export function emptyValueError(key: string): UsageError {
  return new UsageError(`The value for ${key} is empty. A secret needs a non-empty value; nothing was changed.`);
}
