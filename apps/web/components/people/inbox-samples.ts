export function inboxSamples({
  api,
  environment,
  subscriber,
}: {
  api: string;
  environment: string;
  subscriber: string;
}) {
  const base = api.replace(/\/+$/, '');
  const token = `${base}/v1/subscribers/${encodeURIComponent(subscriber)}/inbox-token`;
  const curl = `# On your server: a token for this one person, good for 24 hours
curl "${token}" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}"

# With that token, from anywhere
curl "${base}/inbox/notifications?status=unread" \\
  -H "Authorization: Bearer $INBOX_TOKEN"

curl "${base}/inbox/unread-count" \\
  -H "Authorization: Bearer $INBOX_TOKEN"

curl -X PATCH "${base}/inbox/notifications/$NOTIFICATION_ID" \\
  -H "Authorization: Bearer $INBOX_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{ "read": true }'

# Stays open and prints each change as it happens
curl -N "${base}/inbox/stream" \\
  -H "Authorization: Bearer $INBOX_TOKEN"`;
  const fetchCode = `// On your server: a token for this one person, good for 24 hours
const answer = await fetch(
  '${token}',
  {
    headers: {
      Authorization: \`Bearer \${process.env.FLARE_API_KEY}\`,
      'X-Environment-Id': '${environment}',
    },
  },
);
const { token } = await answer.json();

// In the browser, with that token
const inbox = (path, init) =>
  fetch(\`${base}/inbox/\${path}\`, {
    ...init,
    headers: {
      Authorization: \`Bearer \${token}\`,
      'Content-Type': 'application/json',
    },
  });

const { data } = await (await inbox('notifications?status=unread')).json();
await inbox(\`notifications/\${data[0].id}\`, {
  method: 'PATCH',
  body: JSON.stringify({ read: true }),
});

// Live changes: each one arrives as a "notification" event
const stream = await inbox('stream');
const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
while (true) {
  const { value, done } = await reader.read();
  if (done) break;
  console.log(value);
}`;
  return [
    { name: 'fetch', language: 'JavaScript', code: fetchCode },
    { name: 'cURL', language: 'Shell', code: curl },
  ];
}
