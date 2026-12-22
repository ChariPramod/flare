import { expect, it } from 'vitest';
import { firstRead, firstRequest } from './settings-samples';

const code = (samples: { name: string; code: string }[], name: string) =>
  samples.find((sample) => sample.name === name)!.code;
const letter = { from: 'a@example.com', to: 'b@example.com' };

it('uses the address of the API when it is known', () => {
  const samples = firstRequest({ ...letter, address: 'https://api.example.com' });
  expect(code(samples, 'Node')).toContain("fetch('https://api.example.com/emails'");
  expect(code(samples, 'cURL')).toContain('curl "https://api.example.com/emails"');
  expect(code(samples, 'Python')).toContain('"https://api.example.com/emails",');
});

it('falls back to the environment variable', () => {
  const samples = firstRequest(letter);
  expect(code(samples, 'Node')).toContain('fetch(`${process.env.FLARE_API_URL}/emails`');
  expect(code(samples, 'cURL')).toContain('curl "$FLARE_API_URL/emails"');
  expect(code(samples, 'Python')).toContain('os.environ["FLARE_API_URL"] + "/emails",');
});

it('reads with a key that cannot send', () => {
  for (const { code: text } of firstRead({})) {
    expect(text).toContain('/emails');
    expect(text).not.toMatch(/post|subject/i);
  }
});
