import { UsageError } from '../core/errors';

export function invalidKeyError(key: string): UsageError {
  return new UsageError(
    `"${key}" cannot be used as a secret key: "." and ".." are path segments, not names. Nothing was changed.`,
  );
}

export function assertSecretKey(key: string): void {
  if (key === '.' || key === '..') {
    throw invalidKeyError(key);
  }
}
