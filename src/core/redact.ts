import type { TableColumn } from './render';

export const REDACTED = '••••••';

export function redactedColumn<T>(header: string): TableColumn<T> {
  return { header, value: () => REDACTED };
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
