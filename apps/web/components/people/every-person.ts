import { api } from '../../lib/api';
import type { PeoplePage } from './people-table';

export async function everyPerson<Row extends { id: string }>(
  path: string,
  filter: Record<string, string>,
) {
  const found: Row[] = [];
  for (let after = ''; ;) {
    const page = await api<PeoplePage<Row>>(
      `${path}?${new URLSearchParams({ ...filter, limit: '100', ...(after && { after }) })}`,
    );
    found.push(...page.data);
    if (!page.has_more || !page.data.length) return found;
    after = page.data.at(-1)!.id;
  }
}
