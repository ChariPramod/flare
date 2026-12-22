import { expect, it } from 'vitest';
import { draftFrom, parseBody, personal } from './draft';
import { hidden, keptBody } from './history';
import {
  addressOf,
  exampleOf,
  matchOperation,
  missingOf,
  operationsOf,
  type OpenApi,
} from './openapi';
import { questionFor, recipientsOf } from './questions';

const json = (schema: object) => ({ content: { 'application/json': { schema } } });
const spec = {
  components: {
    schemas: {
      Email: {
        type: 'object',
        required: ['from', 'to', 'subject'],
        properties: {
          from: { type: 'string', example: 'hello@acme.com' },
          to: { type: 'array', items: { type: 'string', format: 'email' } },
          subject: { type: 'string' },
          html: { type: 'string' },
        },
      },
    },
    parameters: { Limit: { name: 'limit', in: 'query', schema: { type: 'integer' } } },
  },
  paths: {
    '/emails': {
      get: { tags: ['Emails'], parameters: [{ $ref: '#/components/parameters/Limit' }] },
      post: {
        tags: ['Emails'],
        requestBody: { required: true, ...json({ $ref: '#/components/schemas/Email' }) },
      },
    },
    '/emails/{email_id}': {
      parameters: [{ name: 'email_id', in: 'path', schema: { type: 'string', format: 'uuid' } }],
      get: {},
    },
    '/emails/batch': { get: {} },
    '/domains/{id}': { delete: {} },
    '/healthz': { get: {} },
    '/v1/content/images': {
      post: { requestBody: { content: { 'multipart/form-data': {} } } },
    },
  },
} as unknown as OpenApi;
const operations = operationsOf(spec);
const find = (id: string) => operations.find((one) => one.id === id)!;

it('reads operations with their parameters and an example', () => {
  expect(find('GET /emails').parameters[0]).toMatchObject({ name: 'limit', kind: 'number' });
  expect(find('GET /emails/{email_id}').parameters[0]).toMatchObject({
    place: 'path',
    required: true,
  });
  expect(JSON.parse(find('POST /emails').body!.example)).toEqual({
    from: 'hello@acme.com',
    to: ['ada@example.org'],
    subject: '',
  });
  expect(exampleOf(spec, { type: 'integer', minimum: 3 })).toBe(3);
});

it('says why an endpoint cannot be tried here', () => {
  expect(find('POST /v1/content/images').problem).toContain('takes a file');
  expect(find('GET /healthz').problem).toContain('whoever runs the server');
  expect(find('GET /emails').problem).toBeUndefined();
});

it('finds the operation behind an address, the exact one first', () => {
  expect(matchOperation(operations, 'get', '/emails/batch')!.operation.id).toBe(
    'GET /emails/batch',
  );
  const found = matchOperation(operations, 'GET', '/emails/a%20b?limit=2')!;
  expect(found.operation.id).toBe('GET /emails/{email_id}');
  expect(found.values).toEqual({ 'path:email_id': 'a b', 'query:limit': '2' });
  expect(addressOf(found.operation, found.values)).toBe('/emails/a%20b?limit=2');
  expect(missingOf(found.operation, {})).toEqual(['path:email_id']);
});

it('fills itself from a link and keeps what it does not know', () => {
  expect(draftFrom(operations, {}).operation!.id).toBe('GET /emails');
  const sent = draftFrom(operations, { method: 'POST', path: '/emails', body: '{"to":"a"}' });
  expect(sent.body).toBe('{\n  "to": "a"\n}');
  expect(draftFrom(operations, { path: '/contacts' }).operation!.group).toBe(
    'Not in the reference',
  );
  expect(draftFrom(operations, { path: '/v1/auth/login', method: 'POST' }).unknown).toBe(
    'POST /v1/auth/login',
  );
});

it('puts a real sender in an example, and only there', () => {
  const letter = { from: 'hello@mail.example', to: 'me@example.com' };
  expect(JSON.parse(personal('{"from":"a","to":["b"],"subject":"c"}', letter))).toEqual({
    from: 'hello@mail.example',
    to: ['me@example.com'],
    subject: 'c',
  });
  expect(personal('{"name":"a"}', letter)).toBe('{"name":"a"}');
  expect(personal('{"from":"a"}', { to: 'me@example.com' })).toBe('{"from":"a"}');
});

it('tells broken JSON from an empty body', () => {
  expect(parseBody(' ')).toEqual({});
  expect(parseBody('{"a":1}')).toEqual({ value: { a: 1 } });
  expect(parseBody('{').wrong).toContain('not valid JSON');
});

const ask = (id: string, body: unknown, where: Parameters<typeof questionFor>[1], path?: string) =>
  questionFor({ operation: find(id), address: path ?? find(id).path, body }, where);
const development = { production: false };

it('asks before real mail, a removal or Production', () => {
  const body = { to: ['a@example.com', 'b@example.com'], cc: 'c@example.com' };
  expect(recipientsOf([body, { to: 'd@example.com' }])).toHaveLength(4);
  expect(ask('POST /emails', body, development)!.reasons).toEqual([
    'It sends real email to a@example.com, b@example.com, c@example.com.',
  ]);
  expect(ask('POST /emails', body, { ...development, mode: 'capture' })).toBeUndefined();
  expect(ask('POST /emails', body, development, '/emails?dry_run=true')).toBeUndefined();
  expect(ask('DELETE /domains/{id}', undefined, development)).toMatchObject({ danger: true });
  expect(ask('GET /emails', undefined, { production: true })).toBeUndefined();
  expect(ask('POST /emails', body, { production: true })).toMatchObject({ danger: true });
});

it('keeps no secret in the history', () => {
  const kept = JSON.parse(
    keptBody(
      JSON.stringify({
        name: 'Crm',
        credentials: { password: 'one' },
        note: 'uses fl_1234567890abcdef',
        list: [{ api_key: 'two' }],
      }),
    )!,
  );
  expect(kept).toEqual({
    name: 'Crm',
    credentials: hidden,
    note: hidden,
    list: [{ api_key: hidden }],
  });
  expect(keptBody('{')).toBeUndefined();
  expect(keptBody('  ')).toBeUndefined();
});
