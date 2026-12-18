import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { pathToRegexp } from 'path-to-regexp';

import { LaunchJsonError } from '../function.errors';
import type { JsonRecord, JsonValue } from './launch-json-schema';
import { describeSchemaFailure, isRecord } from './launch-json-schema';

export const LAUNCH_JSON_FILE_NAME = 'launch.json';
export const LAUNCH_JSON_MAX_BYTES = 5 * 1024 * 1024;
export const DEFAULT_REDIRECT_STATUS_CODE = 308;

const READ_FAILURE = 'Error while opening and reading launch.json';
const PARSE_FAILURE = 'Error while parsing launch.json data';

const GO_WHITESPACE = new Set(
  '\t\n\v\f\r \u0085\u00A0\u1680\u2028\u2029\u202F\u205F\u3000' +
    '\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A',
);

function trimSpaceLikeGo(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && GO_WHITESPACE.has(text[start])) {
    start += 1;
  }
  while (end > start && GO_WHITESPACE.has(text[end - 1])) {
    end -= 1;
  }
  return text.slice(start, end);
}

type Shape = 'string' | 'integer' | 'map' | { fields: Record<string, Shape> } | { items: Shape };

const PAYLOAD_TRANSFORM_SHAPE: Shape = { fields: { headers: 'map' } };

const LAUNCH_JSON_SHAPE: Shape = {
  fields: {
    redirects: {
      items: {
        fields: { source: 'string', destination: 'string', statusCode: 'integer', response: PAYLOAD_TRANSFORM_SHAPE },
      },
    },
    rewrites: {
      items: {
        fields: {
          source: 'string',
          destination: 'string',
          request: PAYLOAD_TRANSFORM_SHAPE,
          response: PAYLOAD_TRANSFORM_SHAPE,
        },
      },
    },
    cache: { fields: { cachePriming: { fields: { urls: { items: 'string' } } } } },
  },
};

const LONG_S = /\u017F/g;
const ASCII_UPPER = /[A-Z]/g;

function foldFieldName(name: string): string {
  return name.replace(LONG_S, 's').replace(ASCII_UPPER, (letter) => letter.toLowerCase());
}

function fieldOf(record: JsonRecord, field: string): JsonValue | undefined {
  const folded = foldFieldName(field);
  const matches = Object.keys(record).filter((key) => foldFieldName(key) === folded);
  return matches.length === 0 ? undefined : record[matches[matches.length - 1]];
}

function holdsOnlyFiniteNumbers(root: JsonValue): boolean {
  const pending: JsonValue[] = [root];
  while (pending.length > 0) {
    const value = pending.pop() as JsonValue;
    if (typeof value === 'number' && !Number.isFinite(value)) {
      return false;
    }
    if (typeof value === 'object' && value !== null) {
      for (const item of Object.values(value)) {
        pending.push(item);
      }
    }
  }
  return true;
}

function decodes(value: JsonValue, shape: Shape): boolean {
  if (value === null) {
    return true;
  }
  if (shape === 'string') {
    return typeof value === 'string';
  }
  if (shape === 'integer') {
    return Number.isInteger(value);
  }
  if (shape === 'map') {
    return isRecord(value) && holdsOnlyFiniteNumbers(value);
  }
  if ('items' in shape) {
    return Array.isArray(value) && value.every((item) => decodes(item, shape.items));
  }
  return (
    isRecord(value) &&
    Object.keys(value).every((key) => {
      const field = Object.keys(shape.fields).find((name) => foldFieldName(name) === foldFieldName(key));
      return field === undefined || decodes(value[key], shape.fields[field]);
    })
  );
}

function decodesLikeDeployment(root: JsonValue): boolean {
  return decodes(root, LAUNCH_JSON_SHAPE);
}

const TOKEN = /"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

function firstOutOfRangeNumber(text: string): string | undefined {
  for (const [token] of text.matchAll(TOKEN)) {
    if (!token.startsWith('"') && !Number.isFinite(Number(token))) {
      return token;
    }
  }
  return undefined;
}

export interface HttpPayloadTransform {
  headers?: { [name: string]: JsonValue };
}

export interface LaunchJsonRedirect {
  source: string;
  destination: string;
  statusCode: number;
  response?: HttpPayloadTransform;
}

export interface LaunchJsonRewrite {
  source: string;
  destination: string;
  request?: HttpPayloadTransform;
  response?: HttpPayloadTransform;
}

export interface LaunchJsonRules {
  redirects: LaunchJsonRedirect[];
  rewrites: LaunchJsonRewrite[];
}

function noRules(): LaunchJsonRules {
  return { redirects: [], rewrites: [] };
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT';
}

function listsLaunchJson(dataDir: string): boolean {
  try {
    return readdirSync(dataDir).includes(LAUNCH_JSON_FILE_NAME);
  } catch (error) {
    if (isMissing(error)) {
      return false;
    }
    throw new LaunchJsonError(READ_FAILURE);
  }
}

function statFile(filePath: string): { size: number } | undefined {
  try {
    return statSync(filePath);
  } catch (error) {
    if (isMissing(error)) {
      return undefined;
    }
    throw new LaunchJsonError(READ_FAILURE);
  }
}

function readFile(filePath: string): string {
  try {
    return trimSpaceLikeGo(readFileSync(filePath, 'utf8'));
  } catch {
    throw new LaunchJsonError(READ_FAILURE);
  }
}

function parse(content: string): JsonValue {
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new LaunchJsonError(PARSE_FAILURE);
  }
  if (!decodesLikeDeployment(parsed)) {
    throw new LaunchJsonError(PARSE_FAILURE);
  }
  return parsed;
}

function isInvalidPattern(pattern: string): boolean {
  try {
    pathToRegexp(/^https?:\/\//.test(pattern) ? new URL(pattern).pathname : pattern);
    return false;
  } catch {
    return true;
  }
}

const PATTERN_FIELDS = [
  { field: 'source', label: 'Source' },
  { field: 'destination', label: 'Destination' },
] as const;

function assertPatterns(
  entries: { source: string; destination: string }[],
  collection: 'redirects' | 'rewrites',
): void {
  for (const { field, label } of PATTERN_FIELDS) {
    const invalid = entries.map((entry) => entry[field]).filter(isInvalidPattern);
    if (invalid.length > 0) {
      const offenders = invalid.map((pattern) => `"${pattern}"`).join(', ');
      throw new LaunchJsonError(`${collection} has invalid ${label} pattern ${offenders}`);
    }
  }
}

function stringField(item: JsonValue, field: string): string {
  const value = isRecord(item) ? fieldOf(item, field) : undefined;
  return typeof value === 'string' ? value : '';
}

function transformOf(item: JsonValue, field: string): HttpPayloadTransform | undefined {
  const transform = isRecord(item) ? fieldOf(item, field) : undefined;
  if (!isRecord(transform)) {
    return undefined;
  }
  const headers = fieldOf(transform, 'headers');
  return isRecord(headers) ? { headers } : {};
}

function withTransforms<T extends object>(target: T, item: JsonValue, fields: ('request' | 'response')[]): T {
  return fields.reduce((result, field) => {
    const transform = transformOf(item, field);
    return transform === undefined ? result : { ...result, [field]: transform };
  }, target);
}

function itemsOf(root: JsonValue, field: string): JsonValue[] {
  const items = fieldOf(root as JsonRecord, field);
  return Array.isArray(items) ? items : [];
}

function toRules(root: JsonValue): LaunchJsonRules {
  const redirects = itemsOf(root, 'redirects').map((item) => {
    const statusCode = isRecord(item) ? fieldOf(item, 'statusCode') : undefined;
    return withTransforms(
      {
        source: stringField(item, 'source'),
        destination: stringField(item, 'destination'),
        statusCode: typeof statusCode === 'number' && statusCode !== 0 ? statusCode : DEFAULT_REDIRECT_STATUS_CODE,
      },
      item,
      ['response'],
    );
  });
  const rewrites = itemsOf(root, 'rewrites').map((item) =>
    withTransforms(
      { source: stringField(item, 'source'), destination: stringField(item, 'destination') },
      item,
      ['request', 'response'],
    ),
  );
  return { redirects, rewrites };
}

export function loadLaunchJson(dataDir: string): LaunchJsonRules {
  if (!listsLaunchJson(dataDir)) {
    return noRules();
  }
  const filePath = join(dataDir, LAUNCH_JSON_FILE_NAME);

  const stats = statFile(filePath);
  if (!stats) {
    return noRules();
  }
  if (stats.size > LAUNCH_JSON_MAX_BYTES) {
    throw new LaunchJsonError('file size exceeds 5MB');
  }

  const content = readFile(filePath);
  if (content.length === 0) {
    return noRules();
  }

  const root = parse(content);

  const outOfRange = firstOutOfRangeNumber(content);
  if (outOfRange !== undefined) {
    throw new LaunchJsonError(`launch.json: json: cannot unmarshal number ${outOfRange} into Go value of type float64`);
  }

  const schemaFailure = describeSchemaFailure(root);
  if (schemaFailure !== undefined) {
    throw new LaunchJsonError(schemaFailure);
  }

  const rules = toRules(root);
  assertPatterns(rules.redirects, 'redirects');
  assertPatterns(rules.rewrites, 'rewrites');
  return rules;
}
