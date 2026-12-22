'use client';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LayoutGrid, List, Mail, Plus } from 'lucide-react';
import { api, useApi } from '../lib/api';
import { shortMoment } from './campaign-model';
import { Failure, NothingFound, useRows, Waiting } from './content-parts';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DataTable, TableNumber, TableTitle, type TableColumn } from './ds/data-table';
import { useDelayed } from './ds/delayed';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Pagination } from './ds/pagination';
import { Segment, Segmented } from './ds/segmented';
import { Skeleton } from './ds/skeleton';
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { Field, Input } from './ds/text-field';
import type { SavedDesign } from './email-builder/design';
import { EmailThumb } from './email-builder/email-thumb';
import { fillFields } from './email-builder/render';
import { words } from './save-dock';
import styles from './template-list.module.css';

const StarterPicker = dynamic(() => import('./email-builder/starter-picker'), {
  ssr: false,
  loading: () => (
    <Waiting>
      <Skeleton width="100%" height={420} />
    </Waiting>
  ),
});

type Row = {
  id: string;
  name: string;
  identifier: string;
  current_version: number;
  updated_at?: string;
  created_at?: string;
};
type Content = { html: string; variables: Record<string, unknown> };

const htmlStarter = {
  subject: 'Hello {{first_name}}',
  html: '<h1>Hello {{first_name}}</h1><p>Your update goes here.</p><a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Manage preferences</a>',
};
const identifierFrom = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '')
    .slice(0, 100);
const fromCampaign = (row: Row) => /^campaign-[0-9a-f]{8}-[0-9a-f-]{27}$/.test(row.identifier);
const detailOf = (row: Row) => (fromCampaign(row) ? 'Written in a campaign' : row.identifier);
const sampleValues = { first_name: 'Alex', last_name: 'Morgan', email: 'alex@example.test' };

function CreateTemplate({ onClose }: { onClose: () => void }) {
  const client = useQueryClient();
  const router = useRouter();
  const [name, setName] = useState('');
  const [typed, setTyped] = useState<string>();
  const [start, setStart] = useState('announcement');
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const identifier = typed ?? identifierFrom(name);
  const nameError = name.trim() ? undefined : 'Give the template a name.';
  const identifierError = /^[a-z][a-z0-9_-]{1,99}$/.test(identifier)
    ? undefined
    : 'Use small letters, numbers, - and _, starting with a letter.';
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setChecked(true);
    if (nameError || identifierError) {
      event.currentTarget
        .querySelector<HTMLInputElement>(`[name="${nameError ? 'name' : 'identifier'}"]`)
        ?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      let design: SavedDesign | null = null;
      let content: Record<string, unknown> = htmlStarter;
      if (start !== 'html') {
        const { startFrom } = await import('./email-builder/prepare');
        ({ design, ...content } = startFrom(start));
      }
      const created = await api<{ id: string }>('templates', 'POST', {
        name,
        identifier,
        content,
        design,
      });
      await client.invalidateQueries({ queryKey: ['api', 'templates'] });
      router.push(`/templates/${created.id}`);
    } catch (problem) {
      setError(problem);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="wide" onInteractOutside={(event) => event.preventDefault()}>
        <DialogHeader
          title="Create email template"
          description="Pick a starting point. You can change everything afterwards."
          closeDisabled={busy}
        />
        <form noValidate className={styles.form} onSubmit={(event) => void submit(event)}>
          <DialogBody>
            <div className={styles.stack}>
              <StarterPicker value={start} onChange={setStart} html />
              <div className={styles.pair}>
                <Field label="Template name" error={checked ? nameError : undefined}>
                  <Input
                    name="name"
                    maxLength={120}
                    value={name}
                    placeholder="Monthly update"
                    onChange={(event) => setName(event.target.value)}
                  />
                </Field>
                <Field
                  label="Template identifier"
                  help="Filled in for you. Developers use it to find this template."
                  error={checked && !nameError ? identifierError : undefined}
                >
                  <Input
                    mono
                    name="identifier"
                    maxLength={100}
                    spellCheck={false}
                    autoCapitalize="none"
                    value={identifier}
                    placeholder="monthly-update"
                    onChange={(event) => setTyped(event.target.value)}
                  />
                </Field>
              </div>
              {Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={busy}>
              Create template
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Picture({ row }: { row: Row }) {
  const query = useApi<Content>(`templates/${row.id}`);
  const values = {
    ...Object.fromEntries(
      Object.entries(query.data?.variables ?? {}).map(([name, value]) => [
        name,
        String(value ?? ''),
      ]),
    ),
    ...sampleValues,
  };
  if (query.data) return <EmailThumb title="" html={fillFields(query.data.html, values, true)} />;
  return query.error ? <Mail size={24} aria-hidden="true" /> : null;
}

function TemplateCard({ row }: { row: Row }) {
  const card = useRef<HTMLAnchorElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry!.isIntersecting) return;
        setNear(true);
        observer.disconnect();
      },
      { rootMargin: '300px' },
    );
    observer.observe(card.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <Link ref={card} href={`/templates/${row.id}`} className={styles.card}>
      <span className={styles.thumb}>{near && <Picture row={row} />}</span>
      <span className={styles.words}>
        <span className={styles.name} title={row.name}>
          {row.name}
        </span>
        <span className={styles.detail}>
          <span>{detailOf(row)}</span>
          <span className={styles.version}>v{row.current_version}</span>
        </span>
      </span>
    </Link>
  );
}

function Moment({ value }: { value?: string }) {
  if (!value) return <TableNumber value={null} />;
  return (
    <time dateTime={value} className={styles.date}>
      {shortMoment(value)}
    </time>
  );
}

const columns: TableColumn<Row>[] = [
  {
    id: 'name',
    header: 'Template',
    sortable: true,
    cell: (row) => (
      <TableTitle title={<span title={row.name}>{row.name}</span>} detail={detailOf(row)} />
    ),
  },
  {
    id: 'version',
    header: 'Version',
    kind: 'number',
    width: 104,
    sortable: true,
    cell: (row) => <TableNumber value={row.current_version} />,
  },
  {
    id: 'updated',
    header: 'Last saved',
    width: 148,
    sortable: true,
    firstSort: 'descending',
    cell: (row) => <Moment value={row.updated_at} />,
  },
  {
    id: 'created',
    header: 'Created',
    width: 148,
    sortable: true,
    firstSort: 'descending',
    cell: (row) => <Moment value={row.created_at} />,
  },
];

export function TemplateList({ editable }: { editable: boolean }) {
  const query = useApi<Row[]>('templates');
  const [creating, setCreating] = useState(false);
  const view = useSearchParams().get('view') === 'list' ? 'list' : 'gallery';
  const waiting = useDelayed(query.isPending);
  const rows = useRows(query.data ?? [], {
    text: (row) => `${row.name} ${detailOf(row)}`,
    sorts: {
      name: (row) => row.name,
      version: (row) => row.current_version,
      updated: (row) => (row.updated_at ? Date.parse(row.updated_at) : null),
      created: (row) => (row.created_at ? Date.parse(row.created_at) : null),
    },
    first: { column: 'updated', direction: 'descending' },
    pageSize: 24,
  });
  const show = (next: string) => {
    const url = new URL(location.href);
    if (next === 'list') url.searchParams.set('view', next);
    else url.searchParams.delete('view');
    history.replaceState(null, '', url);
  };
  const create = {
    label: 'Create template',
    icon: <Plus size={16} aria-hidden="true" />,
    onSelect: () => setCreating(true),
  };
  const retry = () => void query.refetch();
  const nothing = query.error ? (
    <Failure error={query.error} what="Your templates" onRetry={retry} />
  ) : (
    <NothingFound text={rows.text} onClear={() => rows.setText('')} />
  );
  const pages = rows.total > rows.pageSize && (
    <Pagination
      page={rows.page}
      total={rows.total}
      pageSize={rows.pageSize}
      onPageChange={rows.setPage}
    />
  );
  return (
    <PageBody>
      <PageHeader
        title="Templates"
        description="Reusable emails you design once and send again. Every save keeps the earlier version."
        primary={editable ? create : undefined}
      />
      {query.error && query.data && (
        <Banner
          tone="red"
          action={
            <Button variant="outline" size="sm" onClick={retry}>
              Try again
            </Button>
          }
        >
          The list could not be refreshed. {query.error.message}
        </Banner>
      )}
      {query.data?.length === 0 ? (
        <EmptyState
          className={styles.first}
          headingLevel={2}
          picture={<EmptyPicture name="campaigns" />}
          title="Design your first template"
          action={
            editable && (
              <Button variant="primary" leading={create.icon} onClick={create.onSelect}>
                Design a template
              </Button>
            )
          }
        >
          {editable
            ? 'Start from a ready design, make it yours, then use it in every campaign.'
            : 'Templates show up here as soon as someone on your team makes one.'}
        </EmptyState>
      ) : (
        <div className={styles.list}>
          <TableToolbar
            search={
              <TableSearch
                label="Search templates"
                value={rows.text}
                onValueChange={rows.setText}
              />
            }
            view={
              <Segmented label="Show templates as" value={view} onValueChange={show}>
                <Segment
                  value="gallery"
                  label="Gallery"
                  icon={<LayoutGrid size={16} aria-hidden="true" />}
                />
                <Segment value="list" label="List" icon={<List size={16} aria-hidden="true" />} />
              </Segmented>
            }
          />
          {view === 'list' ? (
            <DataTable
              label="Templates"
              noun="templates"
              lines={2}
              loading={query.isPending}
              columns={columns}
              rows={rows.shown}
              rowId={(row) => row.id}
              rowName={(row) => row.name}
              rowHref={(row) => `/templates/${row.id}`}
              total={rows.total}
              sort={rows.sort}
              onSortChange={rows.setSort}
              empty={nothing}
              footer={pages || undefined}
            />
          ) : rows.shown.length ? (
            <>
              <ul className={styles.gallery} aria-label="Templates">
                {rows.shown.map((row) => (
                  <li key={row.id}>
                    <TemplateCard row={row} />
                  </li>
                ))}
              </ul>
              {pages}
            </>
          ) : query.isPending ? (
            <div className={styles.gallery} role="status" aria-label="Loading templates">
              {waiting &&
                Array.from({ length: 8 }, (_, index) => (
                  <Skeleton key={index} width="100%" height={248} />
                ))}
            </div>
          ) : (
            <div className={styles.first}>{nothing}</div>
          )}
        </div>
      )}
      {creating && <CreateTemplate onClose={() => setCreating(false)} />}
    </PageBody>
  );
}
