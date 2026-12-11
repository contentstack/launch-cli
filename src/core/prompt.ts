import { WriteStream } from 'node:tty';

import type { ApiSurface } from '../resources';
import { CancelledError, MissingInputError } from './errors';
import type { ServiceContext } from './service-context';
import { styled } from './style';

export interface UxLike {
  print(message: string): void;
  inquire<T>(payload: unknown): Promise<T>;
}

export interface PromptDeps {
  api: ApiSurface;
  ux: UxLike;
}

export interface Choice {
  name: string;
  value: string;
}

export function answered(value: unknown): string {
  if (value === undefined || value === null || value === '') {
    throw new CancelledError();
  }

  return String(value);
}

export function checkLength(label: string, value: string, max: number): true | string {
  const length = value.trim().length;

  return length > max ? `${label} is too long. Enter ${max} characters or fewer.` : true;
}

/**
 * A `max` is checked inside the prompt, the way projects:update checks its fields, so a value that is
 * too long is answered again on the spot rather than failing the command after the upload.
 */
export async function askText(
  ux: UxLike,
  message: string,
  initial?: string,
  max?: number,
  emptyMessage = `${message} can't be empty.`,
): Promise<string> {
  const validate = (value: string): true | string => {
    if (value.trim() === '') {
      return emptyMessage;
    }

    return max === undefined ? true : checkLength(message, value, max);
  };

  return answered(
    await ux.inquire<string | undefined>({ type: 'input', name: 'value', message, default: initial, validate }),
  ).trim();
}

export async function askSecret(ux: UxLike, message: string): Promise<string> {
  const validate = (value: string): true | string => (value.trim() === '' ? `${message} can't be empty.` : true);

  return answered(
    await ux.inquire<string | undefined>({ type: 'password', name: 'value', message, mask: '*', validate }),
  );
}

export async function askOptionalText(
  ux: UxLike,
  message: string,
  initial?: string,
  max?: number,
): Promise<string | undefined> {
  const limit = max === undefined ? {} : { validate: (value: string) => checkLength(message, value, max) };
  const answer = await ux.inquire<string | undefined>({
    type: 'input',
    name: 'value',
    message,
    default: initial,
    ...limit,
  });
  const text = typeof answer === 'string' ? answer.trim() : '';

  return text === '' ? undefined : text;
}

export const PROMPT_PAGE_SIZE = 7;

export const MORE_CHOICES_HINT = '(Use ↑/↓ to see more options)';

function colourWanted(): boolean {
  return Boolean(process.stdout.isTTY) && WriteStream.prototype.hasColors(process.env);
}

interface Scrolling {
  choices: Choice[];
  loop: false;
  pageSize: number;
  theme?: { style: { description(text: string): string } };
}

function scrolling(choices: Choice[]): Scrolling {
  const page = { loop: false as const, pageSize: Math.min(choices.length, PROMPT_PAGE_SIZE) };

  if (choices.length <= PROMPT_PAGE_SIZE) {
    return { choices, ...page };
  }

  return {
    choices: choices.map((choice) => ({ ...choice, description: MORE_CHOICES_HINT })),
    ...page,
    theme: { style: { description: (text) => styled(text, 'dim', colourWanted()) } },
  };
}

export async function askOption(ux: UxLike, message: string, choices: Choice[], initial?: string): Promise<string> {
  return answered(
    await ux.inquire<string | undefined>({
      type: 'list',
      name: 'value',
      message,
      default: initial,
      ...scrolling(choices),
    }),
  );
}

export async function askChoices(
  ux: UxLike,
  message: string,
  choices: Choice[],
  options: { requireOne?: boolean } = {},
): Promise<string[]> {
  const validate = (picked: unknown): true | string =>
    options.requireOne === false || (Array.isArray(picked) && picked.length > 0)
      ? true
      : 'Select at least one with <space>, then press <enter>.';
  const answer = await ux.inquire<unknown>({
    type: 'checkbox',
    name: 'value',
    message,
    ...scrolling(choices),
    validate,
  });

  return Array.isArray(answer) ? answer.map(String) : [];
}

export interface TruncatedList {
  plural: string;
  singular: string;
  flag: string;
}

export function noteTruncation(ux: UxLike, count: number | undefined, shown: number, list: TruncatedList): void {
  if (typeof count === 'number' && count > shown) {
    ux.print(
      `Showing the first ${shown} of ${count} ${list.plural}. To reach any other ${list.singular}, use ${list.flag}.`,
    );
  }
}

export const CREATE_PROMPT_REMEDIES = { config: false };

export async function needInput<T extends string | undefined>(
  services: ServiceContext,
  flag: string,
  supplied: string | undefined,
  ask: () => Promise<T>,
): Promise<string | T> {
  if (supplied !== undefined) {
    return supplied;
  }

  if (!services.isTTY) {
    throw new MissingInputError(flag, CREATE_PROMPT_REMEDIES);
  }

  return ask();
}
