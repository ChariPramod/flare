import { readFileSync, writeFileSync } from 'node:fs';
import openapiTS, { astToString } from 'openapi-typescript';

const document = JSON.parse(readFileSync('docs/api/openapi.json', 'utf8'));

function toolSchema(value) {
  if (Array.isArray(value)) return value.map(toolSchema);
  if (!value || typeof value !== 'object') return value;
  const result = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, toolSchema(item)]),
  );
  for (const [exclusive, bound] of [
    ['exclusiveMinimum', 'minimum'],
    ['exclusiveMaximum', 'maximum'],
  ])
    if (typeof result[exclusive] === 'boolean') {
      if (result[exclusive] && typeof result[bound] === 'number') {
        result[exclusive] = result[bound];
        delete result[bound];
      } else delete result[exclusive];
    }
  if (result.nullable && result.type) {
    result.type = [result.type, 'null'];
    delete result.nullable;
  }
  return result;
}

function inputSchema({ parameters, requestBody }) {
  const properties = {};
  const required = [];
  for (const location of ['path', 'query']) {
    const chosen = parameters.filter((parameter) => parameter.in === location);
    if (!chosen.length) continue;
    const needed = chosen.filter((parameter) => parameter.required).map(({ name }) => name);
    properties[location] = {
      type: 'object',
      properties: Object.fromEntries(chosen.map(({ name, schema }) => [name, schema])),
      required: needed,
      additionalProperties: false,
    };
    if (needed.length) required.push(location);
  }
  if (requestBody) {
    properties.body = requestBody.content['application/json'].schema;
    required.push('body');
  }
  const key = parameters.find(({ name }) => name === 'Idempotency-Key');
  properties.idempotencyKey = { type: 'string', maxLength: key?.schema.maxLength ?? 256 };
  return {
    type: 'object',
    properties: toolSchema(properties),
    required,
    additionalProperties: false,
  };
}

const operations = Object.entries(document.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({
    id: operation.operationId,
    method: method.toUpperCase(),
    path,
    access: operation['x-flare-access'],
    public: operation.security.length === 0,
    sessionOnly: operation.security.length > 0 && !operation.security.some((one) => one.ApiKey),
    inputSchema: inputSchema(operation),
  })),
);

for (const [file, content] of [
  ['packages/sdk/src/schema.ts', astToString(await openapiTS(document))],
  ['packages/sdk/src/operations.json', JSON.stringify(operations, null, 2) + '\n'],
]) {
  if (!process.argv.includes('--check')) writeFileSync(file, content);
  else if (readFileSync(file, 'utf8') !== content)
    throw new Error(`${file} does not match docs/api/openapi.json. Run pnpm openapi:generate.`);
}
console.log(`${operations.length} API operations`);
