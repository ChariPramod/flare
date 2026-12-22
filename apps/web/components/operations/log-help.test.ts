import { expect, it } from 'vitest';
import { explainLog } from './log-help';

const log = (response_status: number, response_body: unknown, api_key: { id: string } | null) => ({
  response_status,
  response_body,
  api_key,
});

it('explains nothing about a request that worked', () => {
  expect(explainLog(log(200, { id: '1' }, null))).toBeNull();
});

it('reads the code before the name, and links to where the fix is', () => {
  const help = explainLog(
    log(
      403,
      { name: 'validation_error', code: 'domain_unverified', message: 'Not verified.', hint: 'x' },
      { id: 'k1' },
    ),
  );
  expect(help).toMatchObject({ reason: 'Not verified.', link: { href: '/domains' } });
});

it('knows an unverified domain although the log hides the code', () => {
  const body = {
    name: 'validation_error',
    code: '[REDACTED]',
    message: 'The `shop.example` domain is not verified.',
  };
  expect(explainLog(log(403, body, null))!.link!.href).toBe('/domains');
});

it('opens the key that was used when the key is the problem', () => {
  const refused = { name: 'restricted_api_key', message: 'Restricted.' };
  expect(explainLog(log(401, refused, { id: 'k1' }))!.link!.href).toBe('/api-keys?key=k1');
  expect(explainLog(log(401, refused, null))!.link!.href).toBe('/api-keys');
});

it('falls back to the hint of the server, then to the status', () => {
  const invalid = { name: 'validation_error', message: 'Wrong.' };
  expect(explainLog(log(422, { ...invalid, hint: 'Use a date.' }, null))!.fix).toBe('Use a date.');
  expect(explainLog(log(422, invalid, null))!.fix).toContain('is not accepted');
  expect(explainLog(log(503, null, null))).toEqual({
    fix: expect.stringContaining('fault in Flare'),
  });
  expect(explainLog(log(418, 'tea', null))!.fix).toContain('Read the answer');
});
