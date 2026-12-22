import type { CodeSample } from '../ds/code-callout';

export function sendSamples(domain = 'yourcompany.com'): [CodeSample, ...CodeSample[]] {
  const from = `hello@${domain}`;
  return [
    {
      name: 'Node',
      language: 'ts',
      code: `import { FlareClient } from '@pareto-labs/flare-sdk';

const flare = new FlareClient({
  baseUrl: process.env.FLARE_API_URL,
  apiKey: process.env.FLARE_API_KEY,
  environmentId: process.env.FLARE_ENVIRONMENT_ID,
});

await flare.sendEmail({
  from: '${from}',
  to: 'reader@example.com',
  subject: 'Welcome',
  text: 'Good to have you here.',
}, 'welcome-1');`,
    },
    {
      name: 'cURL',
      language: 'bash',
      code: `curl "$FLARE_API_URL/v1/emails" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: $FLARE_ENVIRONMENT_ID" \\
  -H "Idempotency-Key: welcome-1" \\
  -H "Content-Type: application/json" \\
  -d '{
    "from": "${from}",
    "to": "reader@example.com",
    "subject": "Welcome",
    "text": "Good to have you here."
  }'`,
    },
    {
      name: 'Python',
      language: 'python',
      code: `import os, requests

env = os.environ
requests.post(
    env["FLARE_API_URL"] + "/v1/emails",
    headers={
        "Authorization": "Bearer " + env["FLARE_API_KEY"],
        "X-Environment-Id": env["FLARE_ENVIRONMENT_ID"],
        "Idempotency-Key": "welcome-1",
    },
    json={
        "from": "${from}",
        "to": "reader@example.com",
        "subject": "Welcome",
        "text": "Good to have you here.",
    },
)`,
    },
  ];
}
