import type { Counted } from '../monitoring/data';
import type { EmailFilter } from './links';

export type GroupRow = Counted & {
  domain_id?: string | null;
  domain_name?: string | null;
  template_id?: string | null;
  template_name?: string | null;
  broadcast_id?: string | null;
  broadcast_name?: string | null;
  api_key_id?: string | null;
  api_key_name?: string | null;
  tag_name?: string | null;
  tag_value?: string | null;
  provider?: string | null;
};
export type Group = {
  value: string;
  label: string;
  many: string;
  none: string;
  name: (row: GroupRow) => string | null;
  filter: (row: GroupRow) => EmailFilter | null;
};

const byId =
  (field: 'domain_id' | 'template_id' | 'broadcast_id' | 'api_key_id') => (row: GroupRow) => {
    const id = row[field];
    return id ? { [field]: id } : null;
  };
const short = (id?: string | null) => (id ? id.slice(0, 8) : null);
const tagOf = ({ tag_name: name, tag_value: value }: GroupRow) =>
  name ? (value ? `${name}:${value}` : name) : null;

export const groups: Group[] = [
  {
    value: 'domain',
    label: 'Domain',
    many: 'domains',
    none: 'No domain',
    name: (row) => row.domain_name ?? short(row.domain_id),
    filter: byId('domain_id'),
  },
  {
    value: 'template',
    label: 'Template',
    many: 'templates',
    none: 'Written without a template',
    name: (row) => row.template_name ?? short(row.template_id),
    filter: byId('template_id'),
  },
  {
    value: 'broadcast',
    label: 'Campaign',
    many: 'campaigns',
    none: 'Not part of a campaign',
    name: (row) => row.broadcast_name ?? short(row.broadcast_id),
    filter: byId('broadcast_id'),
  },
  {
    value: 'api_key',
    label: 'API key',
    many: 'API keys',
    none: 'Not sent with a key',
    name: (row) => row.api_key_name ?? short(row.api_key_id),
    filter: byId('api_key_id'),
  },
  {
    value: 'tag',
    label: 'Tag',
    many: 'tags',
    none: 'Without a tag',
    name: tagOf,
    filter: (row) => {
      const tag = tagOf(row);
      return tag ? { tag } : null;
    },
  },
  {
    value: 'provider',
    label: 'Mailbox provider',
    many: 'mailbox providers',
    none: 'Unknown provider',
    name: (row) => row.provider ?? null,
    filter: (row) => (row.provider ? { provider: row.provider } : null),
  },
];

export function chosenTag(values: Record<string, string | undefined>): string | null | undefined {
  const { workflow, tag_name: name, tag_value: value } = values;
  if (!workflow && !name && !value) return undefined;
  if ((workflow && name) || (value && !name)) return null;
  return workflow ? `workflow:${workflow}` : value ? `${name}:${value}` : name;
}
