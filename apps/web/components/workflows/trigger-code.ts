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

export function sdkCode({ name, to, payload }: Trigger, { address, environment }: Place) {
  return `import { FlareClient } from '@pareto-labs/flare-sdk';

const flare = new FlareClient({
  baseUrl: ${address ? `'${address}'` : 'process.env.FLARE_API_URL!'},
  apiKey: process.env.FLARE_API_KEY!,
  environmentId: '${environment}',
});

await flare.trigger(
  {
    name: ${JSON.stringify(name)},
    to: ${JSON.stringify(to)},
    payload: ${indent(JSON.stringify(payload, null, 2), 4)},
  },
  crypto.randomUUID(),
);`;
}
