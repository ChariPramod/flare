export type Webhook = {
  id: string;
  name: string | null;
  endpoint: string;
  events: string[];
  status: 'enabled' | 'disabled';
  disabled_reason: string | null;
  header_names: string[];
  created_at: string;
};
export type EventType = { type: string; description: string; sample: unknown };
export type HeaderRow = { name: string; value: string };

export const hostOf = (url: string) => (URL.canParse(url) ? new URL(url).host : url);
export const webhookName = ({ name, endpoint }: Pick<Webhook, 'name' | 'endpoint'>) =>
  name || hostOf(endpoint);

export const groupOf = (type: string) => type.split('.')[0]!;
export const wholeGroup = (group: string) => `${group}.*`;

const covers = (pattern: string, type: string) =>
  pattern === '*' ||
  pattern === type ||
  (pattern.endsWith('.*') && type.startsWith(pattern.slice(0, -1)));
export const isChosen = (events: string[], type: string) =>
  events.some((pattern) => covers(pattern, type));
export const groupIsWhole = (events: string[], group: string) =>
  events.includes('*') || events.includes(wholeGroup(group));

const withoutEverything = (events: string[], types: string[]) =>
  events.includes('*')
    ? [
        ...new Set([
          ...events.filter((pattern) => pattern !== '*'),
          ...types.map((type) => wholeGroup(groupOf(type))),
        ]),
      ]
    : events;

export function toggleGroup(events: string[], group: string, types: string[]) {
  const others = withoutEverything(events, types).filter((pattern) => groupOf(pattern) !== group);
  return groupIsWhole(events, group) ? others : [...others, wholeGroup(group)];
}

export function toggleEvent(events: string[], type: string, types: string[]) {
  if (!isChosen(events, type)) return [...events, type];
  const spread = withoutEverything(events, types);
  const kept = spread.filter((pattern) => !covers(pattern, type));
  const lost = types.filter(
    (other) => other !== type && isChosen(spread, other) && !isChosen(kept, other),
  );
  return [...kept, ...lost];
}

export const unknownEvents = (events: string[], types: string[]) =>
  events.filter((pattern) => !types.some((type) => covers(pattern, type)));

export function changesServer(before: string, after: string) {
  if (!URL.canParse(before) || !URL.canParse(after)) return false;
  return new URL(before).origin !== new URL(after).origin;
}

export function headerProblem({ name, value }: HeaderRow) {
  if (!name.trim() && !value.trim()) return undefined;
  if (!name.trim()) return 'Give this header a name';
  if (!value.trim()) return 'Enter the value, or remove this header';
  return undefined;
}

export const headersOf = (rows: HeaderRow[]) =>
  Object.fromEntries(
    rows.flatMap(({ name, value }) => (name.trim() ? [[name.trim(), value.trim()]] : [])),
  );
