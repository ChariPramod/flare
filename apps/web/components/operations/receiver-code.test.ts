import { spawn, type ChildProcess } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { receiverPort, receiverSamples } from './receiver-code';

const key = randomBytes(32);
const secret = `whsec_${key.toString('base64')}`;
const body = JSON.stringify({ type: 'email.bounced', data: { subject: 'Café à Abidjan' } });
let running: ChildProcess | undefined;
afterEach(() => running?.kill());

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });
const sign = (id: string, at: number, text = body) =>
  `v1,${createHmac('sha256', key).update(`${id}.${at}.${text}`).digest('base64')}`;

async function start(name: string, port: number) {
  const code = receiverSamples
    .find((sample) => sample.name === name)!
    .code.replace(String(receiverPort), String(port));
  const env = { ...process.env, FLARE_WEBHOOK_SECRET: secret };
  const receiver =
    name === 'Node'
      ? spawn('node', ['--input-type=module', '-e', code], { env })
      : spawn('python3', ['-c', code], { env });
  running = receiver;
  let printed = '';
  receiver.stdout!.on('data', (text) => (printed += text));
  const send = (headers: Record<string, string>, text = body) =>
    fetch(`http://127.0.0.1:${port}`, { method: 'POST', headers, body: text }).then(
      ({ status }) => status,
    );
  await expect.poll(() => send({}).catch(() => 0), { timeout: 8000 }).toBe(400);
  return { send, printed: () => printed };
}

it.each(['Node', 'Python'])(
  'the %s receiver takes what Flare signed, and nothing else',
  async (name) => {
    const { send, printed } = await start(name, await freePort());
    const now = Math.floor(Date.now() / 1000);
    const headers = (signature: string, at = now) => ({
      'svix-id': 'event-1',
      'svix-timestamp': String(at),
      'svix-signature': signature,
    });
    expect(await send(headers(sign('event-1', now)))).toBe(204);
    await expect.poll(printed).toContain('email.bounced');
    expect(await send(headers(`v1,b2xk ${sign('event-1', now)}`))).toBe(204);
    expect(await send(headers(sign('event-1', now)), body.replace('Café', 'Cafe'))).toBe(400);
    expect(await send(headers(sign('event-2', now)))).toBe(400);
    expect(await send(headers(sign('event-1', now - 900), now - 900))).toBe(400);
    expect(await send(headers(''))).toBe(400);
  },
  20000,
);
