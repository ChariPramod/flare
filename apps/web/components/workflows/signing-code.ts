import type { RequestSample } from '../../lib/request-code';

const node = `import { createHmac, timingSafeEqual } from 'node:crypto';

export function isFromFlare(headers, body, secret) {
  const id = headers['svix-id'];
  const time = headers['svix-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(time)) > 300) return false;
  const key = Buffer.from(secret.replace('whsec_', ''), 'base64');
  const expected = createHmac('sha256', key).update(\`\${id}.\${time}.\${body}\`).digest();
  return String(headers['svix-signature'])
    .split(' ')
    .map((part) => Buffer.from(part.replace('v1,', ''), 'base64'))
    .some((given) => given.length === expected.length && timingSafeEqual(given, expected));
}`;

const python = `import base64, hashlib, hmac, time

def is_from_flare(headers, body: bytes, secret: str) -> bool:
    message_id, sent_at = headers["svix-id"], headers["svix-timestamp"]
    if abs(time.time() - int(sent_at)) > 300:
        return False
    key = base64.b64decode(secret.removeprefix("whsec_"))
    signed = f"{message_id}.{sent_at}.".encode() + body
    expected = base64.b64encode(hmac.new(key, signed, hashlib.sha256).digest()).decode()
    return any(
        hmac.compare_digest(part.removeprefix("v1,"), expected)
        for part in headers["svix-signature"].split(" ")
    )`;

export const signingCode: [RequestSample, ...RequestSample[]] = [
  { name: 'Node', language: 'ts', code: node },
  { name: 'Python', language: 'python', code: python },
];
