import { execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { signingCode } from './signing-code';

const secret = `whsec_${Buffer.from('a secret of thirty-two bytes....').toString('base64')}`;
const body = '{"product":"Solar lamp"}';
const time = String(Math.floor(Date.now() / 1000));
const signature = createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
  .update(`wf_1.${time}.${body}`)
  .digest('base64');
const headers = {
  'svix-id': 'wf_1',
  'svix-timestamp': time,
  'svix-signature': `v1,bm90IHRoaXMgb25l v1,${signature}`,
};
const [node, python] = signingCode;

describe('the code that checks a signed request', () => {
  it('accepts a real signature and refuses a changed body, in Node', async () => {
    const source = `data:text/javascript,${encodeURIComponent(node.code)}`;
    const { isFromFlare } = (await import(/* @vite-ignore */ source)) as {
      isFromFlare: (headers: object, body: string, secret: string) => boolean;
    };
    expect(isFromFlare(headers, body, secret)).toBe(true);
    expect(isFromFlare(headers, `${body} `, secret)).toBe(false);
    expect(isFromFlare({ ...headers, 'svix-timestamp': '1' }, body, secret)).toBe(false);
  });

  it('does the same in Python', () => {
    const program = `${python!.code}
import json, sys
headers, body, secret = json.loads(sys.argv[1])
print(is_from_flare(headers, body.encode(), secret), is_from_flare(headers, b"no", secret))`;
    const read = execFileSync('python3', [
      '-I',
      '-c',
      program,
      JSON.stringify([headers, body, secret]),
    ]);
    expect(read.toString().trim()).toBe('True False');
  });
});
