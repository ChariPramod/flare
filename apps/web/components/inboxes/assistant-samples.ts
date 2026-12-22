export function answerSamples({
  address,
  environment,
  inbox,
}: {
  address: string;
  environment: string;
  inbox: string;
}) {
  const base = `${address}/inboxes/${inbox}/agent`;
  return [
    {
      name: 'Node',
      code: `const base = '${base}';
const headers = {
  Authorization: \`Bearer \${process.env.FLARE_API_KEY}\`,
  'X-Environment-Id': '${environment}',
  'Content-Type': 'application/json',
};

const settings = await (await fetch(base, { headers })).json();
const claim = await (await fetch(\`\${base}/claim\`, { method: 'POST', headers })).json();

if (claim.claim_id) {
  const text = await writeAnswer(claim.email, settings.instructions, settings.tone);
  await fetch(\`\${base}/drafts\`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ claim_id: claim.claim_id, text }),
  });
}`,
    },
    {
      name: 'cURL',
      code: `curl -X POST "${base}/claim" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}"

curl -X POST "${base}/drafts" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}" \\
  -H "Content-Type: application/json" \\
  -d '{ "claim_id": "<claim_id>", "text": "Hello, your order left today." }'`,
    },
    {
      name: 'Python',
      code: `import os, requests

base = "${base}"
headers = {
    "Authorization": "Bearer " + os.environ["FLARE_API_KEY"],
    "X-Environment-Id": "${environment}",
}

settings = requests.get(base, headers=headers).json()
claim = requests.post(base + "/claim", headers=headers).json()

if claim["claim_id"]:
    text = write_answer(claim["email"], settings["instructions"], settings["tone"])
    requests.post(
        base + "/drafts",
        headers=headers,
        json={"claim_id": claim["claim_id"], "text": text},
    )`,
    },
  ];
}
