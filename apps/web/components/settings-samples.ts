type Sample = { name: string; language: string; code: string };

const places = (address?: string) => ({
  node: address ? `'${address}/emails'` : '`${process.env.FLARE_API_URL}/emails`',
  curl: `"${address ?? '$FLARE_API_URL'}/emails"`,
  python: address ? `"${address}/emails"` : 'os.environ["FLARE_API_URL"] + "/emails"',
});

const runNode = '// Run: node --env-file=.env first.mjs';
const runCurl = '# Before: source .env';
const runPython = `# Before: pip install requests
# Run: set -a; source .env; set +a; python3 first.py`;

export function firstRequest({
  address,
  from,
  to,
}: {
  address?: string;
  from: string;
  to: string;
}): [Sample, ...Sample[]] {
  const place = places(address);
  return [
    {
      name: 'Node',
      language: 'ts',
      code: `${runNode}
const response = await fetch(${place.node}, {
  method: 'POST',
  headers: {
    Authorization: \`Bearer \${process.env.FLARE_API_KEY}\`,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({
    from: '${from}',
    to: '${to}',
    subject: 'First email from Flare',
    text: 'It works.',
  }),
});
console.log(response.status, await response.json());`,
    },
    {
      name: 'cURL',
      language: 'bash',
      code: `${runCurl}
curl ${place.curl} \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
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
      code: `${runPython}
import os, requests

response = requests.post(
    ${place.python},
    headers={"Authorization": "Bearer " + os.environ["FLARE_API_KEY"]},
    json={
        "from": "${from}",
        "to": "${to}",
        "subject": "First email from Flare",
        "text": "It works.",
    },
)
print(response.status_code, response.json())`,
    },
  ];
}

export function firstRead({ address }: { address?: string }): Sample[] {
  const place = places(address);
  return [
    {
      name: 'Node',
      language: 'ts',
      code: `${runNode}
const response = await fetch(${place.node}, {
  headers: { Authorization: \`Bearer \${process.env.FLARE_API_KEY}\` },
});
console.log(response.status, await response.json());`,
    },
    {
      name: 'cURL',
      language: 'bash',
      code: `${runCurl}
curl ${place.curl} \\
  -H "Authorization: Bearer $FLARE_API_KEY"`,
    },
    {
      name: 'Python',
      language: 'python',
      code: `${runPython}
import os, requests

response = requests.get(
    ${place.python},
    headers={"Authorization": "Bearer " + os.environ["FLARE_API_KEY"]},
)
print(response.status_code, response.json())`,
    },
  ];
}
