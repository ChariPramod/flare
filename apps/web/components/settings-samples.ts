export function firstRequest({
  environment,
  from,
  to,
}: {
  environment: string;
  from: string;
  to: string;
}) {
  const node = `import { FlareClient } from '@pareto-labs/flare-sdk';

const flare = new FlareClient({
  baseUrl: process.env.FLARE_API_URL,
  apiKey: process.env.FLARE_API_KEY,
  environmentId: '${environment}',
});

await flare.sendEmail({
  from: '${from}',
  to: '${to}',
  subject: 'First email from Flare',
  text: 'It works.',
}, 'first-email');`;
  const curl = `curl "$FLARE_API_URL/v1/emails" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}" \\
  -H "Idempotency-Key: first-email" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "${from}",
    "to": "${to}",
    "subject": "First email from Flare",
    "text": "It works."
  }'`;
  const python = `import os, requests

requests.post(
    os.environ["FLARE_API_URL"] + "/v1/emails",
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
).raise_for_status()`;
  return [
    { name: 'Node', code: node },
    { name: 'cURL', code: curl },
    { name: 'Python', code: python },
  ];
}
