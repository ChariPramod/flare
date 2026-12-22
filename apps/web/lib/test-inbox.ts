import type { RequestSample } from './request-code';

const domain = 'flare.test';
export const simulated = [
  { address: `delivered@${domain}`, title: 'It arrives', detail: 'Sent, then delivered.' },
  {
    address: `bounced@${domain}`,
    title: 'It bounces',
    detail: 'The recipient’s server says that the address does not exist.',
  },
  {
    address: `complained@${domain}`,
    title: 'It is marked as spam',
    detail: 'Delivered, then the person reports it.',
  },
  {
    address: `delayed@${domain}`,
    title: 'It is late',
    detail: 'The recipient’s server is busy, so the email stays on its way.',
  },
  {
    address: `failed@${domain}`,
    title: 'It never leaves',
    detail: 'Flare could not hand the email over.',
  },
  {
    address: `suppressed@${domain}`,
    title: 'It is blocked',
    detail: 'As if the address were on the suppression list. It shows under Sent emails only.',
  },
];

export type Awaited = { to: string; subject?: string | null; code?: boolean; link?: string };

const quoted = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const template = (text: string) => text.replaceAll(/[\\`$]/g, '\\$&');

export function waitCode(
  api: string,
  { to, subject, code, link }: Awaited,
): [RequestSample, ...RequestSample[]] {
  const at = to.lastIndexOf('@');
  const [name, host] = [to.slice(0, at).split('+')[0]!, to.slice(at + 1)];
  const python = JSON.stringify;
  const node = [
    "import assert from 'node:assert/strict';",
    "import { test } from 'node:test';",
    '',
    "test('the email arrives', async () => {",
    `  const to = \`${template(name)}+\${Date.now()}@${host}\`;`,
    '  await signUp(to);',
    '',
    "  const query = new URLSearchParams({ to, timeout: '30' });",
    `  const response = await fetch(\`${template(api)}/test-inbox/wait?\${query}\`, {`,
    '    headers: { Authorization: `Bearer ${process.env.FLARE_API_KEY}` },',
    '  });',
    '  const email = await response.json();',
    '  assert.equal(response.status, 200, email.message);',
    ...(subject ? [`  assert.equal(email.subject, ${quoted(subject)});`] : []),
    ...(code ? ["  assert.ok(email.codes[0], 'the email has a code');"] : []),
    ...(link ? [`  assert.ok(email.links.find((link) => link.text === ${quoted(link)}));`] : []),
    '});',
  ];
  const pytest = [
    'import os, time, requests',
    '',
    'def test_the_email_arrives():',
    `    to = f"${name}+{time.time_ns()}@${host}"`,
    '    sign_up(to)',
    '',
    '    response = requests.get(',
    `        ${python(`${api}/test-inbox/wait`)},`,
    '        params={"to": to, "timeout": 30},',
    '        headers={"Authorization": "Bearer " + os.environ["FLARE_API_KEY"]},',
    '    )',
    '    email = response.json()',
    '    assert response.status_code == 200, email["message"]',
    ...(subject ? [`    assert email["subject"] == ${python(subject)}`] : []),
    ...(code ? ['    assert email["codes"]'] : []),
    ...(link ? [`    assert any(link["text"] == ${python(link)} for link in email["links"])`] : []),
  ];
  const curl = [
    `curl -G "${api}/test-inbox/wait"`,
    '  -H "Authorization: Bearer $FLARE_API_KEY"',
    `  --data-urlencode "to=${to}"`,
    '  -d "timeout=30"',
  ];
  return [
    { name: 'Node', language: 'ts', code: node.join('\n') },
    { name: 'cURL', language: 'bash', code: curl.join(' \\\n') },
    { name: 'Python', language: 'python', code: pytest.join('\n') },
  ];
}
