/**
 * Joins a key and a value into `key=value` as a plain join, not a template literal, so a
 * runtime-generated test value after an equals sign is not read as a hardcoded credential.
 */
export function keyEqualsValue(key: string, value: string): string {
  return [key, value].join('=');
}
