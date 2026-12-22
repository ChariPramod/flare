import { randomUUID } from 'node:crypto';
import { testerId } from './workspace-view.js';

type Row = Record<string, unknown>;
type Label = { id: string; name: string; color: string };
type Email = Row & {
  id: string;
  direction: 'inbound' | 'outbound';
  from: string;
  to: string[];
  cc: string[];
  read: boolean;
  text: string | null;
  received_at: string;
  email_id: string | null;
  last_event: string | null;
  attachments: { id: string; filename: string; size: number }[];
};
type Member = { id: string; name: string; email: string };
type StoredFile = { id: string; filename: string; content_type: string; size: number };
type Thread = {
  id: string;
  assignee?: Member;
  subject: string | null;
  folder: string;
  labels: string[];
  emails: Email[];
};
type Draft = Row & {
  id: string;
  to: string[];
  cc: string[];
  thread_id: string | null;
  reply_to_email_id: string | null;
  text: string | null;
  html: string | null;
  needs_approval: boolean;
  attachments: StoredFile[];
};
type Inbox = {
  id: string;
  name: string;
  email_address: string;
  from_name: string | null;
  receiving_address: string | null;
  created_at: string;
};
export type InboxesAnswer = { body: unknown; status?: number };

const id = (last: number) => `00000000-0000-4000-8000-0000000009${String(last).padStart(2, '0')}`;
export const inboxIds = {
  support: id(1),
  order: id(11),
  news: id(12),
  invoice: id(13),
  urgent: id(31),
  answer: id(41),
  tess: id(51),
};
export const inboxTeam: Member[] = [
  { id: testerId, name: 'Browser Tester', email: 'tester@example.test' },
  { id: inboxIds.tess, name: 'Tess Stock', email: 'tess@example.test' },
];
const tester = { type: 'person', id: testerId, name: 'Browser Tester' };
const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const failure = (status: number, name: string, message: string, hint?: string): InboxesAnswer => ({
  status,
  body: { statusCode: status, name, message, ...(hint && { hint }) },
});
const list = (data: unknown[]): InboxesAnswer => ({
  body: { object: 'list', has_more: false, data },
});
const mail = ({ id: given = randomUUID(), ...values }: Partial<Email>): Email => ({
  id: given,
  direction: 'inbound',
  from: 'Ana Customer <ana@example.test>',
  to: ['support@mail.acme.test'],
  cc: [],
  bcc: [],
  reply_to: [],
  subject: null,
  message_id: null,
  attachments: [],
  read: false,
  received_at: at(5),
  email_id: values.direction === 'outbound' ? given : null,
  last_event: values.direction === 'outbound' ? 'delivered' : null,
  html: null,
  text: null,
  reply_text: null,
  ...values,
});

let filled = false;
let inboxes: Inbox[] = [];
let threads: Thread[] = [];
let labels: Label[] = [];
let drafts: Draft[] = [];
let agent: Row = {};
let sent = new Map<string, string>();
let sends = 0;

export function resetInboxesFixture() {
  filled = false;
  inboxes = [];
  threads = [];
  labels = [];
  drafts = [];
  agent = {
    instructions: null,
    tone: null,
    actions: ['draft_reply', 'forward_thread'],
    auto_send: false,
    include_read: false,
  };
  sent = new Map();
  sends = 0;
}
resetInboxesFixture();

function fill() {
  filled = true;
  inboxes = [
    {
      id: inboxIds.support,
      name: 'Support',
      email_address: 'support@mail.acme.test',
      from_name: 'Acme Support',
      receiving_address: null,
      created_at: at(9000),
    },
  ];
  labels = [{ id: inboxIds.urgent, name: 'Urgent', color: '#E5484D' }];
  const first = 'The parcel came with two broken cups.';
  threads = [
    {
      id: inboxIds.order,
      subject: 'Order 48213 arrived broken',
      folder: 'inbox',
      labels: [],
      emails: [
        mail({ id: id(21), text: first, reply_text: first, read: true, received_at: at(300) }),
        mail({
          id: id(22),
          direction: 'outbound',
          from: 'Acme Support <support@mail.acme.test>',
          to: ['ana@example.test'],
          text: 'Sorry about that. Which ones?',
          last_event: 'bounced',
          read: true,
          received_at: at(200),
        }),
        mail({
          id: id(23),
          cc: ['Ben Stock <ben@example.test>'],
          text: 'The two blue ones.\n\nOn Monday Acme wrote:\n> Which ones?',
          reply_text: 'The two blue ones.',
          received_at: at(20),
        }),
      ],
    },
    {
      id: inboxIds.news,
      subject: 'Fresh beans this week',
      folder: 'inbox',
      labels: [],
      emails: [
        mail({
          id: id(24),
          from: 'Bean Weekly <news@beans.example>',
          subject: 'Fresh beans this week',
          text: 'Fresh beans arrived.',
          html: '<table><tr><td><h1>Fresh beans</h1><img src="https://img.example/pixel.png" height="90"><script>parent.document.title="taken"</script><img src="x" onerror="parent.document.title=1"><a href="https://shop.example/beans">Open the shop</a><form action="https://bad.example"><input name="password"></form></td></tr></table>',
          received_at: at(40),
        }),
      ],
    },
    {
      id: inboxIds.invoice,
      subject: 'Invoice for October',
      folder: 'inbox',
      labels: [inboxIds.urgent],
      emails: [
        mail({
          id: id(25),
          from: 'Priya Raman <priya@example.test>',
          text: 'We did not get the invoice.',
          reply_text: 'We did not get the invoice.',
          read: true,
          received_at: at(60),
        }),
      ],
    },
  ];
  drafts = [
    {
      id: inboxIds.answer,
      type: 'reply',
      author: 'agent',
      created_by: { type: 'api_key', id: id(42), name: 'Answer robot' },
      needs_approval: true,
      to: ['priya@example.test'],
      cc: [],
      bcc: [],
      subject: null,
      thread_id: inboxIds.invoice,
      reply_to_email_id: id(25),
      text: 'The invoice is in your account now.',
      html: null,
      attachments: [],
      updated_at: at(10),
    },
  ];
}

const lastOf = (thread: Thread) => thread.emails.at(-1)!;
const isUnread = (thread: Thread) => thread.emails.some((email) => !email.read);
const labelsOf = (thread: Thread) => labels.filter((label) => thread.labels.includes(label.id));
const threadDetail = (thread: Thread) => ({
  object: 'inbox_thread',
  id: thread.id,
  subject: thread.subject,
  folder: thread.folder,
  labels: labelsOf(thread),
  read: !isUnread(thread),
  assignee: thread.assignee ?? null,
});
const threadRow = (thread: Thread) => {
  const last = thread.emails.filter((email) => !email.forwarded).at(-1) ?? lastOf(thread);
  const { object: _object, ...detail } = threadDetail(thread);
  const latest = lastOf(thread);
  return {
    ...detail,
    snippet: ((latest.reply_text as string | null) ?? latest.text)?.replace(/\s+/g, ' ') ?? null,
    from: last.from,
    to: last.to,
    cc: last.cc,
    bcc: [],
    email_count: thread.emails.length,
    has_attachment: thread.emails.some((email) => email.attachments.length > 0),
    has_draft: drafts.some((draft) => draft.thread_id === thread.id),
    received_at: latest.received_at,
  };
};
const beginnings = (text: string, query: string) => {
  const words = text.toLowerCase().split(/\W+/);
  return query.split(/\s+/).every((wanted) => words.some((word) => word.startsWith(wanted)));
};
const inboxRow = (inbox: Inbox) => {
  const own = inbox.id === inboxIds.support ? threads : [];
  const { receiving_address: _address, ...row } = inbox;
  return {
    ...row,
    updated_at: inbox.created_at,
    unread: own.filter((thread) => thread.folder === 'inbox' && isUnread(thread)).length,
    last_received: own.length ? lastOf(own[0]!).received_at : null,
  };
};
const inboxDetail = (inbox: Inbox) => ({
  object: 'inbox',
  ...inboxRow(inbox),
  domain_id: id(90),
  drafts: inbox.id === inboxIds.support ? drafts.length : 0,
  receiving_address: inbox.receiving_address,
});
const draftRow = ({ text, html, ...draft }: Draft) => ({
  ...draft,
  snippet: text?.slice(0, 120) ?? html?.replace(/<[^>]+>/g, ' ') ?? null,
});

const storeFile = (file: Row): StoredFile => ({
  id: randomUUID(),
  filename: String(file.filename),
  content_type: String(file.content_type ?? 'application/octet-stream'),
  size: Buffer.from(String(file.content), 'base64').length,
});

function deliver(thread: Thread | undefined, values: Partial<Email>) {
  sends++;
  const email = mail({
    direction: 'outbound',
    from: 'Acme Support <support@mail.acme.test>',
    read: true,
    received_at: at(0),
    ...values,
  });
  if (thread) thread.emails.push(email);
  else
    threads.unshift({
      id: randomUUID(),
      subject: (values.subject as string) ?? null,
      folder: 'sent',
      labels: [],
      emails: [email],
    });
  return { body: { id: email.id } };
}

export function inboxesFixture(
  path: string,
  method: string,
  body: Row,
  params: URLSearchParams,
  key: string | undefined,
  viewer: boolean,
): InboxesAnswer | undefined {
  if (path === '/fixtures/inboxes') {
    if (method === 'GET') return { body: { sends, drafts, agent, threads } };
    if (body.arrive) {
      threads.unshift({
        id: randomUUID(),
        subject: String(body.arrive),
        folder: 'inbox',
        labels: [],
        emails: [mail({ text: 'Is anybody there?', received_at: at(0) })],
      });
      return { body: {} };
    }
    fill();
    if (body.empty) inboxes = [];
    return { body: {} };
  }
  if (!filled) return undefined;
  if (path === '/domains' && method === 'GET')
    return list([
      {
        object: 'domain',
        id: id(90),
        name: 'mail.acme.test',
        status: 'verified',
        region: 'us-east-1',
        created_at: at(9000),
        capabilities: { sending: 'enabled', receiving: 'disabled' },
      },
    ]);
  const [, section, inboxId, part, partId, action, actionId, last] = path.split('/');
  if (section !== 'inboxes') return undefined;
  if (viewer && method !== 'GET')
    return failure(403, 'invalid_access', 'Your role can read but not change this.');
  if (!inboxId) {
    if (method === 'GET') {
      const rows = inboxes.map(inboxRow);
      const unread_total = rows.reduce((sum, row) => sum + row.unread, 0);
      return {
        body: {
          object: 'list',
          has_more: false,
          data: rows,
          ...(params.get('include') === 'unread_total' && { unread_total }),
        },
      };
    }
    if (!body.forwarding)
      return failure(
        422,
        'validation_error',
        'The `mail.acme.test` domain does not have receiving enabled.',
        'Send `forwarding: true` to keep its mail where it is.',
      );
    const address = String(body.email_address);
    const inbox = {
      id: id(2),
      name: String(body.name ?? address),
      email_address: address,
      from_name: null,
      receiving_address: 'in-7f3a@inbound.flare.test',
      created_at: at(0),
    };
    inboxes.push(inbox);
    return { body: { object: 'inbox', id: inbox.id }, status: 201 };
  }
  const inbox = inboxes.find((item) => item.id === inboxId);
  if (!inbox) return failure(404, 'not_found', 'Inbox not found');
  const own = inboxId === inboxIds.support ? threads : [];
  if (!part) {
    if (method === 'GET') return { body: inboxDetail(inbox) };
    if (method === 'PATCH') Object.assign(inbox, body);
    if (method === 'DELETE') inboxes = inboxes.filter((item) => item !== inbox);
    return {
      body: { object: 'inbox', id: inbox.id, ...(method === 'DELETE' && { deleted: true }) },
    };
  }
  if (part === 'agent') {
    const settings = { object: 'inbox_agent', id: id(60) };
    if (method === 'GET') return { body: { ...settings, ...agent } };
    Object.assign(agent, body);
    return { body: settings };
  }
  if (part === 'labels') {
    if (method === 'GET') return list(labels.map((label) => ({ ...label, created_at: at(9000) })));
    if (method === 'POST') {
      const label = { id: randomUUID(), name: String(body.name), color: String(body.color) };
      labels.push(label);
      return { body: { object: 'inbox_label', id: label.id }, status: 201 };
    }
    labels = labels.filter((label) => label.id !== partId);
    return { body: { object: 'inbox_label', id: partId, deleted: true } };
  }
  if (part === 'drafts') {
    if (!partId && method === 'GET')
      return list(inboxId === inboxIds.support ? drafts.map(draftRow) : []);
    if (!partId) {
      const known = drafts.find(
        (draft) => body.reply_to_email_id && draft.reply_to_email_id === body.reply_to_email_id,
      );
      if (known) return { body: { object: 'inbox_draft', id: known.id } };
      const draft = {
        id: randomUUID(),
        type: body.thread_id ? 'reply' : 'standalone',
        author: 'user',
        created_by: tester,
        needs_approval: false,
        to: [],
        cc: [],
        bcc: [],
        subject: null,
        thread_id: null,
        reply_to_email_id: null,
        text: null,
        html: null,
        ...body,
        attachments: ((body.attachments ?? []) as Row[]).map(storeFile),
        updated_at: at(0),
      } as Draft;
      drafts.unshift(draft);
      return { body: { object: 'inbox_draft', id: draft.id }, status: 201 };
    }
    const draft = drafts.find((item) => item.id === partId);
    if (action === 'send') {
      if (key && sent.has(key)) return { body: { id: sent.get(key) } };
      if (!draft) return failure(409, 'validation_error', 'This draft was already sent.');
      const answer = deliver(
        own.find((thread) => thread.id === draft.thread_id),
        {
          to: draft.to,
          cc: draft.cc,
          text: draft.text,
          reply_text: draft.text,
          html: draft.html,
          subject: draft.subject,
          attachments: draft.attachments,
        },
      );
      if (key) sent.set(key, answer.body.id);
      drafts = drafts.filter((item) => item !== draft);
      return answer;
    }
    if (!draft) return failure(404, 'not_found', 'Draft not found');
    if (action === 'attachments' && method === 'POST') {
      if (body.filename === 'refused.bin')
        return failure(422, 'invalid_attachment', 'The files of a draft must total less.');
      const file = storeFile(body);
      draft.attachments.push(file);
      return { body: { object: 'attachment', ...file }, status: 201 };
    }
    if (action === 'attachments') {
      const file = draft.attachments.find((item) => item.id === actionId);
      if (!file) return failure(404, 'not_found', 'Attachment not found');
      if (method === 'GET')
        return {
          body: {
            object: 'attachment',
            ...file,
            download_url: `https://files.example.test/${file.id}/${file.filename}`,
            expires_at: at(-60),
          },
        };
      draft.attachments = draft.attachments.filter((item) => item !== file);
      return { body: { object: 'attachment', id: file.id, deleted: true } };
    }
    if (method === 'GET')
      return { body: { object: 'inbox_draft', email_id: null, created_at: at(60), ...draft } };
    if (method === 'PATCH') {
      const { attachments: files, ...values } = body;
      Object.assign(draft, values, { updated_at: at(0) });
      if (files) draft.attachments = (files as Row[]).map(storeFile);
    }
    if (method === 'DELETE') drafts = drafts.filter((item) => item !== draft);
    return {
      body: {
        object: 'inbox_draft',
        id: draft.id,
        ...(method === 'DELETE' && { deleted: true }),
      },
    };
  }
  if (part !== 'threads') return failure(404, 'not_found', 'Route not found');
  if (!partId || partId === 'search') {
    const folders = (params.get('folders') ?? 'inbox').split(',');
    const wanted = params.get('labels')?.split(',') ?? [];
    const words = params.get('query')?.toLowerCase();
    const from = params.get('from')?.toLowerCase();
    const assignee = params.get('assignee');
    return list(
      own
        .filter((thread) => folders.includes(thread.folder))
        .filter((thread) => wanted.every((label) => thread.labels.includes(label)))
        .filter((thread) => params.get('read') !== 'false' || isUnread(thread))
        .filter((thread) => !assignee || (thread.assignee?.email ?? 'none') === assignee)
        .filter((thread) => !from || lastOf(thread).from.toLowerCase().includes(from))
        .filter(
          (thread) =>
            !words ||
            beginnings(
              `${thread.subject} ${thread.emails.map((email) => email.text).join(' ')}`,
              words,
            ),
        )
        .map((thread) => ({
          ...threadRow(thread),
          ...(partId && { matched_email_id: lastOf(thread).id }),
        })),
    );
  }
  const thread = own.find((item) => item.id === partId);
  if (!thread) return failure(404, 'not_found', 'Thread not found');
  if (action === 'labels') {
    if (method === 'POST') thread.labels.push(...(body.labels as string[]));
    else thread.labels = thread.labels.filter((label) => label !== actionId);
    return { body: { object: 'list', data: labelsOf(thread) } };
  }
  if (action === 'emails' && last === 'forward')
    return deliver(thread, {
      to: body.to as string[],
      text: (body.text as string) ?? 'Forwarded',
      reply_text: (body.text as string) ?? null,
      forwarded: true,
      attachments: ((body.attachments ?? []) as Row[]).map(storeFile),
    });
  if (action === 'emails')
    return list(thread.emails.map(({ forwarded: _forwarded, ...email }) => email));
  if (method === 'PATCH') {
    if ('assignee' in body) {
      const member = inboxTeam.find(({ email }) => email === body.assignee);
      if (body.assignee && !member)
        return failure(
          422,
          'validation_error',
          'The `assignee` must be the email address of a member of your team.',
        );
      thread.assignee = member;
    }
    if (typeof body.folder === 'string') thread.folder = body.folder;
    if (body.read === true) for (const email of thread.emails) email.read = true;
    if (body.read === false) lastOf(thread).read = false;
  }
  return { body: threadDetail(thread) };
}
