import { UsageError } from '../core/errors';

export interface Assignment {
  key: string;
  value: string | undefined;
}

function separatorIndex(token: string): number {
  const separators = [token.indexOf('='), token.indexOf(':')].filter((index) => index !== -1);

  return separators.length === 0 ? -1 : Math.min(...separators);
}

export function keyOfAssignment(token: string): string {
  const at = separatorIndex(token);

  return (at === -1 ? token : token.slice(0, at)).trim();
}

export function parseAssignment(token: string): Assignment {
  const at = separatorIndex(token);
  const key = keyOfAssignment(token);

  if (key === '') {
    throw new UsageError('A variable is missing its key. Use <KEY>=<value>.');
  }

  if (at === -1) {
    return { key, value: undefined };
  }

  const value = token.slice(at + 1);

  if (value.trim() === '') {
    throw new UsageError(
      `${key} has an empty value. Pass ${key}=<value>, or remove "=" to enter the value in the terminal.`,
    );
  }

  return { key, value };
}

const QUOTES = ['"', "'"];

export function splitLine(line: string): string[] {
  const tokens: string[] = [];
  let current: string | undefined;
  let quote: string | undefined;

  for (let at = 0; at < line.length; at += 1) {
    const char = line[at];

    if (quote !== undefined) {
      if (char === quote) {
        quote = undefined;
      } else {
        current += char;
      }
    } else if (QUOTES.includes(char)) {
      quote = char;
      current ??= '';
    } else if (/\s/.test(char)) {
      if (current !== undefined) {
        tokens.push(current);
        current = undefined;
      }
    } else {
      current = (current ?? '') + char;
    }
  }

  if (quote !== undefined) {
    throw new UsageError('The line has an opening quote with no closing quote.');
  }

  return current === undefined ? tokens : [...tokens, current];
}
