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
const list = (data: unknown[], has_more = false, more: Row = {}): AudienceAnswer => ({
  body: { object: 'list', has_more, data, ...more },
});
const now = () => new Date().toISOString();

let imports: Row[] = [];
export function resetAudienceFixture() {
  imports = [];
}

function page(rows: Row[], params: URLSearchParams, more: Row = {}): AudienceAnswer {
  const size = Number(params.get('limit') ?? 20);
  const placeOf = (name: string) => rows.findIndex(({ id }) => id === params.get(name));
  const before = placeOf('before');
  if (before >= 0) return list(rows.slice(Math.max(0, before - size), before), before > size, more);
  const start = placeOf('after') + 1;
  return list(rows.slice(start, start + size), rows.length > start + size, more);
}

function contactsApi(
  parts: string[],
  method: string,
  body: Row,
  params: URLSearchParams,
  { contacts, broadcasts, lists, statusOf, inSegment }: AudienceStores,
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
    unsubscribed_at: contact.unsubscribed_at ?? null,
    suppression: contact.blocked_reason
      ? { reason: contact.blocked_reason, created_at: contact.created_at }
      : null,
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
    const include = (params.get('include') ?? '').split(',');
    const typed = (contact: Row) =>
      Object.fromEntries(
        Object.entries((contact.properties ?? {}) as Row).map(([name, value]) => [
          name,
          { type: typeof value, value },
        ]),
      );
    return page(
      include.includes('properties')
        ? rows.map((row) => ({ ...row, properties: typed(contacts.get(String(row.id))!) }))
        : rows,
      params,
      include.includes('total') ? { total: rows.length } : {},
    );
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
      : (body.ids as string[]).flatMap((id): Row[] => {
          const contact = contacts.get(id);
          return contact ? [contact] : [];
        });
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
  if (action === 'activity') {
    const sent = [...broadcasts.values()].at(-1);
    return list([
      {
        id: randomUUID(),
        type: 'email.opened',
        created_at: now(),
        email: { id: randomUUID(), subject: 'The October letter' },
        ...(sent && { broadcast: { id: sent.id, name: sent.name } }),
      },
      { id: randomUUID(), type: 'contact.subscribed', created_at: contact.created_at },
    ]);
  }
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

export function notReady(row: Row, eligible: boolean): AudienceAnswer | undefined {
  const reasons = {
    empty_audience: [
      'Nobody would receive this broadcast.',
      'Add contacts to the segment or choose another one.',
    ],
    marketing_not_approved: [
      'Marketing email is not approved for this organization.',
      'Ask the operator of this server for approval.',
    ],
    unverified_domain: ['The sender domain is not verified.', 'Verify the domain before sending.'],
  };
  const found = [
    ...(eligible ? [] : ['empty_audience' as const]),
    ...(row.blocked ? [row.blocked as keyof typeof reasons] : []),
  ];
  if (!found.length) return undefined;
  return failure(409, 'campaign_not_ready', 'This broadcast is not ready to send.', {
    hint: 'Fix the `checks`, or send `allow_blocked: true` to send it anyway.',
    checks: found.map((id) => ({
      id,
      severity: 'high',
      title: reasons[id][0],
      detail: reasons[id][0],
      fix: reasons[id][1],
    })),
  });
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
    status: row.error ? 'waiting' : row.status === 'sending' ? 'queued' : row.status,
    created_at: row.created_at ?? now(),
    updated_at: row.updated_at ?? now(),
    scheduled_at: row.scheduled_at,
    started_at: row.started_at ?? null,
    sent_at: null,
    template_id: row.template_id,
    template_version: row.template_version,
    variants: row.variants ?? [],
    segment_id: row.list_id ?? row.segment_id,
    audience_id: row.list_id ?? row.segment_id,
    audience: { segment: lists.get(String(row.list_id)) ?? null, topic: null, size: null },
    waiting: waitingOf(row),
    created_by: { id: user.id, name: user.name, type: 'person' },
  });
  const resultsOf = ({ status, results }: Row) => {
    if (status === 'draft') return null;
    const counts = {
      recipients: 0,
      pending: 0,
      queued: 0,
      failed: 0,
      skipped: 0,
      sent: 0,
      delivered: 0,
      opened: 0,
      clicked: 0,
      ...(results as Record<string, number> | undefined),
    };
    const rate = (part: number, whole: number) => (whole ? part / whole : null);
    return {
      ...counts,
      delivery_rate: rate(counts.delivered, counts.sent),
      open_rate: rate(counts.opened, counts.delivered),
      click_rate: rate(counts.clicked, counts.delivered),
    };
  };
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
    const sort = params.get('sort') ?? 'created_at';
    const counted = ['recipients', 'delivery_rate', 'open_rate', 'click_rate'].includes(sort);
    if (counted && [...broadcasts.values()].some((row) => row.too_many))
      return failure(
        503,
        'sort_unavailable',
        'Counting the results of every broadcast takes too long right now.',
        {
          hint: 'Sort by `created_at`, `name` or `date`, or narrow the list with `status`, `segment_id`, `created_after` or `q`.',
        },
      );
    const words = (params.get('q') ?? '').toLowerCase();
    const segment = params.get('segment_id');
    const author = params.get('created_by');
    const rows = [...broadcasts.values()].reverse().map((row) => {
      const results = resultsOf(row);
      const shown = line(row);
      const failed =
        shown.status === 'sent' && Boolean(results?.failed) && !results?.queued ? ['failed'] : [];
      const date = row.started_at ?? row.scheduled_at ?? row.updated_at ?? '';
      return { ...shown, results, date, states: [String(shown.status), ...failed] };
    });
    const fits = rows.filter(
      (row) =>
        `${row.name} ${row.subject ?? ''}`.toLowerCase().includes(words) &&
        (!segment || (segment === 'all' ? !row.segment_id : row.segment_id === segment)) &&
        (!author || row.created_by.id === author),
    );
    const wanted = params.get('status')?.split(',');
    const found = fits.filter(({ states }) => !wanted || states.some((at) => wanted.includes(at)));
    const valueOf = (row: (typeof rows)[number]) =>
      counted
        ? row.results?.[sort as 'recipients']
        : sort === 'created_at'
          ? undefined
          : (row[sort as 'name' | 'date'] as string);
    const turn = params.get('order') === 'asc' ? 1 : -1;
    const sorted = found.toSorted((one, other) => {
      const [left, right] = [valueOf(one), valueOf(other)];
      if (left === right) return 0;
      if (left == null || right == null) return left == null ? 1 : -1;
      return left < right ? -turn : turn;
    });
    const include = params.get('include')?.split(',') ?? [];
    const names = ['draft', 'scheduled', 'queued', 'waiting', 'sent', 'canceled', 'failed'];
    return page(
      sorted.map(({ results, states: _, date: __, ...row }) => ({
        ...row,
        ...(include.includes('results') && { results }),
      })),
      params,
      {
        ...(include.includes('total') && { total: found.length }),
        ...(include.includes('statuses') && {
          statuses: Object.fromEntries(
            names.map((name) => [name, fits.filter(({ states }) => states.includes(name)).length]),
          ),
        }),
      },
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
    const refused = !body.allow_blocked && notReady(row, eligible);
    if (refused) return refused;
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
  if (section === 'segments' && !parts.length)
    return page(
      [...stores.lists.values()].map(({ id, name, members }) => ({
        object: 'segment',
        id,
        name,
        contact_count: members.size,
      })),
      params,
    );
  if (section === 'broadcasts') return campaignsApi(parts, method, body, params, stores);
  return undefined;
}
