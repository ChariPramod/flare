'use client';

import { Code, Download, Eye, History, Plus, Trash2, Upload } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { api, useApi, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { base, changedEntries, localeName, readEntries, type Entries } from '../content-names';
import { NothingFound, useReload } from '../content-parts';
import styles from '../content-translations.module.css';
import { useEditorDraft } from '../drafts';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { EmptyState } from '../ds/empty-state';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { PageHeader, type PageAction } from '../ds/page-header';
import { Pagination } from '../ds/pagination';
import { pageCountOf } from '../ds/table-logic';
import { TableSearch, TableToolbar } from '../ds/table-toolbar';
import { Field, Input } from '../ds/text-field';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import { readOnlyWords } from '../read-only-words';
import { SaveDock, words } from '../save-dock';
import { writeAddress } from '../sending-list';
import { ReadOnly } from '../sending-parts';
import { isMessage } from '../workflows/steps';
import { placesOf } from './gaps';
import { LanguagePanels, type Panel } from './language-panels';
import { TextRow } from './text-row';
import { about, type Dictionary, type Rights } from './types';

const maxFile = 262_144;
const pageSize = 50;

export function LanguageEditor({
  workflow,
  locale,
  saved,
  baseEntries,
  readFailed,
  problem,
  picker,
  chips,
  add,
  writable,
  editable,
}: Rights & {
  workflow: string;
  locale: string;
  saved?: Dictionary;
  baseEntries: Entries;
  readFailed: boolean;
  problem: React.ReactNode;
  picker: React.ReactNode;
  chips: React.ReactNode;
  add: PageAction;
}) {
  const path = `platform/translations/${workflow}/${locale}`;
  const reload = useReload('translations');
  const initial = saved?.entries ?? {};
  const draft = useEditorDraft<Entries>(`translation:${workflow}:${locale}`, initial, readFailed);
  const [error, setError] = useState<unknown>();
  const [fileError, setFileError] = useState<unknown>();
  const [text, setText] = useState('');
  const onlyMissing = useSearchParams().get('missing') === '1' && locale !== base;
  const showMissing = (on: boolean) => {
    writeAddress('', { missing: on ? '1' : '' });
    setHeld(new Set());
    setPage(1);
  };
  const row = useApi<WorkflowRow>(`workflows/${encodeURIComponent(workflow)}`).data;
  const places = row && placesOf(row);
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  const [wantedPage, setPage] = useState(1);
  const [newKey, setNewKey] = useState('');
  const [panel, setPanel] = useState<Panel>();
  const file = useRef<HTMLInputElement>(null);
  const table = useRef<HTMLDivElement>(null);
  const isBase = locale === base;
  const entries = draft.value ?? initial;
  const pending = draft.pending;
  const changes = changedEntries(initial, entries);
  const count = Object.keys(changes).length;
  const keys = [...new Set([...Object.keys(baseEntries), ...Object.keys(entries)])].toSorted();
  const missing = isBase ? [] : Object.keys(baseEntries).filter((key) => !entries[key]);
  const search = text.trim().toLowerCase();
  const found = keys.filter(
    (key) =>
      (!onlyMissing || held.has(key) || missing.includes(key)) &&
      `${key} ${baseEntries[key] ?? ''} ${entries[key] ?? ''}`.toLowerCase().includes(search),
  );
  const page = Math.min(wantedPage, pageCountOf(found.length, pageSize));
  const rows = found.slice((page - 1) * pageSize, page * pageSize);
  const set = (key: string, value: string) => {
    if (onlyMissing) setHeld((now) => new Set(now).add(key));
    draft.setValue((now) => ({ ...now, [key]: value }));
  };
  const keyProblem = !newKey.trim()
    ? undefined
    : /\s/.test(newKey.trim())
      ? 'Write the key without spaces, such as greeting.'
      : keys.includes(newKey.trim())
        ? 'This key is already in the list.'
        : undefined;
  const addKey = () => {
    const key = newKey.trim();
    if (!key || keyProblem) return;
    set(key, '');
    setNewKey('');
    setText(key);
    setPage(1);
    requestAnimationFrame(() => table.current?.querySelector('textarea')?.focus());
  };
  const store = async () => {
    if (!editable || pending || !count) return;
    const submitted = entries;
    const written = Object.fromEntries(Object.entries(submitted).filter(([, value]) => value));
    const finish = draft.startSaving();
    setError(undefined);
    try {
      if (saved) await api(path, 'PATCH', { entries: changes });
      else await api(path, 'PUT', { entries: written });
      toast.success(`${localeName(locale)} is saved`);
      await reload();
      draft.saved(submitted, written);
      setHeld(new Set());
    } catch (failure) {
      setError(failure);
    } finally {
      finish();
    }
  };
  const importFile = async (chosen: File) => {
    try {
      if (chosen.size > maxFile) throw new Error('This file is too big. The limit is 256 KB.');
      const imported = readEntries(await chosen.text());
      setFileError(undefined);
      draft.setValue((now) => ({ ...now, ...imported }));
      setHeld((now) => new Set([...now, ...Object.keys(imported)]));
      toast.success(`${Object.keys(imported).length} texts read from ${chosen.name}`, {
        description: 'Look at them, then save.',
      });
    } catch (failure) {
      setFileError(failure);
    }
  };
  const exportFile = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(entries, null, 2)], { type: 'application/json' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `${workflow}.${locale}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const actions: PageAction[] = [
    {
      label: 'Preview',
      icon: <Eye size={16} aria-hidden="true" />,
      disabled: !row?.definition.steps.some(({ type }) => isMessage(type)),
      onSelect: () => setPanel('preview'),
    },
    ...(editable
      ? [
          {
            label: 'Import JSON',
            icon: <Upload size={16} aria-hidden="true" />,
            disabled: pending,
            onSelect: () => file.current?.click(),
          },
        ]
      : []),
    {
      label: 'Export JSON',
      icon: <Download size={16} aria-hidden="true" />,
      disabled: !Object.keys(entries).length,
      onSelect: exportFile,
    },
    {
      label: 'API request',
      icon: <Code size={16} aria-hidden="true" />,
      onSelect: () => setPanel('code'),
    },
    ...(saved
      ? [
          {
            label: 'Versions',
            icon: <History size={16} aria-hidden="true" />,
            onSelect: () => setPanel('versions'),
          },
        ]
      : []),
    ...(editable && saved && !isBase
      ? [
          {
            label: 'Delete this language',
            icon: <Trash2 size={16} aria-hidden="true" />,
            danger: true,
            onSelect: () => setPanel('delete'),
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader
        back={{ label: 'All translations', href: '/translations' }}
        title="Translations"
        description={about}
        controls={picker}
        primary={editable ? add : undefined}
        actions={actions}
      />
      {problem}
      {!editable && <ReadOnly>{readOnlyWords('translations', writable)}</ReadOnly>}
      {chips}
      <input
        ref={file}
        type="file"
        aria-label="Import JSON"
        tabIndex={-1}
        className="visually-hidden"
        accept="application/json,.json"
        disabled={!editable || pending}
        onChange={(event) => {
          const chosen = event.target.files?.[0];
          event.target.value = '';
          if (chosen) void importFile(chosen);
        }}
      />
      {Boolean(fileError) && (
        <Banner
          tone="red"
          title="The file was not imported"
          onDismiss={() => setFileError(undefined)}
        >
          {words(fileError)}
        </Banner>
      )}
      <div className={styles.tray} ref={table} data-tour="translations-missing">
        <div className={styles.bar}>
          <TableToolbar
            search={
              <TableSearch
                label="Search texts"
                value={text}
                onValueChange={(next) => {
                  setText(next);
                  setPage(1);
                }}
              />
            }
          >
            {!isBase && (
              <FilterChips label="Filter">
                <FilterChip
                  selected={onlyMissing}
                  count={missing.length}
                  onSelectedChange={showMissing}
                >
                  Missing only
                </FilterChip>
              </FilterChips>
            )}
          </TableToolbar>
          <p className={styles.note}>
            {saved ? `Version ${saved.current_version}` : 'Not saved yet'}. Use a text in the{' '}
            <TextLink href={hrefOf('workflow', { id: workflow })}>workflow</TextLink> as{' '}
            <code>{'{{t.key}}'}</code>.
          </p>
        </div>
        {rows.length ? (
          <table className={styles.table} data-base={isBase || undefined}>
            <thead>
              <tr>
                <th scope="col">Key</th>
                <th scope="col">
                  {localeName(base)} <code>{base}</code>
                </th>
                {!isBase && (
                  <th scope="col">
                    {localeName(locale)} <code>{locale}</code>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((key) => (
                <TextRow
                  key={key}
                  name={key}
                  locale={locale}
                  english={baseEntries[key]}
                  value={entries[key] ?? ''}
                  missing={missing.includes(key)}
                  places={places && (places.get(key) ?? [])}
                  editable={editable}
                  pending={pending}
                  onChange={(value) => set(key, value)}
                  onRemove={() => draft.setValue(({ [key]: _removed, ...rest }) => rest)}
                />
              ))}
            </tbody>
          </table>
        ) : search ? (
          <NothingFound text={text} onClear={() => setText('')} />
        ) : onlyMissing ? (
          <EmptyState
            title="Nothing is missing"
            action={
              <Button variant="outline" onClick={() => showMissing(false)}>
                Show all texts
              </Button>
            }
          >
            Every text has a translation in {localeName(locale)}.
          </EmptyState>
        ) : isBase || !editable ? (
          <EmptyState headingLevel={2} title="No texts yet">
            {editable
              ? 'Add the first key below, or import a JSON file. English comes first, and the other languages follow its keys.'
              : 'Nobody wrote texts for this workflow yet.'}
          </EmptyState>
        ) : (
          <EmptyState headingLevel={2} title="Write the English texts first">
            The other languages follow the keys of {localeName(base)}.
          </EmptyState>
        )}
        {found.length > pageSize && (
          <div className={styles.foot}>
            <Pagination
              page={page}
              total={found.length}
              pageSize={pageSize}
              onPageChange={setPage}
            />
          </div>
        )}
        {editable && isBase && (
          <form
            noValidate
            className={styles.add}
            onSubmit={(event) => {
              event.preventDefault();
              addKey();
            }}
          >
            <Field label="New key" error={keyProblem}>
              <Input
                mono
                maxLength={100}
                spellCheck={false}
                autoCapitalize="none"
                placeholder="greeting"
                value={newKey}
                disabled={pending}
                onChange={(event) => setNewKey(event.target.value)}
              />
            </Field>
            <Button
              type="submit"
              variant="outline"
              leading={<Plus size={16} aria-hidden="true" />}
              disabled={pending || !newKey.trim() || Boolean(keyProblem)}
            >
              Add key
            </Button>
          </form>
        )}
      </div>
      {editable && (
        <SaveDock
          count={draft.dirty ? Math.max(1, count) : 0}
          saving={pending}
          error={error}
          label={`Save ${localeName(locale)}`}
          onSave={() => void store()}
          onDiscard={() => {
            draft.discard();
            setError(undefined);
          }}
        />
      )}
      <LanguagePanels
        path={path}
        workflow={workflow}
        locale={locale}
        row={row}
        texts={isBase ? entries : { ...baseEntries, ...entries }}
        unsaved={count > 0}
        editable={editable}
        panel={panel}
        onPanel={setPanel}
        onDrop={draft.discard}
      />
    </>
  );
}
