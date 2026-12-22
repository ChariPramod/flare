import type { RequestSample } from '../../lib/request-code';

export const receiverPort = 3000;

const node = `// Run: node --env-file=.env receiver.mjs
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const secret = Buffer.from(process.env.FLARE_WEBHOOK_SECRET.replace('whsec_', ''), 'base64');

function isFromFlare(headers, body) {
  const id = headers['svix-id'];
  const sent = headers['svix-timestamp'];
  if (!(Math.abs(Date.now() / 1000 - sent) < 300)) return false;
  const wanted = createHmac('sha256', secret).update(\`\${id}.\${sent}.\${body}\`).digest();
  return String(headers['svix-signature']).split(' ').some((part) => {
    const given = Buffer.from(part.replace('v1,', ''), 'base64');
    return given.length === wanted.length && timingSafeEqual(given, wanted);
  });
}

createServer(async (request, response) => {
  request.setEncoding('utf8');
  let body = '';
  for await (const part of request) body += part;
  if (!isFromFlare(request.headers, body)) return response.writeHead(400).end();
  const event = JSON.parse(body);
  console.log(event.type, event.data);
  response.writeHead(204).end();
}).listen(${receiverPort});`;

const python = `# Run: set -a; source .env; set +a; python3 receiver.py
import base64, hashlib, hmac, json, os, time
from http.server import BaseHTTPRequestHandler, HTTPServer

secret = base64.b64decode(os.environ["FLARE_WEBHOOK_SECRET"].replace("whsec_", ""))

def is_from_flare(headers, body):
    sent = headers.get("svix-timestamp", "0")
    if not sent.isdigit() or abs(time.time() - int(sent)) > 300:
        return False
    signed = f"{headers.get('svix-id')}.{sent}.".encode() + body
    wanted = base64.b64encode(hmac.new(secret, signed, hashlib.sha256).digest())
    given = headers.get("svix-signature", "").encode().split(b" ")
    return any(hmac.compare_digest(part, b"v1," + wanted) for part in given)

class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if is_from_flare(self.headers, body):
            event = json.loads(body)
            print(event["type"], event["data"], flush=True)
            self.send_response(204)
        else:
            self.send_response(400)
        self.end_headers()

HTTPServer(("127.0.0.1", ${receiverPort}), Receiver).serve_forever()`;

export const receiverSamples: [RequestSample, RequestSample] = [
  { name: 'Node', language: 'ts', code: node },
  { name: 'Python', language: 'python', code: python },
];
export const listenCode = `flare login
flare listen --forward-to http://127.0.0.1:${receiverPort}`;
