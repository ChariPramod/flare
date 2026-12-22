import type { Workflow } from '../../lib/api';

type Schema = Record<string, unknown>;
const isSchema = (value: unknown): value is Schema =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const typeOf = ({ type }: Schema) =>
  Array.isArray(type) ? type.join(' or ') : typeof type === 'string' ? type : undefined;

export type PayloadField = {
  path: string;
  type?: string;
  required: boolean;
  listed: boolean;
  description?: string;
  choices?: string[];
  usedIn: { stepId: string; name: string }[];
  breaks: boolean;
};

function listed(schema: Schema, path = '', needed = true, depth = 0): PayloadField[] {
  if (!isSchema(schema.properties) || depth > 3) return [];
  const names = Array.isArray(schema.required) ? schema.required : [];
  return Object.entries(schema.properties).flatMap(([name, property]) => {
    if (!isSchema(property)) return [];
    const here = path ? `${path}.${name}` : name;
    const required = needed && names.includes(name);
    const inner = listed(property, here, required, depth + 1);
    if (inner.length) return inner;
    return [
      {
        path: here,
        type: typeOf(property),
        required,
        listed: true,
        ...(typeof property.description === 'string' && { description: property.description }),
        ...(Array.isArray(property.enum) && { choices: property.enum.map(String) }),
        usedIn: [],
        breaks: false,
      },
    ];
  });
}

const named = /\bpayload\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)/g;
const printed = /{{{?\s*payload\.([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*(\|)?/g;
const near = (one: string, other: string) =>
  one === other || one.startsWith(`${other}.`) || other.startsWith(`${one}.`);

export function payloadFields({ payloadSchema, steps }: Workflow): PayloadField[] {
  const fields = listed(payloadSchema);
  for (const { stepId, name, controlValues } of steps) {
    const { skip: _skip, ...content } = controlValues;
    const written = JSON.stringify(content);
    const all = JSON.stringify(controlValues);
    const tested = (path: string) => written.includes(`{% if payload.${path}`);
    const bare = new Set(
      [...written.matchAll(printed)].filter(([, , pipe]) => !pipe).map(([, path]) => path!),
    );
    for (const path of new Set([...all.matchAll(named)].map(([, found]) => found!))) {
      if (path.startsWith('__')) continue;
      let known = fields.filter((field) => near(path, field.path));
      if (!known.length) {
        known = [{ path, required: false, listed: false, usedIn: [], breaks: false }];
        fields.push(...known);
      }
      for (const field of known) {
        field.usedIn.push({ stepId, name });
        if (bare.has(path) && !field.required && !tested(path)) field.breaks = true;
      }
    }
  }
  return fields;
}

const safeName = (name: string) => (/^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));
const plain: Record<string, string> = {
  string: 'string',
  number: 'number',
  integer: 'number',
  boolean: 'boolean',
  null: 'null',
};

function shapeOf(schema: unknown, depth: number): string {
  if (!isSchema(schema)) return 'unknown';
  if (Array.isArray(schema.enum) && schema.enum.length)
    return schema.enum.map((value) => JSON.stringify(value)).join(' | ');
  if (Array.isArray(schema.type))
    return schema.type.map((type) => shapeOf({ ...schema, type }, depth)).join(' | ');
  if (isSchema(schema.properties)) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    const inner = '  '.repeat(depth + 1);
    const lines = Object.entries(schema.properties).map(
      ([name, property]) =>
        `${inner}${safeName(name)}${required.includes(name) ? '' : '?'}: ${shapeOf(property, depth + 1)};\n`,
    );
    return `{\n${lines.join('')}${'  '.repeat(depth)}}`;
  }
  if (schema.type === 'array') {
    const item = shapeOf(schema.items, depth);
    return item.includes('|') ? `(${item})[]` : `${item}[]`;
  }
  if (schema.type === 'object') return 'Record<string, unknown>';
  return plain[String(schema.type)] ?? 'unknown';
}

export function typeScriptOf({ workflowId, payloadSchema }: Workflow) {
  const name = workflowId
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
  const shape = isSchema(payloadSchema.properties)
    ? shapeOf(payloadSchema, 0)
    : 'Record<string, unknown>';
  return `type ${/^\d/.test(name) ? '_' : ''}${name || 'Workflow'}Payload = ${shape};`;
}
