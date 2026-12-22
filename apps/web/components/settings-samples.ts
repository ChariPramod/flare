type Sample = { name: string; language: string; code: string };

const places = (address?: string) => ({
  node: address ? `'${address}'` : 'process.env.FLARE_API_URL',
  curl: address ?? '$FLARE_API_URL',
  python: address ? `"${address}` : 'os.environ["FLARE_API_URL"] + "',
});

const client = (
  node: string,
  environment: string,
) => `import { FlareClient } from '@pareto-labs/flare-sdk';

const flare = new FlareClient({
  baseUrl: ${node},
  apiKey: process.env.FLARE_API_KEY,
  environmentId: '${environment}',
});`;

export function firstRequest({
  address,
  environment,
  from,
  to,
}: {
  address?: string;
  environment: string;
  from: string;
  to: string;
}): [Sample, ...Sample[]] {
  const place = places(address);
  return [
    {
      name: 'Node',
      language: 'ts',
      code: `${client(place.node, environment)}

await flare.sendEmail({
  from: '${from}',
  to: '${to}',
  subject: 'First email from Flare',
  text: 'It works.',
}, 'first-email');`,
    },
    {
      name: 'cURL',
      language: 'bash',
      code: `curl "${place.curl}/v1/emails" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}" \\
  -H "Idempotency-Key: first-email" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "${from}",
    "to": "${to}",
    "subject": "First email from Flare",
    "text": "It works."
  }'`,
    },
    {
      name: 'Python',
      language: 'python',
      code: `import os, requests

requests.post(
    ${place.python}/v1/emails",
    headers={
        "Authorization": "Bearer " + os.environ["FLARE_API_KEY"],
        "X-Environment-Id": "${environment}",
        "Idempotency-Key": "first-email",
    },
    json={
        "from": "${from}",
        "to": "${to}",
        "subject": "First email from Flare",
        "text": "It works.",
    },
).raise_for_status()`,
    },
  ];
}

export function firstRead({
  address,
  environment,
}: {
  address?: string;
  environment: string;
}): Sample[] {
  const place = places(address);
  return [
    {
      name: 'Node',
      language: 'ts',
      code: `${client(place.node, environment)}

console.log(await flare.request('get', '/v1/emails', {}));`,
    },
    {
      name: 'cURL',
      language: 'bash',
      code: `curl "${place.curl}/v1/emails" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}"`,
    },
    {
      name: 'Python',
      language: 'python',
      code: `import os, requests

answer = requests.get(
    ${place.python}/v1/emails",
    headers={
        "Authorization": "Bearer " + os.environ["FLARE_API_KEY"],
        "X-Environment-Id": "${environment}",
    },
)
answer.raise_for_status()
print(answer.json())`,
    },
  ];
}
