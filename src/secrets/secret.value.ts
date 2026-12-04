import { readPipedInput } from '../core/piped-input';
import { askSecret } from '../core/prompt';
import type { ServiceContext } from '../core/service-context';
import { emptyValueError, multilineValueError } from './secret.rules';
import { SecretInputTimeoutError } from './secrets.errors';

export const STDIN_TIMEOUT_MS = 30_000;

export interface SecretValueIo {
  readStdin(): Promise<string>;
  closeStdin(): void;
  stdinTimeoutMs: number;
}

function destroy(stream: { destroy(): unknown }): void {
  stream.destroy();
}

export const DEFAULT_SECRET_IO: SecretValueIo = {
  readStdin: () => readPipedInput(),
  closeStdin: () => destroy(process.stdin),
  stdinTimeoutMs: STDIN_TIMEOUT_MS,
};

const MS_PER_SECOND = 1000;

export function readWithin(io: SecretValueIo, pipeExample?: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      io.closeStdin();
      reject(new SecretInputTimeoutError(Math.ceil(io.stdinTimeoutMs / MS_PER_SECOND), pipeExample));
    }, io.stdinTimeoutMs);

    io.readStdin().then(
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

export async function readSecretValue(
  key: string,
  services: ServiceContext,
  io: SecretValueIo,
  prompt = `Value for ${key}`,
  pipeExample?: string,
): Promise<string> {
  if (services.isTTY) {
    return askSecret(services.ux, prompt);
  }

  const value = (await readWithin(io, pipeExample)).replace(/\r?\n$/, '');

  if (value.trim() === '') {
    throw emptyValueError(key);
  }

  if (/[\r\n]/.test(value)) {
    throw multilineValueError(key);
  }

  return value;
}
