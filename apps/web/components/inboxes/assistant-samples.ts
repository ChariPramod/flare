import type { RequestSample } from '../../lib/request-code';

export function answerSamples({
  address,
  environment,
  inbox,
  label,
}: {
  address: string;
  environment: string;
  inbox: string;
  label: string;
}): [RequestSample, ...RequestSample[]] {
  const base = `${address}/inboxes/${inbox}/agent`;
  return [
    {
      name: 'Node',
      language: 'ts',
      code: `const base = '${base}';
const headers = {
  Authorization: \`Bearer \${process.env.FLARE_API_KEY}\`,
  'X-Environment-Id': '${environment}',
  'Content-Type': 'application/json',
};

const claim = await (await fetch(\`\${base}/claim\`, { method: 'POST', headers })).json();

if (claim.claim_id) {
  const text = await writeAnswer(claim.email, claim.instructions, claim.tone);
  await fetch(\`\${base}/drafts\`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      claim_id: claim.claim_id,
      text,
      ...(claim.actions.includes('add_labels') && { labels: ['${label}'] }),
    }),
  });
}`,
    },
    {
      name: 'cURL',
      language: 'bash',
      code: `curl -X POST "${base}/claim" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}"

curl -X POST "${base}/drafts" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}" \\
  -H "Content-Type: application/json" \\
  -d '{
    "claim_id": "<claim_id>",
    "text": "Hello, your order left today.",
    "labels": ["${label}"]
  }'`,
    },
    {
      name: 'Python',
      language: 'python',
      code: `import os, requests

base = "${base}"
headers = {
    "Authorization": "Bearer " + os.environ["FLARE_API_KEY"],
    "X-Environment-Id": "${environment}",
}

claim = requests.post(base + "/claim", headers=headers).json()

if claim["claim_id"]:
    text = write_answer(claim["email"], claim["instructions"], claim["tone"])
    answer = {"claim_id": claim["claim_id"], "text": text}
    if "add_labels" in claim["actions"]:
        answer["labels"] = ["${label}"]
    requests.post(base + "/drafts", headers=headers, json=answer)`,
    },
  ];
}
