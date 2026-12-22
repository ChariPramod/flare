type Row = Record<string, unknown>;
type Summary = Row & {
  id: string;
  name: string;
  slug: string;
  created_at: string;
  recipients_30d: number | null;
  bounce_rate: number | null;
  complaint_rate: number | null;
};
type RouteUser = {
  name: string;
  state?: string;
  purposes: string[];
  waiting_emails: number;
};
type Behavior = { slow_counts?: boolean; slow_usage?: boolean; route_users?: RouteUser[] };
export type OperatorAnswer = { body: unknown; status?: number };

const id = (last: number) => `00000000-0000-4000-8000-${String(last).padStart(12, '0')}`;
const failure = (status: number, name: string, message: string, hint?: string): OperatorAnswer => ({
  status,
  body: { statusCode: status, name, message, ...(hint && { hint }) },
});

let behavior: Behavior = {};
let keys: Row[] = [];

export function resetOperatorFixture() {
  behavior = {};
  const key = (index: number, change: Row = {}) => ({
    object: 'api_key',
    id: id(800 + index),
    name: `Worker ${index}`,
    prefix: `fl_worker${index}`,
    environment: 'Production',
    permission: 'sending_access',
    domain: null,
    traffic_class: null,
    critical_sending: false,
    created_at: '2026-01-05T10:00:00Z',
    last_used_at: null,
    expires_at: null,
    revoked_at: null,
    ...change,
  });
  keys = [
    key(1, {
      name: 'Checkout service',
      prefix: 'fl_checkout',
      domain: 'example.test',
      last_used_at: '2026-02-03T09:30:00Z',
    }),
    key(2, { name: 'Old import', revoked_at: '2026-02-01T08:00:00Z' }),
    key(3, { name: 'Short trial', expires_at: '2026-02-02T08:00:00Z' }),
    ...Array.from({ length: 24 }, (_, index) => key(index + 4)),
  ];
}
resetOperatorFixture();

export function setOperatorBehavior(change: Behavior) {
  behavior = { ...behavior, ...change };
}

export function changeOperatorKey(keyId: string, change: Row) {
  const key = keys.find((row) => row.id === keyId);
  if (!key) return false;
  Object.assign(key, change);
  return true;
}

function page(rows: (Row & { id: string })[], params: URLSearchParams, counted: boolean) {
  const size = Number(params.get('limit') ?? 20);
  const after = params.get('after');
  const before = params.get('before');
  const place = rows.findIndex((row) => row.id === (after ?? before));
  if ((after ?? before) && place < 0)
    return failure(
      422,
      'validation_error',
      `The \`${after ? 'after' : 'before'}\` organization is not in this list.`,
      'Read the first page again without a cursor.',
    );
  const end = before ? place : Math.min(rows.length, place + 1 + size);
  const start = before ? Math.max(0, end - size) : place + 1;
  return {
    body: {
      object: 'list',
      has_more: before ? start > 0 : end < rows.length,
      ...(counted && { total: rows.length }),
      data: rows.slice(start, end),
    },
  };
}

function organizations(all: Summary[], params: URLSearchParams) {
  const words = (params.get('search') ?? '').toLowerCase();
  const sort = (params.get('sort') ?? 'name') as keyof Summary;
  const turn = (params.get('order') ?? (sort === 'name' ? 'asc' : 'desc')) === 'asc' ? 1 : -1;
  if (behavior.slow_counts && !['name', 'created_at'].includes(sort))
    return failure(
      503,
      'sort_unavailable',
      'Counting the emails of every organization takes too long right now.',
      'Sort by `name` or `created_at`, or narrow the list with `search`.',
    );
  const unknown = {
    recipients_24h: null,
    recipients_30d: null,
    bounced_30d: null,
    complained_30d: null,
    bounce_rate: null,
    complaint_rate: null,
  };
  const rows = all
    .filter(({ name, slug }) => `${name}\n${slug}`.toLowerCase().includes(words))
    .sort((one, other) => {
      const [a, b] = [one[sort], other[sort]];
      const order =
        typeof a === 'number' && typeof b === 'number'
          ? a - b
          : String(a).toLowerCase() < String(b).toLowerCase()
            ? -1
            : 1;
      return order * turn;
    })
    .map((row) => ({
      object: 'organization',
      ...row,
      ...(behavior.slow_counts && unknown),
    }));
  return page(rows, params, true);
}

export function operatorFixture(
  path: string,
  method: string,
  params: URLSearchParams,
  { all, owner, routes }: { all: Summary[]; owner: string; routes: Map<string, Row> },
): OperatorAnswer {
  if (method !== 'GET') return failure(405, 'method_not_allowed', 'Method not allowed');
  if (path === '/operator/organizations') return organizations(all, params);
  const organization = path.match(/^\/operator\/organizations\/([^/]+)\/api-keys$/)?.[1];
  if (organization) {
    if (!all.some((row) => row.id === organization))
      return failure(404, 'not_found', 'Organization not found');
    const rows = organization === owner ? keys : [];
    return page(rows as (Row & { id: string })[], params, false);
  }
  const route = path.match(/^\/operator\/mail-routes\/([^/]+\/\d+)\/organizations$/)?.[1];
  if (route) {
    if (!routes.has(route)) return failure(404, 'not_found', 'Mail route revision not found');
    if (behavior.slow_usage)
      return failure(
        503,
        'route_usage_unavailable',
        'Finding the organizations of this route takes too long right now.',
        'Try again before you disable the route.',
      );
    const users = (behavior.route_users ?? []).map((user, index) => ({
      object: 'organization',
      id: index ? id(900 + index) : owner,
      state: 'approved',
      ...user,
    }));
    return page(users, params, true);
  }
  return failure(404, 'not_found', 'Not found');
}
