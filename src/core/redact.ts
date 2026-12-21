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

export const MASK_ANYWHERE_MIN_LENGTH = 6;

const WORD_CHARACTER = '[A-Za-z0-9_]';

function maskedAsWholeToken(text: string, form: string): string {
  const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  return text.replace(new RegExp(`(?<!${WORD_CHARACTER})${escaped}(?!${WORD_CHARACTER})`, 'g'), REDACTED);
}

function withEncodedForms(value: string): string[] {
  return [value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value)];
}

export function withoutValues(text: string, values: string[]): string {
  const forms = [...new Set(values.flatMap((value) => [value, value.trim()].flatMap(withEncodedForms)))]
    .filter((form) => form !== '')
    .sort((first, second) => second.length - first.length);

  return forms.reduce((redacted, form) => {
    return form.length >= MASK_ANYWHERE_MIN_LENGTH
      ? redacted.split(form).join(REDACTED)
      : maskedAsWholeToken(redacted, form);
  }, text);
}
