import { randomUUID } from 'node:crypto';

type Row = Record<string, unknown>;
type Person = { id: string; name: string };
export type AudienceStores = {
  contacts: Map<string, Row>;
  broadcasts: Map<string, Row>;
  templates: Map<string, Row>;
  lists: Map<string, { id: string; name: string; members: Set<string> }>;
  user: Person;
  statusOf: (contact: Row) => string;
  inSegment: (contact: Row, segment: string) => boolean;
};
export type AudienceAnswer = { body: unknown; status?: number; csv?: boolean };

const failure = (
  status: number,
  name: string,
  message: string,
  more: Row = {},
): AudienceAnswer => ({
  status,
  body: { statusCode: status, name, message, ...more },
});
const missing = (what: string) => failure(404, 'not_found', `${what} not found`);
const list = (data: unknown[], has_more = false): AudienceAnswer => ({
  body: { object: 'list', has_more, data },
});
const now = () => new Date().toISOString();

let imports: Row[] = [];
export function resetAudienceFixture() {
  imports = [];
}

function page(rows: Row[], params: URLSearchParams): AudienceAnswer {
  const size = Number(params.get('limit') ?? 20);
  const placeOf = (name: string) => rows.findIndex(({ id }) => id === params.get(name));
  const before = placeOf('before');
  if (before >= 0) return list(rows.slice(Math.max(0, before - size), before), before > size);
  const start = placeOf('after') + 1;
  return list(rows.slice(start, start + size), rows.length > start + size);
}

function contactsApi(
  parts: string[],
  method: string,
  body: Row,
  params: URLSearchParams,
  { contacts, lists, statusOf, inSegment }: AudienceStores,
): AudienceAnswer | undefined {
  const [id, action] = parts;
  const active = () => [...contacts.values()].filter((contact) => !contact.deleted_at);
  const segmentsOf = (contact: Row) =>
    [...lists.values()]
      .filter(({ members }) => members.has(String(contact.id)))
      .map(({ id, name }) => ({ id, name }));
  const line = (contact: Row) => ({
    id: contact.id,
    email: contact.email,
    first_name: contact.first_name ?? null,
    last_name: contact.last_name ?? null,
    unsubscribed: contact.unsubscribed ?? false,
    created_at: contact.created_at,
    consent_source: contact.consent_source ?? 'dashboard',
    segments: segmentsOf(contact),
    opens: contact.opens ?? 0,
    clicks: contact.clicks ?? 0,
    last_activity_at: contact.last_activity_at ?? null,
  });
  const matching = (read: (name: string) => string | null | undefined) => {
    const words = (read('search') ?? '').toLowerCase();
    return active().filter(
      (contact) =>
        `${contact.email} ${contact.first_name ?? ''} ${contact.last_name ?? ''}`
          .toLowerCase()
          .includes(words) &&
        (!read('status') || statusOf(contact) === read('status')) &&
        (!read('segment_id') || inSegment(contact, read('segment_id')!)) &&
        (!read('list_id') || lists.get(read('list_id')!)?.members.has(String(contact.id))),
    );
  };
  if (!id || id === 'export') {
    const column = params.get('sort') ?? 'created_at';
    const turn = params.get('order') === 'asc' ? 1 : -1;
    const rows = matching((name) => params.get(name))
      .map((contact, index) => ({ row: line(contact), index }))
      .sort((one, other) => {
        const [a, b] = [one, other].map(({ row }) => row[column as 'opens']) as (string | number)[];
        const order =
          typeof a === 'number' ? a - (b as number) : String(a).localeCompare(String(b));
        return turn * (order || one.index - other.index);
      })
      .map(({ row }) => row);
    if (id) return { csv: true, body: ['email', ...rows.map(({ email }) => email)].join('\r\n') };
    return page(rows as Row[], params);
  }
  if (id === 'growth') {
    const subscribed = active().length;
    const unsubscribed = active().filter((contact) => contact.unsubscribed).length;
    const data = Array.from({ length: 30 }, (_, index) => ({
      date: new Date(Date.now() - (29 - index) * 86_400_000).toISOString().slice(0, 10),
      subscribed: index === 29 ? subscribed : 0,
      unsubscribed: index === 29 ? unsubscribed : 0,
    }));
    return {
      body: {
        object: 'contact_growth',
        data,
        totals: { subscribed, unsubscribed, net: subscribed - unsubscribed },
        previous: { subscribed: 0, unsubscribed: 0, net: 0 },
      },
    };
  }
  if (id === 'bulk') {
    const filter = body.filter as Record<string, string> | undefined;
    const chosen = filter
      ? matching((name) => filter[name])
      : (body.ids as string[]).flatMap((id) => contacts.get(id) ?? []);
    if (body.dry_run) return { body: { object: 'contact_bulk', matched: chosen.length } };
    const members = lists.get(String(body.segment_id))?.members;
    let changed = 0;
    for (const contact of chosen) {
      const id = String(contact.id);
      if (body.action === 'unsubscribe') {
        if (contact.unsubscribed) continue;
        contact.unsubscribed = true;
      } else if (body.action === 'delete') contact.deleted_at = now();
      else if (body.action === 'add_to_segment') {
        if (!members || members.has(id)) continue;
        members.add(id);
      } else if (!members?.delete(id)) continue;
      changed++;
    }
    return {
      body: {
        object: 'contact_bulk',
        changed,
        has_more: false,
        data: chosen.map(({ id }) => ({ id })),
      },
    };
  }
  if (id === 'imports') {
    if (!action && method === 'GET')
      return list(imports.slice(0, Number(params.get('limit') ?? 20)));
    if (!action) {
      const run = {
        object: 'contact_import',
        id: randomUUID(),
        status: 'in_progress',
        created_at: now(),
        completed_at: null,
        counts: { total: 9000, created: 4200, updated: 0, skipped: 0, failed: 1 },
      };
      imports.unshift(run);
      return { body: { object: 'contact_import', id: run.id }, status: 201 };
    }
    const run = imports.find((item) => item.id === action);
    if (!run) return missing('Import');
    if (parts[2] === 'cancel') Object.assign(run, { status: 'canceled', completed_at: now() });
    if (parts[2] === 'errors')
      return { csv: true, body: 'row,email,message\r\n7,not-an-address,The address is not valid.' };
    return { body: run };
  }
  const contact = contacts.get(id);
  if (!contact || contact.deleted_at) return missing('Contact');
  if (action === 'activity')
    return list([
      {
        id: randomUUID(),
        type: 'email.opened',
        created_at: now(),
        email: { id: randomUUID(), subject: 'The October letter' },
      },
      { id: randomUUID(), type: 'contact.subscribed', created_at: contact.created_at },
    ]);
  if (action === 'erase') {
    contacts.delete(id);
    return {
      body: {
        object: 'contact_erasure',
        id,
        removed: { emails: 2 },
        kept: {
          suppression: null,
          audit_logs: 1,
          received_emails: 0,
          subscribers: 0,
          opt_out: Boolean(contact.unsubscribed),
        },
      },
    };
  }
  return { body: line(contact) };
}

function campaignsApi(
  parts: string[],
  method: string,
  body: Row,
  params: URLSearchParams,
  { broadcasts, templates, contacts, lists, user }: AudienceStores,
): AudienceAnswer | undefined {
  const [id, action] = parts;
  const subjectOf = (row: Row) => templates.get(String(row.template_id))?.subject ?? null;
  const waitingOf = (row: Row) =>
    row.error
      ? {
          reason: row.waiting_reason ?? 'limit',
          message: row.error,
          retry_at: row.retry_at ?? null,
        }
      : null;
  const line = (row: Row) => ({
    object: 'broadcast',
    id: row.id,
    name: row.name,
    subject: subjectOf(row),
    status: row.error ? 'waiting' : row.status,
    created_at: row.created_at ?? now(),
    scheduled_at: row.scheduled_at,
    sent_at: null,
    segment_id: row.list_id ?? row.segment_id,
    audience_id: row.list_id ?? row.segment_id,
    audience: { segment: lists.get(String(row.list_id)) ?? null, topic: null, size: null },
    waiting: waitingOf(row),
    created_by: { id: user.id, name: user.name, type: 'person' },
  });
  const copy = (row: Row, over: Row = {}) => {
    const made: Row = {
      ...row,
      id: randomUUID(),
      name: `${row.name} (copy)`,
      status: 'draft',
      scheduled_at: null,
      ...over,
    };
    broadcasts.set(String(made.id), made);
    return made.id;
  };
  const cancel = (row: Row) => {
    row.status = row.status === 'scheduled' ? 'draft' : 'canceled';
    row.scheduled_at = null;
    row.error = null;
  };
  if (!id) {
    const words = (params.get('q') ?? '').toLowerCase();
    return page(
      [...broadcasts.values()]
        .reverse()
        .map(line)
        .filter((row) => `${row.name} ${row.subject ?? ''}`.toLowerCase().includes(words)),
      params,
    );
  }
  if (id === 'bulk') {
    const data = (body.ids as string[]).map((id) => {
      const row = broadcasts.get(id)!;
      if (body.action === 'duplicate') return { id, new_id: copy(row) };
      if (body.action === 'cancel') {
        cancel(row);
        return { id, canceled: true };
      }
      if (row.status !== 'draft')
        return { id, error: { name: 'validation_error', message: 'Only drafts can be deleted.' } };
      broadcasts.delete(id);
      return { id, deleted: true };
    });
    return { body: { object: 'broadcast_bulk', data } };
  }
  const row = broadcasts.get(id);
  if (!row) return missing('Broadcast');
  if (!action) {
    if (method === 'DELETE') {
      broadcasts.delete(id);
      return { body: { object: 'broadcast', id, deleted: true } };
    }
    if (method === 'PATCH') {
      Object.assign(row, body, { updated_at: now() });
      return { body: { object: 'broadcast', id } };
    }
    return {
      body: {
        ...line(row),
        utm: row.utm ?? null,
        follow_up: row.follow_up ?? null,
        error: row.error,
      },
    };
  }
  if (action === 'send') {
    if (row.status !== 'draft')
      return failure(422, 'validation_error', 'This broadcast is already scheduled.');
    const eligible = [...contacts.values()].some(
      (contact) =>
        !contact.deleted_at &&
        !contact.unsubscribed &&
        (!row.list_id || lists.get(String(row.list_id))?.members.has(String(contact.id))),
    );
    const blocked = row.blocked || !eligible;
    if (blocked && !body.allow_blocked)
      return failure(409, 'campaign_not_ready', 'This broadcast is not ready to send.', {
        hint: 'Fix the `checks`, or send `allow_blocked: true` to send it anyway.',
        checks: [
          {
            id: 'marketing_not_approved',
            severity: 'high',
            title: 'Marketing email is not approved for this organization.',
            detail: 'Marketing email is not approved for this organization.',
            fix: 'Ask the operator of this server for approval.',
          },
        ],
      });
    Object.assign(row, { status: 'scheduled', scheduled_at: body.scheduled_at ?? now() });
    return { body: { object: 'broadcast', id } };
  }
  if (action === 'cancel') {
    cancel(row);
    return { body: { object: 'broadcast', id } };
  }
  if (action === 'follow-up') {
    const made = copy(row, {
      name: `${row.name} (follow-up)`,
      follow_up: { broadcast_id: id, when: body.when },
    });
    return { body: { object: 'broadcast', id: made }, status: 201 };
  }
  if (action === 'devices')
    return {
      body: {
        object: 'broadcast_devices',
        broadcast_id: id,
        opened: 3,
        clicked: 1,
        machine_opened: 2,
        machine_clicked: 0,
        devices: [
          { device: 'mobile', opened: 2, clicked: 1 },
          { device: 'desktop', opened: 1, clicked: 0 },
        ],
        clients: [
          { client: 'Apple Mail', opened: 2, clicked: 1 },
          { client: 'Gmail', opened: 1, clicked: 0 },
        ],
      },
    };
  if (action === 'comparison') {
    const rate = (average: number) => ({ value: average, average, difference: 0 });
    return {
      body: {
        object: 'broadcast_comparison',
        broadcast_id: id,
        compared_with: 4,
        delivery_rate: rate(0.98),
        open_rate: rate(0.4),
        click_rate: rate(0.1),
        bounce_rate: rate(0.02),
        unsubscribe_rate: rate(0.01),
      },
    };
  }
  return undefined;
}

export function audienceFixture(
  path: string,
  method: string,
  body: Row,
  params: URLSearchParams,
  stores: AudienceStores,
): AudienceAnswer | undefined {
  const [, section, ...parts] = path.startsWith('/') ? path.split('/') : [];
  if (section === 'contacts') return contactsApi(parts, method, body, params, stores);
  if (section === 'broadcasts') return campaignsApi(parts, method, body, params, stores);
  return undefined;
}
