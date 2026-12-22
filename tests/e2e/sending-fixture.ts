import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { platformIds } from './platform-fixture.js';

type Row = Record<string, unknown>;
type Email = Row & { id?: unknown; status?: unknown };
export type SendingAnswer = { body: unknown; status?: number; type?: string };
type Context = {
  method: string;
  path: string;
  text: string;
  params: URLSearchParams;
  viewer: boolean;
  emails: Map<string, Email>;
};

export const sendingIds = {
  webhook: '00000000-0000-4000-8000-0000000000b1',
  rule: '00000000-0000-4000-8000-0000000000b2',
  received: '00000000-0000-4000-8000-000000000088',
  takenDomain: 'taken.acme.test',
};
const domainName = 'mail.acme.test';

export const answerReceivedSearch = (page: Page) =>
  page.route(
    (url) => url.pathname === '/api/inbound' && url.searchParams.has('q'),
    async (route) => {
      const url = new URL(route.request().url());
      const words = url.searchParams.get('q')!;
      url.search = '?limit=100';
      const { data } = await (await route.fetch({ url: url.href })).json();
      const found = data.filter(({ subject }: { subject: string }) => subject.includes(words));
      return route.fulfill({ json: { data: found } });
    },
  );
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000).toISOString();
const list = (data: unknown[], has_more = false) => ({
  body: { object: 'list', has_more, data },
});
const failure = (status: number, code: string, message: string, hint?: string) => ({
  status,
  body: { statusCode: status, name: code, code, message, ...(hint && { hint }) },
});

const suppression = (email: string, reason: string, more: Row = {}) => ({
  object: 'suppression',
  id: randomUUID(),
  email,
  origin: reason.includes('bounce') ? 'bounce' : reason,
  source_id: null as string | null,
  created_at: ago(60),
  reason,
  protected: false,
  ...more,
});
const firstRule = () => ({
  object: 'receiving_rule',
  id: sendingIds.rule,
  recipient: `support@${domainName}`,
  forward: { from: `desk@${domainName}`, to: ['team@acme.test'] } as Row | null,
  webhook_id: null as string | null,
  inbox_id: null,
  enabled: true,
  created_at: ago(600),
});
const source = (ip: string, pass: number, fail: number, more: Row) => ({
  ip,
  messages: pass + fail,
  pass,
  fail,
  dkim_pass: pass,
  spf_pass: pass,
  quarantined: 0,
  rejected: 0,
  reporters: ['google.com'],
  last_reported_at: ago(900),
  ...more,
});

let suppressions = [suppression('', '')];
let rules = [firstRule()];
let claim: Row | undefined;
let reports = 0;

export function resetSendingFixture() {
  suppressions = [
    suppression('gone@acme.test', 'hard_bounce', { source_id: platformIds.bouncedEmail }),
    suppression('angry@acme.test', 'complaint', { protected: true }),
    suppression('left@acme.test', 'manual'),
  ];
  rules = [firstRule()];
  claim = undefined;
  reports = 0;
}

function bulk(kind: 'cancel' | 'resend', body: Row, emails: Context['emails']) {
  const waiting = (row?: Email) =>
    ['queued', 'scheduled', 'held'].includes(String(row?.status)) === (kind === 'cancel');
  const { status, q = '' } = (body.filter ?? {}) as { status?: string; q?: string };
  const matching = [...emails.values()].filter(
    (row) =>
      waiting(row) &&
      (!status || row.status === status) &&
      `${row.subject} ${row.from}`.toLowerCase().includes(q.toLowerCase()),
  );
  const object = `email_bulk_${kind}`;
  if (body.dry_run) return { body: { object, dry_run: true, matched: matching.length } };
  const ids = (body.ids as string[] | undefined) ?? matching.map(({ id }) => String(id));
  const data = ids.map((id) => {
    const row = emails.get(id);
    if (!row || !waiting(row))
      return {
        object: 'email',
        id,
        error: { name: 'validation_error', message: 'This email can no longer be canceled.' },
      };
    if (kind === 'cancel') {
      row.status = 'canceled';
      return { object: 'email', id, status: 'canceled' };
    }
    return { object: 'email', id, new_id: again(row, emails) };
  });
  return { body: { object, dry_run: false, has_more: false, data } };
}

function again(row: Email, emails: Context['emails'], to?: string[]) {
  const id = randomUUID();
  const request = { ...(row.request as Row), ...(to && { to }) };
  emails.set(id, { ...row, id, request, status: 'sent', created_at: ago(0) });
  return id;
}

const table = (header: string, rows: string[]) => ({
  type: 'text/csv',
  body: [header, ...rows, ''].join('\n'),
});

function emailAnswer({ method, path, params, emails }: Context, body: Row) {
  const [, , id = '', action] = path.split('/');
  if (path === '/emails/cancel') return bulk('cancel', body, emails);
  if (path === '/emails/resend') return bulk('resend', body, emails);
  if (path === '/emails/export')
    return table(
      'id,status,subject',
      [...emails.values()]
        .filter(({ status }) => !params.get('status') || status === params.get('status'))
        .map((row) => `${row.id},${row.status},${row.subject}`),
    );
  if (path === '/emails/check')
    return {
      body: {
        object: 'email_check',
        score: 62,
        findings: [
          {
            id: 'no_plain_text',
            severity: 'medium',
            title: 'The subject says nothing',
            detail: 'The subject is `Hi`.',
            fix: 'Say what the email is about.',
          },
        ],
        status: 'queued',
        recipients: (body.to as string[]).map((address) => ({
          address,
          kind: 'to',
          status: suppressions.some(({ email }) => email === address) ? 'suppressed' : 'pending',
        })),
        size_bytes: 512,
        warnings: [],
      },
    };
  const row = emails.get(id);
  if (method !== 'POST' || !row) return undefined;
  if (action === 'share')
    return {
      body: {
        object: 'email',
        id,
        url: `https://flare.acme.test/shared/emails/${id}?token=browser-fixture`,
        expires_at: ago(-60 * Number.parseInt(String(body.expires_in), 10)),
      },
    };
  if (action === 'resend')
    return { body: { id: again(row, emails, body.to as string[] | undefined) } };
  return undefined;
}

function suppressionAnswer({ method, path, text, params }: Context, body: Row) {
  const [, , id = ''] = path.split('/');
  if (path === '/suppressions/batch/add') {
    const added = (body.emails as string[]).map((email) => suppression(email, 'manual'));
    suppressions = [...added, ...suppressions];
    return {
      status: 201,
      body: { data: added.map((row) => ({ object: row.object, id: row.id })) },
    };
  }
  if (path === '/suppressions/batch/remove') {
    const ids = body.ids as string[];
    const kept = suppressions.filter((row) => ids.includes(row.id) && row.protected);
    suppressions = suppressions.filter((row) => !ids.includes(row.id) || row.protected);
    return {
      body: {
        data: ids
          .filter((one) => !kept.some((row) => row.id === one))
          .map((one) => ({ object: 'suppression', id: one, deleted: true })),
        errors: kept.map((row) => ({
          index: ids.indexOf(row.id),
          message: 'A person who complained stays on the list.',
        })),
      },
    };
  }
  if (path === '/suppressions/import') {
    const lines = text.trim().split(/\r?\n/).slice(1);
    const good = lines.filter((line) => line.includes('@'));
    suppressions = [...good.map((line) => suppression(line, 'manual')), ...suppressions];
    return {
      body: {
        object: 'suppression_import',
        added: good.length,
        already_suppressed: 0,
        refused: lines.length - good.length,
        errors: lines.flatMap((line, index) =>
          line.includes('@') ? [] : [{ line: index + 2, message: 'Not an email address.' }],
        ),
      },
    };
  }
  const chosen = suppressions.filter(
    ({ origin }) => !params.get('origin') || origin === params.get('origin'),
  );
  if (path === '/suppressions/export')
    return table(
      'email,reason',
      chosen.map((row) => `${row.email},${row.reason}`),
    );
  if (path === '/suppressions') return list(chosen);
  const one = suppressions.find((row) => [row.id, row.email].includes(decodeURIComponent(id)));
  if (!one) return failure(404, 'not_found', 'Suppression not found');
  if (method === 'DELETE') {
    if (one.protected)
      return failure(409, 'conflict', 'A person who complained stays on the list.');
    suppressions = suppressions.filter((row) => row !== one);
    return { body: { object: 'suppression', id: one.id, deleted: true } };
  }
  return { body: one };
}

function domainAnswer({ method, path, text }: Context, body: Row) {
  const [, , id, action, step] = path.split('/');
  if (path === '/domains/claim') {
    claim = {
      object: 'domain_claim',
      id: randomUUID(),
      name: body.name,
      status: 'pending',
      domain_id: platformIds.domain,
      region: 'us-east-1',
      record: {
        type: 'TXT',
        name: `_flare-claim.${body.name}`,
        value: 'flare-claim=browser-fixture',
        ttl: 'Auto',
      },
      blocked_reason: null,
      failure_reason: null,
      created_at: ago(0),
      expires_at: ago(-7 * 1440),
    };
    return { status: 201, body: claim };
  }
  if (id !== platformIds.domain) return undefined;
  if (action === 'claim') {
    if (!claim) return failure(404, 'not_found', 'Domain claim not found');
    if (step === 'verify')
      claim = claim.failure_reason
        ? { ...claim, status: 'blocked', blocked_reason: 'grace_period', failure_reason: null }
        : { ...claim, failure_reason: 'No TXT record exists there yet.' };
    return { body: claim };
  }
  if (action === 'dns')
    return {
      body: {
        object: 'domain_dns',
        domain_id: id,
        domain: domainName,
        zone: 'acme.test',
        provider: {
          name: 'Cloudflare',
          url: 'https://dash.cloudflare.com',
          nameservers: ['ada.ns.cloudflare.com'],
        },
        zone_file: '$ORIGIN acme.test.\n',
        records: [],
      },
    };
  if (action === 'zone-file')
    return { type: 'text/plain', body: '$ORIGIN acme.test.\nsend.mail 300 IN MX 10 feedback\n' };
  if (action !== 'dmarc') return undefined;
  if (method === 'POST') {
    if (!text.includes('<feedback>'))
      return failure(422, 'validation_error', 'The file is not a DMARC report.');
    const duplicate = reports > 0;
    reports = 1;
    return {
      status: duplicate ? 200 : 201,
      body: {
        object: 'dmarc_report',
        id: randomUUID(),
        domain_id: id,
        reporter: 'google.com',
        sources: 2,
        duplicate,
      },
    };
  }
  const sources = reports
    ? [
        source('203.0.113.10', 900, 0, { dkim_domains: [domainName], spf_domains: [domainName] }),
        source('198.51.100.7', 0, 100, {
          dkim_domains: ['mailer.example.net'],
          spf_domains: ['mailer.example.net'],
          rejected: 40,
        }),
      ]
    : [];
  return {
    body: {
      object: 'domain_dmarc',
      domain_id: id,
      domain: domainName,
      intake: {
        address: `dmarc@send.${domainName}`,
        active: true,
        record: {
          type: 'TXT',
          name: `_dmarc.${domainName}`,
          value: `v=DMARC1; p=none; rua=mailto:dmarc@send.${domainName}`,
        },
      },
      from: ago(30 * 1440),
      to: ago(0),
      summary: {
        reports,
        messages: reports * 1000,
        pass: reports * 900,
        fail: reports * 100,
        dkim_pass: reports * 900,
        spf_pass: reports * 900,
      },
      has_more_sources: false,
      sources,
    },
  };
}

function receivingAnswer({ method, path }: Context, body: Row) {
  const [, , , section = '', id, action] = path.split('/');
  if (section === 'rules' && !id) {
    if (method === 'GET') return list(rules);
    const forward = body.forward as { from: string } | undefined;
    if (forward && !forward.from.endsWith(`@${domainName}`))
      return failure(
        403,
        'validation_error',
        'Forwarding needs a `forward.from` address on a domain you have verified for sending.',
      );
    const rule = {
      ...firstRule(),
      id: randomUUID(),
      recipient: String(body.recipient),
      forward: (body.forward as Row | undefined) ?? null,
      webhook_id: (body.webhook_id as string | undefined) ?? null,
      created_at: ago(0),
    };
    rules = [rule, ...rules];
    return { status: 201, body: rule };
  }
  if (section === 'rules') {
    const rule = rules.find((row) => row.id === id);
    if (!rule) return failure(404, 'not_found', 'Rule not found');
    if (action === 'test') {
      const to = body.email_id ? 'support@example.test' : String(body.to);
      const conditions = [
        {
          condition: 'recipient',
          expected: rule.recipient,
          found: to,
          matched: to === rule.recipient,
        },
        {
          condition: 'rule',
          expected: 'enabled',
          found: rule.enabled ? 'enabled' : 'disabled',
          matched: rule.enabled,
        },
      ];
      return {
        body: {
          object: 'receiving_rule_test',
          rule_id: id,
          matched: conditions.every(({ matched }) => matched),
          from: body.from ?? 'sender@example.test',
          to,
          subject: 'Rule test',
          conditions,
          rule,
        },
      };
    }
    if (method === 'PATCH') {
      rule.enabled = Boolean(body.enabled);
      return { body: rule };
    }
    if (method === 'DELETE') {
      rules = rules.filter((row) => row !== rule);
      return { body: { object: 'receiving_rule', id, deleted: true } };
    }
  }
  const received = {
    object: 'email',
    id: sendingIds.received,
    from: 'Ada <sender@example.test>',
    to: ['support@example.test', 'bo@example.test'],
    cc: [],
    bcc: [],
    reply_to: [],
    subject: 'Support request',
    created_at: ago(2),
    spam: { verdict: 'suspicious', reasons: ['The sender could not be proven.'] },
    simulated: true,
  };
  if (section === 'simulate')
    return String(body.to).endsWith(`@${domainName}`)
      ? { status: 201, body: received }
      : failure(422, 'validation_error', 'The domain is not one of your domains.');
  if (id === 'reply') return { body: { id: randomUUID() } };
  return section === sendingIds.received ? { body: received } : undefined;
}

export function sendingFixture(context: Context): SendingAnswer | undefined {
  const { method, path, text, viewer } = context;
  if (method === 'POST' && path === 'domains' && text.includes(`"${sendingIds.takenDomain}"`))
    return failure(403, 'validation_error', 'The domain is already registered.');
  if (path === 'suppressions/summary') {
    const counts = Map.groupBy(suppressions, ({ reason }) => reason);
    return {
      body: {
        total: suppressions.length,
        reasons: [...counts].map(([reason, rows]) => ({ reason, count: rows.length })),
      },
    };
  }
  const answers = path.startsWith('/emails/receiving/')
    ? receivingAnswer
    : path.startsWith('/emails/')
      ? emailAnswer
      : path.startsWith('/suppressions')
        ? suppressionAnswer
        : path.startsWith('/domains/')
          ? domainAnswer
          : undefined;
  if (path === '/webhooks' && method === 'GET')
    return list([
      {
        id: sendingIds.webhook,
        name: 'Order service',
        endpoint: 'https://orders.acme.test/hooks',
        events: ['email.bounced'],
        status: 'enabled',
        created_at: ago(900),
        domain_ids: [],
        tags: {},
        disabled_reason: null,
        header_names: [],
      },
    ]);
  if (!answers) return undefined;
  if (method !== 'GET' && viewer)
    return failure(403, 'invalid_access', 'Your role can read but not change this.');
  return answers(context, text.startsWith('{') ? (JSON.parse(text) as Row) : {});
}
resetSendingFixture();
