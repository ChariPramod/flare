export type ApiCall = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  idempotent?: boolean | string;
};
export type RequestSample = { name: string; language: string; code: string };

const indent = (text: string, by: number) => text.replaceAll('\n', `\n${' '.repeat(by)}`);
const shellSafe = (text: string) => text.replaceAll("'", `'\\''`);

export function pathOf({ path, query = {} }: Pick<ApiCall, 'path' | 'query'>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query))
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  return params.size ? `${path}?${params}` : path;
}

export function pythonOf(value: unknown, depth = 0): string {
  const inner = '    '.repeat(depth + 1);
  const outer = '    '.repeat(depth);
  if (value === null || value === undefined) return 'None';
  if (typeof value === 'boolean') return value ? 'True' : 'False';
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return `[\n${value.map((item) => `${inner}${pythonOf(item, depth + 1)},\n`).join('')}${outer}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (!entries.length) return '{}';
    const lines = entries.map(
      ([key, item]) => `${inner}${JSON.stringify(key)}: ${pythonOf(item, depth + 1)},\n`,
    );
    return `{\n${lines.join('')}${outer}}`;
  }
  return JSON.stringify(value);
}

export function requestCode(call: ApiCall, address?: string): [RequestSample, ...RequestSample[]] {
  const { method = 'GET', body, idempotent = false } = call;
  const path = pathOf(call);
  const sends = body !== undefined;
  const given = typeof idempotent === 'string' && idempotent;
  const json = JSON.stringify(body, null, 2);
  const nodeUrl = address
    ? JSON.stringify(`${address}${path}`).replace(/^"|"$/g, "'")
    : `\`\${process.env.FLARE_API_URL}${path}\``;
  const node = [
    `const response = await fetch(${nodeUrl}, {`,
    ...(method === 'GET' ? [] : [`  method: '${method}',`]),
    '  headers: {',
    '    Authorization: `Bearer ${process.env.FLARE_API_KEY}`,',
    ...(idempotent
      ? [`    'Idempotency-Key': ${given ? JSON.stringify(given) : 'crypto.randomUUID()'},`]
      : []),
    ...(sends ? [`    'Content-Type': 'application/json',`] : []),
    '  },',
    ...(sends ? [`  body: JSON.stringify(${indent(json, 2)}),`] : []),
    '});',
    'console.log(response.status, await response.json());',
  ];
  const curl = [
    `curl ${method === 'GET' || (method === 'POST' && sends) ? '' : `-X ${method} `}"${address ?? '$FLARE_API_URL'}${path}"`,
    '  -H "Authorization: Bearer $FLARE_API_KEY"',
    ...(idempotent
      ? [
          given
            ? `  -H '${shellSafe(`Idempotency-Key: ${given}`)}'`
            : '  -H "Idempotency-Key: $(uuidgen)"',
        ]
      : []),
    ...(sends
      ? ['  -H "Content-Type: application/json"', `  -d '${indent(shellSafe(json), 2)}'`]
      : []),
  ];
  const python = [
    `import os, requests${idempotent && !given ? ', uuid' : ''}`,
    '',
    `response = requests.${method.toLowerCase()}(`,
    `    ${address ? JSON.stringify(address + path) : `os.environ["FLARE_API_URL"] + ${JSON.stringify(path)}`},`,
    '    headers={',
    '        "Authorization": "Bearer " + os.environ["FLARE_API_KEY"],',
    ...(idempotent
      ? [`        "Idempotency-Key": ${given ? JSON.stringify(given) : 'str(uuid.uuid4())'},`]
      : []),
    '    },',
    ...(sends ? [`    json=${pythonOf(body, 1)},`] : []),
    ')',
    'print(response.status_code, response.json())',
  ];
  return [
    { name: 'Node', language: 'ts', code: node.join('\n') },
    { name: 'cURL', language: 'bash', code: curl.join(' \\\n') },
    { name: 'Python', language: 'python', code: python.join('\n') },
  ];
}
