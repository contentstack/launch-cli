import { askSecret } from '../core/prompt';
import { DEFAULT_SECRET_IO, STDIN_TIMEOUT_MS, emptyValueError, readWithin } from '../core/secret-input';
import type { SecretValueIo } from '../core/secret-input';
import type { ServiceContext } from '../core/service-context';
import { multilineValueError } from './secret.rules';

export { DEFAULT_SECRET_IO, STDIN_TIMEOUT_MS, readWithin };
export type { SecretValueIo };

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

  const value = (await readWithin(io, 'value', pipeExample)).replace(/\r?\n$/, '');

  if (value.trim() === '') {
    throw emptyValueError(key);
  }

  if (/[\r\n]/.test(value)) {
    throw multilineValueError(key);
  }

  return value;
}
