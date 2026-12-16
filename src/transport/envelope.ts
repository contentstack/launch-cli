import { isRecord } from '../core/values';
import { LaunchApiError } from './errors';

export const MALFORMED_CODE = 'launch.RESPONSE.MALFORMED';

export const UNEXPECTED_RESPONSE_MESSAGE =
  'Launch returned an unexpected response. Try again; if it keeps happening, update the CLI or contact support.';

export function malformed(detail: string): LaunchApiError {
  return new LaunchApiError(200, [{ code: MALFORMED_CODE, message: detail }], {
    [MALFORMED_CODE]: UNEXPECTED_RESPONSE_MESSAGE,
  });
}

export function hasUid<T extends { uid?: unknown }>(entity: T): entity is T & { uid: string } {
  return typeof entity.uid === 'string' && entity.uid.trim() !== '';
}

function withArticle(noun: string): string {
  return `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;
}

export function unwrap<T>(response: unknown, member: string, subject: string): T {
  if (!isRecord(response) || !isRecord(response[member])) {
    throw malformed(`Unexpected response: ${withArticle(subject)} without ${withArticle(member)}.`);
  }

  return response[member] as T;
}

export function assertArray(response: unknown, member: string, subject: string): void {
  if (!isRecord(response) || !Array.isArray(response[member])) {
    throw malformed(`Unexpected response: ${withArticle(subject)} without ${withArticle(member)} array.`);
  }
}

export function assertPage(response: unknown, member: string, subject: string): void {
  assertArray(response, member, subject);

  if (!isRecord((response as Record<string, unknown>).pagination)) {
    throw malformed(`Unexpected response: ${withArticle(subject)} without a pagination block.`);
  }
}
