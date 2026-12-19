import { isRecord as isPlainRecord } from '../../core/values';
import schemaDocument from './launch-json.schema.json';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface JsonRecord {
  [key: string]: JsonValue;
}

export function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return isPlainRecord(value);
}

interface SchemaNode {
  type?: string;
  enum?: number[];
  properties?: Record<string, SchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  patternProperties?: Record<string, SchemaNode>;
  items?: SchemaNode;
  maxLength?: number;
  $ref?: string;
  definitions?: Record<string, SchemaNode>;
}

interface SchemaFailure {
  message: string;
  location: string;
}

const LAUNCH_JSON_SCHEMA = schemaDocument as SchemaNode;

const PATH_SEGMENT_SAFE = /[A-Za-z0-9\-_.~$&+:=@]/;
const PRINTABLE = /^[\p{L}\p{M}\p{N}\p{P}\p{S}]$/u;
const NAMED_ESCAPES: Record<string, string> = {
  '\u0007': '\\a',
  '\b': '\\b',
  '\f': '\\f',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\v': '\\v',
};

function hex(code: number, width: number): string {
  return code.toString(16).padStart(width, '0');
}

function quoteCharacter(character: string): string {
  const code = character.codePointAt(0) as number;
  if (character === '\\' || character === "'") {
    return `\\${character}`;
  }
  if (character === ' ' || PRINTABLE.test(character)) {
    return character;
  }
  const named = NAMED_ESCAPES[character];
  if (named !== undefined) {
    return named;
  }
  if (code < 0x20 || code === 0x7f) {
    return `\\x${hex(code, 2)}`;
  }
  return code < 0x10000 ? `\\u${hex(code, 4)}` : `\\U${hex(code, 8)}`;
}

function quoteName(text: string): string {
  return `'${Array.from(text, quoteCharacter).join('')}'`;
}

function escapeLocationToken(token: string): string {
  const replaced = token.replace(/~/g, '~0').replace(/\//g, '~1');
  return Array.from(Buffer.from(replaced, 'utf8'), (byte) => {
    const character = String.fromCharCode(byte);
    return PATH_SEGMENT_SAFE.test(character) ? character : `%${hex(byte, 2).toUpperCase()}`;
  }).join('');
}

function resolveReference(reference: string): SchemaNode {
  const name = reference.split('/').pop() as string;
  return (LAUNCH_JSON_SCHEMA.definitions as Record<string, SchemaNode>)[name];
}

function jsonType(value: JsonValue): string {
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    return 'array';
  }
  return typeof value === 'object' ? 'object' : typeof value;
}

function firstObjectFailure(schema: SchemaNode, node: JsonRecord, location: string): SchemaFailure | undefined {
  const values = new Map(Object.entries(node));
  const unevaluated = new Set(values.keys());
  const missing = (schema.required ?? []).filter((name) => !values.has(name));
  if (missing.length > 0) {
    return { message: `missing properties: ${missing.map(quoteName).join(', ')}`, location };
  }
  for (const [name, propertySchema] of Object.entries(schema.properties ?? {})) {
    const value = values.get(name);
    if (value !== undefined) {
      unevaluated.delete(name);
      const failure = firstFailure(propertySchema, value, `${location}/${escapeLocationToken(name)}`);
      if (failure !== undefined) {
        return failure;
      }
    }
  }
  for (const [pattern, propertySchema] of Object.entries(schema.patternProperties ?? {})) {
    const matcher = new RegExp(pattern, 'u');
    for (const [name, value] of values) {
      if (matcher.test(name)) {
        unevaluated.delete(name);
        const failure = firstFailure(propertySchema, value, `${location}/${escapeLocationToken(name)}`);
        if (failure !== undefined) {
          return failure;
        }
      }
    }
  }
  if (schema.additionalProperties === false && unevaluated.size > 0) {
    return { message: `additionalProperties ${Array.from(unevaluated, quoteName).join(', ')} not allowed`, location };
  }
  return undefined;
}

function firstFailure(schema: SchemaNode, node: JsonValue, location: string): SchemaFailure | undefined {
  const kind = jsonType(node);
  if (schema.type !== undefined && schema.type !== kind) {
    return { message: `expected ${schema.type}, but got ${kind}`, location };
  }
  if (schema.enum !== undefined && !schema.enum.includes(node as number)) {
    return { message: `value must be one of ${schema.enum.map((item) => `"${item}"`).join(', ')}`, location };
  }
  if (isRecord(node)) {
    const failure = firstObjectFailure(schema, node, location);
    if (failure !== undefined) {
      return failure;
    }
  }
  if (schema.items !== undefined) {
    const itemSchema = schema.items;
    for (const [index, item] of (node as JsonValue[]).entries()) {
      const failure = firstFailure(itemSchema, item, `${location}/${index}`);
      if (failure !== undefined) {
        return failure;
      }
    }
  }
  if (schema.maxLength !== undefined) {
    const length = Array.from(node as string).length;
    if (length > schema.maxLength) {
      return { message: `length must be <= ${schema.maxLength}, but got ${length}`, location };
    }
  }
  return schema.$ref === undefined ? undefined : firstFailure(resolveReference(schema.$ref), node, location);
}

export function describeSchemaFailure(root: JsonValue): string | undefined {
  const failure = firstFailure(LAUNCH_JSON_SCHEMA, root, '');
  return failure === undefined ? undefined : `${failure.message} at ${failure.location}`;
}
