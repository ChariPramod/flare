export type Trigger = {
  name: string;
  to: string | { type: 'Topic'; topicKey: string };
  payload: unknown;
};

type Place = { address?: string; environment: string };

const indent = (text: string, by: number) => text.replaceAll('\n', `\n${' '.repeat(by)}`);
const shellSafe = (text: string) => text.replaceAll("'", `'\\''`);

export function curlCode({ name, to, payload }: Trigger, { address, environment }: Place) {
  const body = JSON.stringify({ name, to, payload }, null, 2);
  return `curl "${address ?? '$FLARE_API_URL'}/v1/events/trigger" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -H "Content-Type: application/json" \\
  -d '${indent(shellSafe(body), 2)}'`;
}

export function nodeCode({ name, to, payload }: Trigger, { address, environment }: Place) {
  const url = '/v1/events/trigger';
  return `const response = await fetch(${address ? `'${address}${url}'` : `\`\${process.env.FLARE_API_URL}${url}\``}, {
  method: 'POST',
  headers: {
    Authorization: \`Bearer \${process.env.FLARE_API_KEY}\`,
    'X-Environment-Id': '${environment}',
    'Idempotency-Key': crypto.randomUUID(),
    'Content-Type': 'application/json',
  },
  body: JSON.stringify(${indent(JSON.stringify({ name, to, payload }, null, 2), 2)}),
});
console.log(response.status, await response.json());`;
}
