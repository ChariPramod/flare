import { CircleDot, List, MousePointerClick, Send } from 'lucide-react';
import { Badge, StatusPill, type Tone } from '../../../components/ds/badge';
import { TableNumber, TableTitle, type TableColumn } from '../../../components/ds/data-table';
import type { Filter, FilterField } from '../../../components/ds/filters';

export type Status = 'sent' | 'scheduled' | 'draft' | 'stopped';
export type Campaign = {
  id: string;
  name: string;
  list: string;
  status: Status;
  test?: boolean;
  people: number;
  opened: number | null;
  clicked: number | null;
  day: number;
  when: string;
};

export const statuses: Record<Status, { label: string; tone: Tone }> = {
  sent: { label: 'Sent', tone: 'sage' },
  scheduled: { label: 'Scheduled', tone: 'blue' },
  draft: { label: 'Draft', tone: 'neutral' },
  stopped: { label: 'Stopped', tone: 'red' },
};

const known: Campaign[] = [
  ['Webinar invitation', 'Opened in 30 days', 'scheduled', 4906, null, null, 'Mon 09:00'],
  ['Welcome to Northwind', 'New this month', 'scheduled', 318, null, null, 'Thu 14:30'],
  ['October product update', 'Newsletter', 'sent', 8240, 45.2, 12.3, 'Oct 21, 2026'],
  ['Year in review', 'Newsletter', 'draft', 0, null, null, 'Edited Oct 20'],
  ['Autumn sale, last call', 'Customers', 'sent', 3120, 51.6, 18.4, 'Oct 19, 2026'],
  ['Holiday hours', 'Customers', 'draft', 0, null, null, 'Edited Oct 18'],
].map(([name, list, status, people, opened, clicked, when], index) => ({
  id: `known-${index}`,
  name: name as string,
  list: list as string,
  status: status as Status,
  test: name === 'Autumn sale, last call',
  people: people as number,
  opened: opened as number | null,
  clicked: clicked as number | null,
  day: Date.UTC(2026, 9, 26 - index),
  when: when as string,
}));

const topics = [
  ['Studio notes', 'Newsletter', 8112],
  ['New in the shop', 'Customers', 3064],
  ['Customer story', 'Newsletter', 7986],
  ['Beta build', 'Beta testers', 412],
  ['Weekend offer', 'Customers', 2980],
  ['Reading list', 'Newsletter', 7854],
] as const;
const dates = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

export const campaigns: Campaign[] = [
  ...known,
  ...Array.from({ length: 234 }, (_, index): Campaign => {
    const [topic, list, size] = topics[index % topics.length]!;
    const day = Date.UTC(2026, 9, 16 - index * 3);
    const stopped = index % 23 === 9;
    return {
      id: `past-${index}`,
      name: `${topic}, issue ${234 - index}`,
      list,
      status: stopped ? 'stopped' : 'sent',
      test: index % 11 === 4,
      people: stopped ? 1204 : size - index * (list === 'Newsletter' ? 17 : 1),
      opened: 34 + ((index * 37) % 190) / 10,
      clicked: 6 + ((index * 53) % 120) / 10,
      day,
      when: dates.format(day),
    };
  }),
];

export const campaignColumns: (TableColumn<Campaign> & {
  value?: (row: Campaign) => string | number | null;
})[] = [
  {
    id: 'name',
    header: 'Campaign',
    sortable: true,
    value: (row) => row.name,
    cell: (row) => (
      <TableTitle
        title={row.name}
        detail={row.list}
        badge={row.test && <Badge variant="outline">A/B test</Badge>}
      />
    ),
  },
  {
    id: 'status',
    header: 'Status',
    kind: 'pill',
    width: 128,
    sortable: true,
    value: (row) => statuses[row.status].label,
    cell: (row) => (
      <StatusPill tone={statuses[row.status].tone}>{statuses[row.status].label}</StatusPill>
    ),
  },
  {
    id: 'people',
    header: 'Sent to',
    kind: 'number',
    width: 104,
    sortable: true,
    value: (row) => row.people,
    cell: (row) => <TableNumber value={row.people} />,
  },
  {
    id: 'opened',
    header: 'Opened',
    kind: 'number',
    width: 104,
    sortable: true,
    value: (row) => row.opened,
    cell: (row) => <TableNumber value={row.opened} decimals={1} unit="%" />,
  },
  {
    id: 'clicked',
    header: 'Clicked',
    kind: 'number',
    width: 104,
    sortable: true,
    value: (row) => row.clicked,
    cell: (row) => <TableNumber value={row.clicked} decimals={1} unit="%" />,
  },
  {
    id: 'day',
    header: 'Date',
    kind: 'number',
    width: 140,
    sortable: true,
    value: (row) => row.day,
    cell: (row) => row.when,
  },
];

const more = [
  { value: 'over', label: 'over' },
  { value: 'under', label: 'under' },
];
export const campaignFields: FilterField[] = [
  {
    id: 'status',
    label: 'Status',
    icon: <CircleDot />,
    options: Object.entries(statuses).map(([value, { label }]) => ({ value, label })),
  },
  {
    id: 'list',
    label: 'List',
    icon: <List />,
    options: ['Newsletter', 'Customers', 'Beta testers', 'Opened in 30 days', 'New this month'].map(
      (name) => ({ value: name, label: name }),
    ),
  },
  {
    id: 'opened',
    label: 'Opened',
    icon: <Send />,
    operators: more,
    unit: '%',
    inputMode: 'decimal',
  },
  {
    id: 'clicked',
    label: 'Clicked',
    icon: <MousePointerClick />,
    operators: more,
    unit: '%',
    inputMode: 'decimal',
  },
];

export function passes(row: Campaign, { field, operator, values }: Filter) {
  if (!values.length) return true;
  if (field === 'status' || field === 'list') {
    return values.includes(row[field]) === (operator === 'is');
  }
  const value = row[field as 'opened' | 'clicked'];
  if (value === null) return false;
  return operator === 'over' ? value > Number(values[0]) : value < Number(values[0]);
}
