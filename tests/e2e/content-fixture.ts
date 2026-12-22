import { randomUUID } from 'node:crypto';
import { fixtureUrl } from './origins.js';

type Row = Record<string, unknown>;
type Variable = { key: string; type: string; fallback_value?: unknown };
type Template = {
  id: string;
  name: string;
  identifier: string | null;
  subject: string;
  html: string;
  text_body: string | null;
  variables: Row;
  design: unknown;
  version: number;
  current_version: number;
  versions: { version: number; created_at: string }[];
};
type SavedLayout = { version: number; html: string; translations: boolean; created_at: string };
type Layout = {
  id: string;
  identifier: string;
  name: string;
  current_version: number;
  versions: SavedLayout[];
};
type Dictionary = { version: number; entries: Record<string, string>; created_at: string };
type Body = Partial<Draft> & {
  version?: number;
  note?: string;
  to?: string[];
  html?: string;
  translations?: boolean;
  identifier?: string;
  entries?: Record<string, string>;
};
type Workflow = Row & { identifier?: string; name?: string; definition?: { name?: string } };
type Person = { id: string; name: string };
type Content = { subject: string | null; html: string; text: string | null; variables: Variable[] };
type Draft = Content & { id: string; name: string; alias: string | null; unpublished: boolean };
type Kept = { version: number; id: string; created_at: string; note: string | null; by: unknown };
export type ContentStores = {
  templates: Map<string, Row>;
  layouts: Map<string, Row>;
  workflows: Map<string, Row>;
  broadcasts: Map<string, Row>;
  user: Person;
  viewer: boolean;
  production: boolean;
  key?: string | string[];
};
export type ContentAnswer = { body: unknown; status?: number };

const pixel = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const base = 'en_US';
const now = () => new Date().toISOString();
const failure = (status: number, name: string, message: string, more: Row = {}): ContentAnswer => ({
  status,
  body: { statusCode: status, name, message, ...more },
});
const missing = (what: string) => failure(404, 'not_found', `${what} not found`);

let drafts = new Map<string, Draft>();
let archived = new Map<string, { draft: Draft; stored?: Template }>();
let contents = new Map<string, Template>();
let kept = new Map<string, Kept[]>();
let dictionaries = new Map<string, Dictionary[]>();
let images: Row[] = [];
let events: Row[] = [];
let failImages = 0;
export function resetContentFixture() {
  drafts = new Map();
  archived = new Map();
  contents = new Map();
  kept = new Map();
  dictionaries = new Map();
  images = [];
  events = [];
  failImages = 0;
}
export function setImageFailures(count: number) {
  failImages = count;
}
export const fixtureImage = (path: string) => (path.startsWith('/i/') ? pixel : undefined);

function page(rows: Row[], params: URLSearchParams): ContentAnswer {
  const size = Number(params.get('limit') ?? 20);
  const start = rows.findIndex(({ id }) => id === params.get('after')) + 1;
  return {
    body: {
      object: 'list',
      has_more: rows.length > start + size,
      data: rows.slice(start, start + size),
    },
  };
}

function variableRows(values: Row): Variable[] {
  return Object.entries(values).map(([key, value]) =>
    value === null ? { key, type: 'string' } : { key, type: typeof value, fallback_value: value },
  );
}
const valuesOf = (variables: Variable[]): Row =>
  Object.fromEntries(variables.map(({ key, fallback_value }) => [key, fallback_value ?? null]));
const usedNames = ({ subject, html, text }: Content) =>
  [
    ...new Set(
      [...`${subject} ${html} ${text}`.matchAll(/\{\{\{?\s*([\w.]+)\s*\}?\}\}/g)].map(
        ([, name]) => name!,
      ),
    ),
  ].filter((name) => name !== 'FLARE_UNSUBSCRIBE_URL');
const examples: Row = { first_name: 'Alex', last_name: 'Morgan', email: 'alex@example.test' };

function render(content: Content, values: Row) {
  const all = { ...valuesOf(content.variables), ...values };
  const empty: Row[] = [];
  const fill = (part: 'subject' | 'html' | 'text', source: string) =>
    source
      .split('\n')
      .map((text, index) =>
        text.replace(/\{\{\{?\s*([\w.]+)\s*\}?\}\}/g, (_, name: string) => {
          if (name === 'FLARE_UNSUBSCRIBE_URL') return '#';
          if (all[name] !== undefined && all[name] !== null) return String(all[name]);
          empty.push({ name, part, line: index + 1 });
          return '';
        }),
      )
      .join('\n');
  return {
    object: 'rendered_template',
    subject: fill('subject', content.subject ?? ''),
    html: fill('html', content.html),
    text: fill('text', content.text ?? ''),
    missing_variables: empty,
  };
}

function difference(before: string, after: string) {
  if (before === after) return { changed: false, diff: null };
  const lines = [
    '--- before',
    '+++ after',
    '@@ -1 +1 @@',
    ...before.split('\n').map((line) => `-${line}`),
    ...after.split('\n').map((line) => `+${line}`),
  ];
  return { changed: true, diff: `${lines.join('\n')}\n` };
}

function templatesApi(
  parts: string[],
  method: string,
  body: Body,
  params: URLSearchParams,
  { templates: stored, broadcasts, user, viewer, key }: ContentStores,
): ContentAnswer {
  const templates = stored as unknown as Map<string, Template>;
  const author = { id: user.id, type: 'person', name: user.name };
  const contentOf = (row: Template): Content => ({
    subject: row.subject,
    html: row.html,
    text: row.text_body ?? null,
    variables: variableRows(row.variables ?? {}),
  });
  const latest = (id: string) => Number(templates.get(id)?.current_version ?? 0);
  const draftOf = (id: string): Draft | undefined => {
    const row = templates.get(id);
    const draft = drafts.get(id);
    if (draft?.unpublished || !row) return draft;
    return {
      ...contentOf(row),
      id,
      name: draft?.name ?? row.name,
      alias: draft ? draft.alias : (row.identifier ?? null),
      unpublished: false,
    };
  };
  const versionsOf = (id: string) =>
    (templates.get(id)?.versions ?? [])
      .map((row) => ({
        id: `${id}-${row.version}`,
        version: row.version,
        subject: contents.get(`${id}:${row.version}`)?.subject ?? null,
        current: row.version === latest(id),
        note: null,
        created_by: author,
        created_at: row.created_at,
        ...kept.get(id)?.find(({ version }) => version === row.version),
      }))
      .toSorted((a, b) => b.version - a.version);
  const usage = (id: string) => ({
    object: 'template_usage',
    campaigns: [...broadcasts.values()]
      .filter((row) => row.template_id === id)
      .map((row) => ({
        id: row.id,
        name: row.name,
        status: row.status ?? 'draft',
        version: row.template_version ?? null,
      })),
    automations: [],
    workflows: [],
    last_30_days: { sent: 0, delivered: 0, opened: 0, clicked: 0 },
  });
  const [id, action, first, last, second] = parts;
  const line = (draft: Draft, gone: boolean) => ({
    id: draft.id,
    name: draft.name,
    alias: draft.alias,
    status: latest(draft.id) || (gone && draft.unpublished === false) ? 'published' : 'draft',
    archived: gone,
    subject: draft.subject,
    versions: latest(draft.id),
    saved_by: author,
    ...(params.get('include') === 'html' && { html: draft.html }),
    published_at: null,
    created_at: now(),
    updated_at: now(),
  });
  if (!id) {
    if (method === 'POST') {
      const taken = [...drafts.keys(), ...templates.keys()].some(
        (other) => draftOf(other)?.alias === body.alias,
      );
      if (taken) return failure(409, 'alias_taken', 'Another template uses this alias.');
      const draft: Draft = {
        id: randomUUID(),
        name: body.name!,
        alias: body.alias ?? null,
        subject: body.subject ?? null,
        html: body.html!,
        text: body.text ?? null,
        variables: body.variables ?? [],
        unpublished: true,
      };
      drafts.set(draft.id, draft);
      return { status: 201, body: { object: 'template', id: draft.id } };
    }
    const gone = params.get('archived') === 'true';
    const rows = gone
      ? [...archived.values()].map((row) => line(row.draft, true))
      : [...new Set([...drafts.keys(), ...templates.keys()])].map((other) =>
          line(draftOf(other)!, false),
        );
    const search = (params.get('search') ?? '').toLowerCase();
    const found = rows
      .filter(({ status }) => !params.get('status') || status === params.get('status'))
      .filter(({ name, alias }) => `${name} ${alias}`.toLowerCase().includes(search));
    if (params.get('sort') === 'name') {
      found.sort((a, b) => a.name.localeCompare(b.name));
      if (params.get('order') === 'desc') found.reverse();
    } else found.reverse();
    return page(found, params);
  }
  if (action === 'unarchive') {
    const back = archived.get(id);
    if (!back) return missing('Template');
    archived.delete(id);
    if (back.stored) templates.set(id, back.stored);
    drafts.set(id, back.draft);
    return { body: { object: 'template', id, alias: back.draft.alias } };
  }
  const draft = draftOf(id);
  if (!draft) return missing('Template');
  const valuesIn = ({ variables }: Body) => (variables ?? {}) as unknown as Row;
  const numbered = params.get('version') ?? body.version;
  const chosen = numbered ? contents.get(`${id}:${numbered}`) : undefined;
  if (numbered && !chosen) return missing(`Template version ${numbered}`);
  const content = chosen ? contentOf(chosen) : draft;
  const write = (next: Partial<Draft>) => drafts.set(id, { ...draft, ...next });
  if (!action) {
    if (viewer && method !== 'GET')
      return failure(403, 'forbidden', 'Your role cannot change this.');
    if (method === 'PATCH') {
      const { name, alias, ...rest } = body;
      write({
        ...rest,
        ...(name !== undefined && { name }),
        ...(alias !== undefined && { alias }),
        unpublished: draft.unpublished || Object.keys(rest).length > 0,
      });
      if (templates.has(id) && name !== undefined)
        Object.assign(templates.get(id)!, { name, identifier: alias });
      return { body: { object: 'template', id } };
    }
    if (method === 'DELETE') {
      const using = usage(id).campaigns.filter(({ status }) => status !== 'draft');
      if (using.length)
        return failure(409, 'in_use', `These use this template: \`${using[0]!.name}\`.`);
      archived.set(id, { draft, stored: templates.get(id) });
      drafts.delete(id);
      templates.delete(id);
      return { body: { object: 'template', id, deleted: true } };
    }
    return {
      body: {
        object: 'template',
        ...draft,
        status: latest(id) ? 'published' : 'draft',
        from: null,
        has_unpublished_versions: draft.unpublished,
        published_at: null,
        created_at: now(),
        updated_at: versionsOf(id)[0]?.created_at ?? '2026-12-20T09:00:00.000Z',
      },
    };
  }
  if (action === 'usage') return { body: usage(id) };
  if (action === 'variables')
    return {
      body: {
        object: 'template_variables',
        data: usedNames(content).map((name) => ({
          key: name,
          type: 'string',
          required: valuesOf(content.variables)[name] === undefined,
          provided: false,
        })),
        example: Object.fromEntries(
          usedNames(content).map((name) => [name, examples[name] ?? `Example ${name}`]),
        ),
      },
    };
  if (action === 'render') return { body: render(content, valuesIn(body)) };
  if (action === 'test') {
    if (!key) return failure(400, 'invalid_idempotency_key', 'Send an `Idempotency-Key` header.');
    return {
      body: {
        object: 'template_test',
        data: body.to!.map((to) => ({ object: 'email', id: randomUUID(), to })),
        missing_variables: render(content, valuesIn(body)).missing_variables,
      },
    };
  }
  if (action === 'publish') {
    const version = latest(id) + 1;
    const created_at = now();
    const before = templates.get(id);
    templates.set(id, {
      ...before,
      id,
      name: draft.name,
      identifier: draft.alias,
      subject: draft.subject ?? '',
      html: draft.html,
      text_body: draft.text,
      variables: valuesOf(draft.variables),
      design: null,
      version,
      current_version: version,
      versions: [...(before?.versions ?? []), { version, created_at }],
    });
    kept.set(id, [
      ...(kept.get(id) ?? []),
      { version, id: randomUUID(), created_at, note: body.note ?? null, by: author },
    ]);
    write({ unpublished: false });
    return { body: { object: 'template', id, version } };
  }
  if (action === 'versions') {
    if (!first) return page(versionsOf(id), params);
    const from = contents.get(`${id}:${first}`);
    if (!from) return missing(`Template version ${first}`);
    if (last === 'restore') {
      write({ ...contentOf(from), unpublished: true });
      return { body: { object: 'template', id } };
    }
    const to = contents.get(`${id}:${second}`);
    if (!to) return missing(`Template version ${second}`);
    return {
      body: {
        object: 'template_diff',
        subject: difference(from.subject, to.subject),
        html: difference(from.html, to.html),
        text: difference(from.text_body ?? '', to.text_body ?? ''),
      },
    };
  }
  return missing('Page');
}

function layoutsApi(
  parts: string[],
  method: string,
  body: Body,
  params: URLSearchParams,
  { layouts: stored, workflows, user }: ContentStores,
): ContentAnswer {
  const layouts = stored as unknown as Map<string, Layout>;
  const author = { id: user.id, type: 'person', name: user.name };
  const usersOf = (identifier: string) =>
    [...(workflows as Map<string, Workflow>).values()]
      .filter((row) => JSON.stringify(row).includes(`"layoutIdentifier":"${identifier}"`))
      .map((row) => ({
        id: row.identifier ?? row.workflowId,
        name: row.definition?.name ?? row.name,
        status: 'active',
        version: Number(JSON.stringify(row).match(/"layoutVersion":(\d+)/)?.[1] ?? 1),
      }));
  const line = (row: Layout) => ({
    id: row.id,
    identifier: row.identifier,
    name: row.name,
    version: row.current_version,
    workflows: usersOf(row.identifier).length,
    updated_at: row.versions[0]!.created_at,
  });
  const [id, action, version, last] = parts;
  if (!id) {
    const search = (params.get('search') ?? '').toLowerCase();
    return page(
      [...layouts.values()]
        .map(line)
        .filter(({ name, identifier }) => `${name} ${identifier}`.toLowerCase().includes(search)),
      params,
    );
  }
  const row = layouts.get(id);
  if (!row) return missing('Layout');
  if (action === 'versions' && last === 'restore') {
    const old = row.versions.find((item) => String(item.version) === version);
    if (!old) return missing('Layout version');
    saveLayout(row, old);
    return { body: { object: 'layout', ...line(row) } };
  }
  if (action === 'versions')
    return page(
      row.versions.map((item) => ({
        id: `${row.id}-${item.version}`,
        version: item.version,
        current: item.version === row.current_version,
        created_by: author,
        created_at: item.created_at,
      })),
      params,
    );
  if (method === 'PATCH') row.name = body.name!;
  if (method === 'DELETE') {
    const users = usersOf(id);
    if (users.length)
      return failure(409, 'in_use', `These workflows use this layout: \`${users[0]!.name}\`.`);
    layouts.delete(id);
    return { body: { object: 'layout', id: row.id, deleted: true } };
  }
  return { body: { object: 'layout', ...line(row), workflows: usersOf(id) } };
}
function saveLayout(row: Layout, { html = '', translations = false }: Partial<SavedLayout>) {
  const version = Number(row.current_version) + 1;
  Object.assign(row, {
    current_version: version,
    versions: [{ version, html, translations, created_at: now() }, ...row.versions],
  });
}

function translationsApi(
  parts: string[],
  method: string,
  body: Body,
  params: URLSearchParams,
  { workflows, user }: ContentStores,
): ContentAnswer {
  const [workflow, locale, action, version] = parts;
  const current = (name: string) => dictionaries.get(name)?.[0];
  const save = (name: string, entries: Record<string, string>) => {
    const before = dictionaries.get(name) ?? [];
    dictionaries.set(name, [{ version: before.length + 1, entries, created_at: now() }, ...before]);
  };
  const missingFrom = (name: string, entries: Record<string, string>) =>
    Object.keys(current(`${name}/${base}`)?.entries ?? {}).filter((key) => !entries[key]);
  if (!workflow) {
    const names = [...new Set([...dictionaries.keys()].map((name) => name.split('/')[0]!))];
    return page(
      names.map((name) => ({
        id: name,
        workflow: name,
        name: (workflows as Map<string, Workflow>).get(name)?.definition?.name ?? name,
        keys: Object.keys(current(`${name}/${base}`)?.entries ?? {}).length,
        languages: [...dictionaries]
          .filter(([key]) => key.startsWith(`${name}/`))
          .map(([key, [newest]]) => ({
            locale: key.split('/')[1],
            base: key.endsWith(base),
            missing_keys: missingFrom(name, newest!.entries),
            updated_at: newest!.created_at,
          })),
      })),
      params,
    );
  }
  const name = `${workflow}/${locale}`;
  const newest = current(name);
  if (action === 'versions' && version) {
    const old = dictionaries.get(name)?.find((item) => String(item.version) === version);
    if (!old) return missing('Translation version');
    save(name, old.entries);
    return { body: { object: 'translation' } };
  }
  if (action === 'versions')
    return page(
      (dictionaries.get(name) ?? []).map((item, index) => ({
        id: `${name}/${item.version}`,
        version: item.version,
        current: index === 0,
        keys: Object.keys(item.entries).length,
        created_by: { id: user.id, type: 'person', name: user.name },
        created_at: item.created_at,
      })),
      params,
    );
  if (method === 'PUT') save(name, body.entries!);
  if (method === 'PATCH') {
    if (!newest) return missing('Translation');
    save(
      name,
      Object.fromEntries(
        Object.entries({ ...newest.entries, ...body.entries }).filter(([, value]) => value),
      ),
    );
  }
  if (method === 'DELETE') {
    if (locale === base)
      return failure(422, 'validation_error', 'The base language cannot be deleted.');
    dictionaries.delete(name);
  }
  return { body: { object: 'translation', workflow, locale } };
}

function imagesApi(
  parts: string[],
  method: string,
  text: string,
  params: URLSearchParams,
  { user }: ContentStores,
): ContentAnswer {
  if (method === 'POST') {
    if (failImages > 0) {
      failImages--;
      return failure(503, 'service_unavailable', 'Images cannot be saved right now.');
    }
    const id = randomUUID();
    const row = {
      id,
      name: text.match(/filename="([^"]+)"/)?.[1] ?? 'image',
      url: `${fixtureUrl}/i/${id}`,
      content_type: 'image/png',
      size: Buffer.byteLength(text),
      width: 1,
      height: 1,
      created_by: { id: user.id, type: 'person', name: user.name },
      created_at: now(),
    };
    images.unshift(row);
    return { status: 201, body: { object: 'image', ...row } };
  }
  if (method === 'DELETE') {
    if (!images.some(({ id }) => id === parts[0])) return missing('Image');
    images = images.filter(({ id }) => id !== parts[0]);
    return { body: { object: 'image', id: parts[0], deleted: true, message: 'Deleted' } };
  }
  return page(images, params);
}

function eventsApi(
  [place, ...more]: string[],
  method: string,
  { name, schema, event }: Row,
  params: URLSearchParams,
  { viewer }: ContentStores,
): ContentAnswer | undefined {
  if (more.length) return undefined;
  if (method === 'GET' && !place) return page(events, params);
  const found = events.find((row) => row.id === place || row.name === place);
  if (method === 'GET') return found ? { body: found } : missing('Event');
  if (viewer) return failure(403, 'forbidden', 'Your role cannot change events.');
  if (place === 'send') return { status: 202, body: { object: 'event', event } };
  if (!place) {
    if (events.some((row) => row.name === name))
      return failure(409, 'conflict', 'An event with this name already exists.');
    const row = { id: randomUUID(), name, schema, created_at: now(), updated_at: now() };
    events.unshift(row);
    return { status: 201, body: { object: 'event', id: row.id } };
  }
  if (!found) return missing('Event');
  if (method === 'DELETE') events = events.filter((row) => row !== found);
  else Object.assign(found, { schema, updated_at: now() });
  return { body: { object: 'event', id: found.id, deleted: method === 'DELETE' } };
}

export function contentFixture(
  path: string,
  method: string,
  body: Body,
  text: string,
  params: URLSearchParams,
  stores: ContentStores,
): ContentAnswer | undefined {
  const { production, viewer } = stores;
  const templates = stores.templates as unknown as Map<string, Template>;
  const layouts = stores.layouts as unknown as Map<string, Layout>;
  for (const row of templates.values()) {
    const place = `${row.id}:${row.version}`;
    if (!contents.has(place)) contents.set(place, { ...row });
  }
  const parts = path.split('/').filter(Boolean);
  const [section, id, locale] = parts;
  if (path.startsWith('/')) {
    const rest = parts.slice(1);
    if (section === 'images') return imagesApi(rest, method, text, params, stores);
    if (section === 'events') return eventsApi(rest, method, body as Row, params, stores);
    if (section === 'templates') return templatesApi(rest, method, body, params, stores);
    if (section !== 'layouts' && section !== 'translations') return undefined;
    if (method !== 'GET' && (viewer || production))
      return failure(403, 'forbidden', 'Edit this in Development.');
    return section === 'layouts'
      ? layoutsApi(rest, method, body, params, stores)
      : translationsApi(rest, method, body, params, stores);
  }
  if (section === 'templates' && id && method === 'GET') {
    const version = params.get('version');
    const row = templates.get(id);
    if (!row) return { status: 404, body: { message: 'Not found' } };
    const old = version ? contents.get(`${id}:${version}`) : row;
    if (!old) return { status: 404, body: { message: 'Version not found' } };
    const { current_version, versions, name, identifier } = row;
    return { body: { ...old, name, identifier, current_version, versions } };
  }
  if (section === 'layouts') {
    if (!id && method === 'GET') return { body: [...layouts.values()] };
    if (!id) {
      const { html = '', translations = false } = body;
      const row = {
        id: randomUUID(),
        identifier: body.identifier!,
        name: body.name!,
        current_version: 1,
        versions: [{ version: 1, html, translations, created_at: now() }],
      };
      layouts.set(row.identifier, row);
      return { body: row };
    }
    const row = layouts.get(id);
    if (!row) return { status: 404, body: { message: 'Layout not found' } };
    if (method === 'PUT') {
      row.name = body.name!;
      saveLayout(row, body);
    }
    return { body: row };
  }
  if (section === 'translations' && id && !locale)
    return {
      body: [...dictionaries]
        .filter(([name]) => name.startsWith(`${id}/`))
        .map(([name, [newest]]) => ({
          locale: name.split('/')[1],
          current_version: newest!.version,
          entries: newest!.entries,
        })),
    };
  return undefined;
}
