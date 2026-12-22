import { expect, it } from 'vitest';
import { simulated, waitCode } from './test-inbox';

const api = 'https://api.example.com';
const codeOf = (awaited: Parameters<typeof waitCode>[1]) =>
  Object.fromEntries(waitCode(api, awaited).map(({ name, code }) => [name, code]));

it('waits for one new address in each run, and checks what the email had', () => {
  const { Node, Python, cURL } = codeOf({
    to: 'signup+old@example.com',
    subject: 'Your code',
    code: true,
    link: 'Verify',
  });
  expect(Node).toContain('`signup+${Date.now()}@example.com`');
  expect(Node).toContain(`${api}/test-inbox/wait?`);
  expect(Node).toContain("assert.equal(email.subject, 'Your code');");
  expect(Node).toContain('email.codes[0]');
  expect(Node).toContain("link.text === 'Verify'");
  expect(Python).toContain('f"signup+{time.time_ns()}@example.com"');
  expect(Python).toContain('assert email["codes"]');
  expect(cURL).toContain('--data-urlencode "to=signup+old@example.com"');
});

it('checks only what is known', () => {
  const { Node } = codeOf({ to: 'ada@example.com' });
  expect(Node).not.toContain('email.subject');
  expect(Node).not.toContain('email.codes');
});

it('writes code that still parses when the subject has quotes', () => {
  const { Node } = codeOf({ to: 'ada@example.com', subject: "It's `here` \\ now" });
  const line = Node!.split('\n').find((text) => text.includes('email.subject'))!;
  const written = line.slice(line.indexOf(', ') + 2, line.lastIndexOf(')'));
  expect(new Function(`return ${written}`)()).toBe("It's `here` \\ now");
});

it('has one practice address for each way an email can end', () => {
  expect(simulated.map(({ address }) => address.split('@')[0])).toEqual([
    'delivered',
    'bounced',
    'complained',
    'delayed',
    'failed',
    'suppressed',
  ]);
});
