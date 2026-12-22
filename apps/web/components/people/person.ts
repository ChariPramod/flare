export type Person = {
  id: string;
  subscriber_id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  avatar: string | null;
  locale: string | null;
  timezone: string | null;
  data: Record<string, unknown>;
  preferences: { global?: Record<string, boolean> };
  created_at: string;
};
export type Membership = { context: Record<string, string>; condition: unknown };
export type Member = Person & { subscriptions: Membership[] };

export const personFields = [
  'first_name',
  'last_name',
  'email',
  'phone',
  'locale',
  'timezone',
] as const;
export type PersonField = (typeof personFields)[number];
type Data = Record<string, unknown>;
export type PersonChange = Partial<Record<PersonField, string | null>> & { data?: Data | null };

export const personName = ({ first_name, last_name, subscriber_id }: Person) =>
  [first_name, last_name].filter(Boolean).join(' ') || subscriber_id;
export const personHref = (id: string) => `/subscribers/${encodeURIComponent(id)}`;
export const topicHref = (key: string) => `/topics/${encodeURIComponent(key)}`;

export const turnedOff = ({ preferences }: Person) =>
  Object.entries(preferences.global ?? {}).flatMap(([channel, on]) => (on ? [] : [channel]));

export function readObject(text: string): Data | null {
  if (!text.trim()) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : null;
  } catch {
    return null;
  }
}

function dataChange(saved: Data, next: Data): Data | null | undefined {
  const names = Object.keys(next);
  if (!names.length) return Object.keys(saved).length ? null : undefined;
  const changed = names.filter(
    (name) => JSON.stringify(next[name]) !== JSON.stringify(saved[name]),
  );
  const gone = Object.keys(saved).filter((name) => !(name in next));
  if (!changed.length && !gone.length) return undefined;
  return Object.fromEntries([
    ...changed.map((name) => [name, next[name]]),
    ...gone.map((name) => [name, null]),
  ]) as Data;
}

export function personChange(
  saved: Person,
  values: Partial<Record<PersonField, string>>,
  data: Data,
): PersonChange {
  const change: PersonChange = {};
  for (const field of personFields) {
    const next = values[field]?.trim() || null;
    if (next !== (saved[field] || null)) change[field] = next;
  }
  const custom = dataChange(saved.data, data);
  if (custom !== undefined) change.data = custom;
  return change;
}

export const contextText = (context: Record<string, string>) =>
  Object.entries(context)
    .map(([name, value]) => `${name} = ${value}`)
    .join(', ');
