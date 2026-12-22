import { platformPath } from '../../../lib/platform-paths';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Schema = {
  $ref?: string;
  type?: string | string[];
  enum?: Json[];
  const?: Json;
  default?: Json;
  example?: Json;
  examples?: Json[];
  format?: string;
  minimum?: number;
  maximum?: number;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  allOf?: Schema[];
};
type RawParameter = {
  $ref?: string;
  name: string;
  in: string;
  required?: boolean;
  description?: string;
  schema: Schema;
};
type RawOperation = {
  tags?: string[];
  summary?: string;
  description?: string;
  parameters?: RawParameter[];
  security?: Record<string, string[]>[];
  requestBody?: {
    required?: boolean;
    content: Record<string, { schema?: Schema; example?: Json }>;
  };
  responses?: Record<string, { content?: Record<string, unknown> }>;
};
export type OpenApi = {
  paths: Record<string, Record<string, RawOperation | RawParameter[]>>;
  components: { schemas?: Record<string, Schema>; parameters?: Record<string, RawParameter> };
};
export type Parameter = {
  name: string;
  place: 'path' | 'query' | 'header';
  required: boolean;
  help?: string;
  kind: 'text' | 'number' | 'boolean' | 'choice';
  choices: string[];
  hint?: string;
};
export type Operation = {
  id: string;
  method: Method;
  path: string;
  group: string;
  name: string;
  help?: string;
  parameters: Parameter[];
  body?: { required: boolean; example: string };
  problem?: string;
};

const methods = ['get', 'post', 'put', 'patch', 'delete'];
const hints: Record<string, string> = {
  uuid: '00000000-0000-0000-0000-000000000000',
  'date-time': '2026-01-31T09:00:00Z',
};

function schemaOf(spec: OpenApi, schema: Schema | undefined): Schema {
  if (!schema?.$ref) return schema ?? {};
  return schemaOf(spec, spec.components.schemas?.[schema.$ref.split('/').at(-1)!]);
}

export function exampleOf(spec: OpenApi, given: Schema | undefined, depth = 0): Json {
  const schema = schemaOf(spec, given);
  const ready = schema.example ?? schema.examples?.[0] ?? schema.default ?? schema.const;
  if (ready !== undefined) return ready;
  if (schema.enum?.length) return schema.enum[0]!;
  if (schema.allOf) {
    const parts = schema.allOf.map((part) => exampleOf(spec, part, depth));
    return Object.assign({}, ...parts) as Json;
  }
  const choice = (schema.anyOf ?? schema.oneOf)?.find((one) => schemaOf(spec, one).type !== 'null');
  if (choice) return exampleOf(spec, choice, depth);
  const type = [schema.type ?? (schema.properties ? 'object' : 'string')].flat()[0];
  if (type === 'object') {
    if (depth > 4) return {};
    const entries = Object.entries(schema.properties ?? {});
    const wanted = entries.filter(([name]) => schema.required?.includes(name));
    return Object.fromEntries(
      (wanted.length ? wanted : depth ? entries.slice(0, 3) : entries).map(([name, value]) => [
        name,
        exampleOf(spec, value, depth + 1),
      ]),
    );
  }
  if (type === 'array') return depth > 4 ? [] : [exampleOf(spec, schema.items, depth + 1)];
  if (type === 'integer' || type === 'number') return schema.minimum ?? 1;
  if (type === 'boolean') return true;
  if (schema.format === 'email') return 'ada@example.org';
  return hints[schema.format ?? ''] ?? '';
}

function parameterOf(spec: OpenApi, raw: RawParameter): Parameter {
  const given = raw.$ref ? spec.components.parameters![raw.$ref.split('/').at(-1)!]! : raw;
  const schema = schemaOf(spec, given.schema);
  const type = [schema.type ?? 'string'].flat()[0];
  const choices = (schema.enum ?? []).map(String);
  const limits =
    schema.minimum !== undefined && schema.maximum !== undefined
      ? `${schema.minimum} to ${schema.maximum}`
      : undefined;
  return {
    name: given.name,
    place: given.in as Parameter['place'],
    required: given.in === 'path' || Boolean(given.required),
    help: given.description,
    kind: choices.length
      ? 'choice'
      : type === 'boolean'
        ? 'boolean'
        : type === 'integer' || type === 'number'
          ? 'number'
          : 'text',
    choices,
    hint: limits ?? hints[schema.format ?? ''],
  };
}

export const proxied = (path: string) =>
  path.startsWith('/v1/')
    ? path.slice(4)
    : platformPath(['platform', ...path.slice(1).split('?')[0]!.split('/').map(decodeURIComponent)])
      ? `platform${path}`
      : undefined;

function problemOf(path: string, raw: RawOperation) {
  const [security] = raw.security ?? [];
  if (raw.security && !security)
    return 'This address is for people without an account. Open it in a browser.';
  if (security?.inbox) return 'This one takes the token of a subscriber’s inbox, not your account.';
  const answers = Object.values(raw.responses ?? {}).flatMap(({ content }) =>
    Object.keys(content ?? {}),
  );
  if (answers.includes('text/event-stream'))
    return 'This one stays open and streams events. Use your own code for it.';
  const bodies = Object.keys(raw.requestBody?.content ?? {});
  if (bodies.length && !bodies.includes('application/json'))
    return `This one takes a file (${bodies.join(', ')}). Use your own code for it.`;
  if (!proxied(path.replace(/\{[^}]+\}/g, 'x')))
    return 'This one is for whoever runs the server. Call it with your own code.';
  return undefined;
}

export function operationsOf(spec: OpenApi): Operation[] {
  return Object.entries(spec.paths).flatMap(([path, item]) =>
    Object.entries(item)
      .filter(([method]) => methods.includes(method))
      .map(([method, value]) => {
        const raw = value as RawOperation;
        const shared = Array.isArray(item.parameters) ? item.parameters : [];
        const json = raw.requestBody?.content['application/json'];
        return {
          id: `${method.toUpperCase()} ${path}`,
          method: method.toUpperCase() as Method,
          path,
          group: raw.tags?.[0] ?? 'Other',
          name: raw.summary ?? path,
          help: raw.description,
          parameters: [...shared, ...(raw.parameters ?? [])].map((one) => parameterOf(spec, one)),
          ...(json && {
            body: {
              required: Boolean(raw.requestBody?.required),
              example: JSON.stringify(json.example ?? exampleOf(spec, json.schema), null, 2),
            },
          }),
          problem: problemOf(path, raw),
        };
      }),
  );
}

const isSlot = (segment: string) => /^\{[^}]+\}$/.test(segment);

export function matchOperation(operations: Operation[], method: string, address: string) {
  const [path = '', search = ''] = address.split('?');
  const given = path.split('/');
  const matches = operations
    .filter((operation) => operation.method === method.toUpperCase())
    .filter((operation) => {
      const wanted = operation.path.split('/');
      return (
        wanted.length === given.length &&
        wanted.every((segment, index) =>
          isSlot(segment) ? given[index] !== '' : segment === given[index],
        )
      );
    })
    .sort(
      (a, b) => a.path.split('/').filter(isSlot).length - b.path.split('/').filter(isSlot).length,
    );
  const operation = matches[0];
  if (!operation) return undefined;
  const values: Record<string, string> = {};
  operation.path.split('/').forEach((segment, index) => {
    if (isSlot(segment) && given[index] !== segment)
      values[`path:${segment.slice(1, -1)}`] = decodeURIComponent(given[index]!);
  });
  for (const [name, value] of new URLSearchParams(search)) values[`query:${name}`] = value;
  return { operation, values };
}

const closed = /^\/v1\/(auth|session|operator|browser-transfers?)(\/|$)/;

export function unlistedOperation(method: string, address: string, hasBody: boolean) {
  const verb = method.toUpperCase() as Method;
  const [path = '', search = ''] = address.split('?');
  if (!methods.includes(method.toLowerCase()) || !path.startsWith('/')) return undefined;
  if (closed.test(path) || !proxied(path)) return undefined;
  const names = [...new Set(new URLSearchParams(search).keys())];
  const operation: Operation = {
    id: `${verb} ${path}`,
    method: verb,
    path,
    group: 'Not in the reference',
    name: 'An endpoint that is not in the reference',
    parameters: names.map((name) => ({
      name,
      place: 'query',
      required: false,
      kind: 'text',
      choices: [],
    })),
    ...(hasBody && { body: { required: false, example: '{}' } }),
  };
  const values = Object.fromEntries(
    [...new URLSearchParams(search)].map(([name, value]) => [`query:${name}`, value]),
  );
  return { operation, values };
}

export const slotKey = ({ place, name }: Parameter) => `${place}:${name}`;

export function addressOf(operation: Operation, values: Record<string, string>) {
  const path = operation.path.replace(/\{([^}]+)\}/g, (slot, name: string) => {
    const value = values[`path:${name}`]?.trim();
    return value ? encodeURIComponent(value) : slot;
  });
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values))
    if (key.startsWith('query:') && value.trim()) params.append(key.slice(6), value.trim());
  return params.size ? `${path}?${params}` : path;
}

export function missingOf(operation: Operation, values: Record<string, string>) {
  return operation.parameters
    .filter((one) => one.required && !values[slotKey(one)]?.trim())
    .map(slotKey);
}
