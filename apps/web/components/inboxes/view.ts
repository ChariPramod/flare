export const folders = [
  ['inbox', 'Inbox'],
  ['approve', 'To approve'],
  ['drafts', 'Drafts'],
  ['sent', 'Sent'],
  ['archive', 'Archive'],
  ['spam', 'Spam'],
  ['trash', 'Trash'],
] as const;
export type Folder = (typeof folders)[number][0];
export const writing = ['reply', 'all', 'forward', 'new'] as const;
export type Write = (typeof writing)[number];

export type View = {
  folder: Folder;
  q: string;
  from: string;
  to: string;
  assignee: string;
  labels: string[];
  unread: boolean;
  attachment: boolean;
  start: string;
  end: string;
  thread: string;
  draft: string;
  write: Write | '';
  email: string;
};

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const day = /^\d{4}-\d{2}-\d{2}$/;
const one = <T extends string>(value: string | null, known: readonly T[]) =>
  known.find((item) => item === value);

export function readView(params: { get: (name: string) => string | null }): View {
  const text = (name: string) => params.get(name)?.trim() ?? '';
  const id = (name: string) => (uuid.test(text(name)) ? text(name) : '');
  const date = (name: string) => (day.test(text(name)) ? text(name) : '');
  return {
    folder:
      one(
        params.get('folder'),
        folders.map(([name]) => name),
      ) ?? 'inbox',
    q: text('q'),
    from: text('from'),
    to: text('to'),
    assignee: text('assignee'),
    labels: text('labels')
      .split(',')
      .filter((value) => uuid.test(value)),
    unread: params.get('unread') === 'yes',
    attachment: params.get('files') === 'yes',
    start: date('start'),
    end: date('end'),
    thread: id('thread'),
    draft: id('draft'),
    write: one(params.get('write'), writing) ?? '',
    email: id('email'),
  };
}

export function viewParams(patch: Partial<View>): Record<string, string> {
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'folder') params.folder = value === 'inbox' ? '' : String(value);
    else if (key === 'attachment') params.files = value ? 'yes' : '';
    else if (Array.isArray(value)) params[key] = value.join(',');
    else params[key] = typeof value === 'boolean' ? (value ? 'yes' : '') : value;
  }
  return params;
}

export const closed = { thread: '', draft: '', write: '', email: '' } as const;
export const noFilters = {
  from: '',
  to: '',
  assignee: '',
  labels: [],
  unread: false,
  attachment: false,
  start: '',
  end: '',
} satisfies Partial<View>;

export const filterCount = (view: View) =>
  [view.from, view.to, view.assignee, view.unread, view.attachment, view.start, view.end].filter(
    Boolean,
  ).length + view.labels.length;

const everywhere = 'inbox,archive,sent';
export const searchesWide = (view: View) =>
  Boolean(view.q) && ['inbox', 'archive', 'sent'].includes(view.folder);

export function threadsQuery(view: View, limit: number, after?: string) {
  const query = new URLSearchParams({ limit: String(limit) });
  query.set('folders', searchesWide(view) ? everywhere : view.folder);
  if (view.labels.length) query.set('labels', view.labels.join(','));
  if (view.assignee) query.set('assignee', view.assignee);
  if (view.unread) query.set('read', 'false');
  if (view.q) query.set('query', view.q);
  if (view.from) query.set('from', view.from);
  if (view.to) query.set('to', view.to);
  if (view.attachment) query.set('has_attachment', 'true');
  if (view.start) query.set('start_date', new Date(`${view.start}T00:00:00`).toISOString());
  if (view.end) query.set('end_date', new Date(`${view.end}T23:59:59.999`).toISOString());
  if (after) query.set('after', after);
  const search = view.q || view.from || view.to || view.attachment || view.start || view.end;
  return `threads${search ? '/search' : ''}?${query}`;
}
