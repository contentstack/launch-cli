import type { TableColumn } from './render';
import { isRecord } from './values';

export const REDACTED = '••••••';

export function redactedColumn<T>(header: string): TableColumn<T> {
  return { header, value: () => REDACTED };
}

export function withEveryString(value: unknown, rewrite: (text: string) => string): unknown {
  if (typeof value === 'string') {
    return rewrite(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => withEveryString(item, rewrite));
  }

  return isRecord(value)
    ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, withEveryString(item, rewrite)]))
    : value;
}
