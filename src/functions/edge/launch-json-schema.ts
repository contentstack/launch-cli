import schemaDocument from './launch-json.schema.json';

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface JsonRecord {
  [key: string]: JsonValue;
}

export function isRecord(value: JsonValue | undefined): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface SchemaNode {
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

export interface SchemaError {
  message: string;
  location: string;
  causes: SchemaError[];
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

export function goQuote(text: string): string {
  return `'${Array.from(text, quoteCharacter).join('')}'`;
}

export function escapeLocationToken(token: string): string {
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

function combine(errors: SchemaError[], location: string): SchemaError | undefined {
  if (errors.length < 2) {
    return errors[0];
  }
  return { message: '', location, causes: errors };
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

export function validateNode(schema: SchemaNode, node: JsonValue, location: string): SchemaError | undefined {
  const failure = (message: string): SchemaError => ({ message, location, causes: [] });
  const kind = jsonType(node);
  if (schema.type !== undefined && schema.type !== kind) {
    return failure(`expected ${schema.type}, but got ${kind}`);
  }
  const errors: SchemaError[] = [];
  const collect = (error: SchemaError | undefined) => {
    if (error !== undefined) {
      errors.push(error);
    }
  };

  if (schema.enum !== undefined && !schema.enum.includes(node as number)) {
    errors.push(failure(`value must be one of ${schema.enum.map((item) => `"${item}"`).join(', ')}`));
  }

  if (isRecord(node)) {
    const values = new Map(Object.entries(node));
    const unevaluated = new Set(values.keys());
    const missing = (schema.required ?? []).filter((name) => !values.has(name));
    if (missing.length > 0) {
      errors.push(failure(`missing properties: ${missing.map(goQuote).join(', ')}`));
    }
    for (const [name, propertySchema] of Object.entries(schema.properties ?? {})) {
      const value = values.get(name);
      if (value !== undefined) {
        unevaluated.delete(name);
        collect(validateNode(propertySchema, value, `${location}/${escapeLocationToken(name)}`));
      }
    }
    for (const [pattern, propertySchema] of Object.entries(schema.patternProperties ?? {})) {
      const matcher = new RegExp(pattern, 'u');
      for (const [name, value] of values) {
        if (matcher.test(name)) {
          unevaluated.delete(name);
          collect(validateNode(propertySchema, value, `${location}/${escapeLocationToken(name)}`));
        }
      }
    }
    if (schema.additionalProperties === false && unevaluated.size > 0) {
      errors.push(failure(`additionalProperties ${Array.from(unevaluated, goQuote).join(', ')} not allowed`));
    }
  }

  if (schema.items !== undefined && Array.isArray(node)) {
    const itemSchema = schema.items;
    node.forEach((item, index) => collect(validateNode(itemSchema, item, `${location}/${index}`)));
  }

  if (schema.maxLength !== undefined && typeof node === 'string') {
    const length = Array.from(node).length;
    if (length > schema.maxLength) {
      errors.push(failure(`length must be <= ${schema.maxLength}, but got ${length}`));
    }
  }

  if (schema.$ref !== undefined) {
    const cause = validateNode(resolveReference(schema.$ref), node, location);
    if (cause !== undefined) {
      errors.push({
        message: `doesn't validate with ${goQuote(schema.$ref.slice(1))}`,
        location,
        causes: cause.message === '' ? cause.causes : [cause],
      });
    }
  }

  return combine(errors, location);
}

export function describeSchemaFailure(root: JsonValue): string | undefined {
  const error = validateNode(LAUNCH_JSON_SCHEMA, root, '');
  if (error === undefined) {
    return undefined;
  }
  const [first] = error.message === '' ? error.causes : [error];
  const reported = first.causes.length > 0 ? first.causes[0] : first;
  return `${reported.message} at ${reported.location}`;
}
