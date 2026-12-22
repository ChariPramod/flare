import { execFile } from 'node:child_process';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promisify } from 'node:util';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { firstRead, firstRequest } from '../../apps/web/components/settings-samples';
import { curlCode, nodeCode } from '../../apps/web/components/workflows/trigger-code';

type Received = { line: string; headers: IncomingHttpHeaders; body: unknown };

const run = promisify(execFile);
const received: Received[] = [];
const server = createServer(async (request, answer) => {
  let text = '';
  for await (const part of request) text += part;
  received.push({
    line: `${request.method} ${request.url}`,
    headers: request.headers,
    body: text && JSON.parse(text),
  });
  answer.setHeader('content-type', 'application/json').end('{"id":"email-1"}');
});
let address = '';

beforeAll(async () => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => received.splice(0));

const runAs = (name: string, code: string) => {
  const env = { PATH: process.env.PATH, FLARE_API_KEY: 'fl_test', FLARE_API_URL: address };
  return name === 'cURL'
    ? run('sh', ['-c', code], { env })
    : run('node', ['--input-type=module', '-e', code], { env });
};
const letter = { from: 'hello@example.com', to: 'ada@example.org' };
const trigger = { name: 'order-shipped', to: 'ada', payload: { note: "It's here", lines: [1, 2] } };

it.each(['Node', 'cURL'])('the %s samples run as they are pasted', async (name) => {
  for (const place of [address, undefined]) {
    for (const samples of [
      firstRequest({ ...letter, address: place }),
      firstRead({ address: place }),
    ]) {
      const { stdout } = await runAs(name, samples.find((sample) => sample.name === name)!.code);
      expect(stdout).toContain('email-1');
    }
  }
  expect(received.map(({ line }) => line)).toEqual([
    'POST /emails',
    'GET /emails',
    'POST /emails',
    'GET /emails',
  ]);
  expect(received[0]!.body).toMatchObject(letter);
  expect(received.every(({ headers }) => headers.authorization === 'Bearer fl_test')).toBe(true);
});

it.each([
  ['Node', nodeCode],
  ['cURL', curlCode],
])('the %s trigger runs as it is pasted, under a new key each time', async (name, codeOf) => {
  const code = codeOf(trigger, { address, environment: 'env-1' });
  await runAs(name, code);
  await runAs(name, code);
  expect(received.map(({ line }) => line)).toEqual(Array(2).fill('POST /v1/events/trigger'));
  expect(received[0]!.body).toEqual(trigger);
  expect(received[0]!.headers['x-environment-id']).toBe('env-1');
  const keys = received.map(({ headers }) => headers['idempotency-key']);
  expect(new Set(keys).size).toBe(2);
});
