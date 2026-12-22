export const subscriberColumns = [
  'subscriber_id',
  'email',
  'first_name',
  'last_name',
  'phone',
  'avatar',
  'locale',
  'timezone',
] as const;
export type SubscriberInput = Partial<Record<(typeof subscriberColumns)[number], string>>;
export type SubscriberRows = { rows: SubscriberInput[]; ignored: string[]; problem?: string };
export const batchSize = 500;

export function parseCsv(text: string) {
  const separator = (text.split(/\r?\n/, 1)[0] ?? '').includes('\t') ? '\t' : ',';
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  const end = () => {
    rows.at(-1)!.push(cell.trim());
    cell = '';
  };
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!;
    if (quoted) {
      if (char !== '"') cell += char;
      else if (text[at + 1] === '"') cell += text[++at];
      else quoted = false;
    } else if (char === '"' && !cell.trim()) {
      cell = '';
      quoted = true;
    } else if (char === separator) end();
    else if (char === '\n') {
      end();
      rows.push([]);
    } else cell += char;
  }
  end();
  return rows.filter((row) => row.some(Boolean));
}

export function readSubscribers(text: string): SubscriberRows {
  const [head = [], ...lines] = parseCsv(text.replace(/^\uFEFF/, ''));
  const names = head.map((name) =>
    name
      .replace(/([a-z])([A-Z])/g, '$1_$2')
      .toLowerCase()
      .replace(/[\s-]+/g, '_'),
  );
  const known = (name: string) => (subscriberColumns as readonly string[]).includes(name);
  const ignored = head.filter((_, index) => !known(names[index]!));
  if (!names.includes('subscriber_id'))
    return {
      rows: [],
      ignored,
      problem: 'The first line must name the columns, and one of them must be subscriber_id.',
    };
  if (!lines.length)
    return { rows: [], ignored, problem: 'There is no person below the line with column names.' };
  return {
    ignored,
    rows: lines.map((line) =>
      Object.fromEntries(
        names.flatMap((name, index) => (known(name) && line[index] ? [[name, line[index]]] : [])),
      ),
    ),
  };
}
