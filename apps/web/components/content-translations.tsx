'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useRef, useState } from 'react';
import { Download, History, Plus, Trash2, Upload } from 'lucide-react';
import { api, useApi } from '../lib/api';
import { FormDialog } from './audience-parts';
import { momentText } from './campaign-model';
import {
  base,
  changedEntries,
  isLocale,
  localeName,
  readEntries,
  type Entries,
} from './content-names';
import {
  CursorPages,
  EditorSkeleton,
  Failure,
  NothingFound,
  useReload,
  Waiting,
} from './content-parts';
import styles from './content-translations.module.css';
import { VersionList, type Version } from './content-versions';
import { useDrafts, useEditorDraft } from './drafts';
import { Badge } from './ds/badge';
import { Banner } from './ds/banner';
import { Button, IconButton } from './ds/button';
import { DataTable, TableNumber, TableTitle, type TableColumn } from './ds/data-table';
import { ConfirmDialog } from './ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from './ds/drawer';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { FilterChip, FilterChips } from './ds/filter-chip';
import { PageHeader, type PageAction } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { Pagination } from './ds/pagination';
import { Select, SelectItem } from './ds/select';
import { pageCountOf } from './ds/table-logic';
import { TableSearch, TableToolbar } from './ds/table-toolbar';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { toast } from './ds/toast';
import { readOnlyWords } from './layout-pages';
import { SaveDock, words } from './save-dock';
import { writeAddress, type CursorPage } from './sending-list';
import { ProblemBanner, ReadOnly } from './sending-parts';

type Dictionary = { locale: string; current_version: number; entries: Entries };
type Workflow = { identifier: string; definition: { name: string } };
type Translated = {
  id: string;
  workflow: string;
  name: string;
  keys: number;
  languages: { locale: string; base: boolean; missing_keys: string[]; updated_at: string }[];
};
type DictionaryVersion = Version & { keys: number };
type Rights = { writable: boolean; editable: boolean };

const maxFile = 262_144;
const pageSize = 50;
const missingText = (count: number) => (count ? `${count} missing` : 'Complete');

const columns: TableColumn<Translated>[] = [
  {
    id: 'workflow',
    header: 'Workflow',
    cell: (row) => (
      <TableTitle title={<span title={row.name}>{row.name}</span>} detail={row.workflow} />
    ),
  },
  {
    id: 'languages',
    header: 'Languages',
    width: 420,
    cell: (row) =>
      row.languages.length ? (
        <span className={styles.badges}>
          {row.languages.slice(0, 4).map(({ locale, missing_keys }) => (
            <Badge
              key={locale}
              tone={missing_keys.length ? 'amber' : 'neutral'}
              title={localeName(locale)}
            >
              {locale}
              {missing_keys.length > 0 && ` · ${missing_keys.length} missing`}
            </Badge>
          ))}
          {row.languages.length > 4 && <Badge>+{row.languages.length - 4}</Badge>}
        </span>
      ) : (
        'No language yet'
      ),
  },
  {
    id: 'keys',
    header: 'Texts',
    kind: 'number',
    width: 104,
    cell: (row) => <TableNumber value={row.keys} />,
  },
];

export function TranslationsPage(rights: Rights) {
  const params = useSearchParams();
  const router = useRouter();
  const { confirmNavigation } = useDrafts();
  const workflows = useApi<{ data: Workflow[] }>('workflows?limit=100');
  const workflow = params.get('workflow') ?? '';
  const list = workflows.data?.data ?? [];
  const known = list.some(({ identifier }) => identifier === workflow);
  const choose = (next: string) => {
    if (next !== workflow && confirmNavigation())
      router.push(`/translations?${new URLSearchParams({ workflow: next })}`);
  };
  const picker = list.length > 0 && (
    <Select
      aria-label="Translation workflow"
      placeholder="Choose a workflow"
      className={styles.workflow}
      value={workflow}
      onValueChange={choose}
    >
      {workflow && !known && <SelectItem value={workflow}>{workflow}</SelectItem>}
      {list.map((item) => (
        <SelectItem key={item.identifier} value={item.identifier}>
          {item.definition.name}
        </SelectItem>
      ))}
    </Select>
  );
  return workflow ? (
    <WorkflowWords key={workflow} workflow={workflow} picker={picker} {...rights} />
  ) : (
    <Overview picker={picker} none={workflows.data?.data.length === 0} {...rights} />
  );
}

const about =
  'The words of each workflow in every language you send. A missing text falls back to English (United States).';

function Overview({
  picker,
  none,
  writable,
  editable,
}: Rights & { picker: React.ReactNode; none: boolean }) {
  const after = useSearchParams().get('after') ?? '';
  const query = useApi<CursorPage<Translated>>(
    `platform/translations?limit=25${after ? `&after=${after}` : ''}`,
    undefined,
    true,
  );
  const rows = query.data?.data ?? [];
  return (
    <PageBody>
      <PageHeader title="Translations" description={about} controls={picker} />
      {!editable && <ReadOnly>{readOnlyWords('translations', writable)}</ReadOnly>}
      <DataTable
        label="Translated workflows"
        noun="workflows"
        lines={2}
        loading={query.isPending}
        refreshing={query.isPlaceholderData}
        columns={columns}
        rows={rows}
        rowId={(row) => row.id}
        rowName={(row) => row.name}
        rowHref={(row) => `/translations?${new URLSearchParams({ workflow: row.workflow })}`}
        empty={
          query.error ? (
            <Failure
              error={query.error}
              what="Your translations"
              onRetry={() => void query.refetch()}
            />
          ) : (
            <EmptyState
              headingLevel={2}
              picture={<EmptyPicture name={none ? 'events' : 'search'} />}
              title={
                !editable
                  ? 'No translations here yet'
                  : none
                    ? 'Translations belong to a workflow'
                    : 'Send every person their own language'
              }
              action={
                none &&
                editable && (
                  <Button variant="primary" href="/workflows">
                    Go to workflows
                  </Button>
                )
              }
            >
              {!editable
                ? 'The languages of each workflow show up here.'
                : none
                  ? 'Make a workflow first. Then add its words here in each language.'
                  : 'Choose a workflow above and write its words. Then use them in its content as {{t.key}}.'}
            </EmptyState>
          )
        }
        footer={
          (after || query.data?.has_more) && (
            <CursorPages
              noun="workflows"
              after={after}
              last={rows.at(-1)?.id}
              hasMore={Boolean(query.data?.has_more) && !query.isPlaceholderData}
              onTurn={(next) => writeAddress('', { after: next }, 'push')}
            />
          )
        }
      />
    </PageBody>
  );
}

function WorkflowWords({
  workflow,
  picker,
  writable,
  editable,
}: Rights & { workflow: string; picker: React.ReactNode }) {
  const params = useSearchParams();
  const { confirmNavigation } = useDrafts();
  const query = useApi<Dictionary[]>(`translations/${workflow}`);
  const [adding, setAdding] = useState(false);
  const [localeError, setLocaleError] = useState<string>();
  const dictionaries = query.data ?? [];
  const wanted = params.get('locale') ?? '';
  const other = dictionaries.find((item) => item.locale !== base)?.locale;
  const locale = isLocale(wanted) ? wanted : (other ?? base);
  const baseEntries = dictionaries.find((item) => item.locale === base)?.entries ?? {};
  const locales = [
    base,
    ...dictionaries.map((item) => item.locale).filter((name) => name !== base),
  ];
  if (!locales.includes(locale)) locales.push(locale);
  const show = (next: string) => {
    if (next === locale || !confirmNavigation()) return false;
    writeAddress('', { locale: next }, 'push');
    return true;
  };
  const add: PageAction = {
    label: 'Add a language',
    icon: <Plus size={16} aria-hidden="true" />,
    onSelect: () => setAdding(true),
  };
  const chips = (
    <FilterChips label="Languages">
      {locales.map((name) => {
        const entries = dictionaries.find((item) => item.locale === name)?.entries;
        const missing = Object.keys(baseEntries).filter((key) => !entries?.[key]).length;
        return (
          <FilterChip
            key={name}
            selected={name === locale}
            title={name}
            onSelectedChange={() => show(name)}
          >
            {localeName(name)}
            {name !== base && missing > 0 && (
              <span className={styles.missing}> {missingText(missing)}</span>
            )}
          </FilterChip>
        );
      })}
    </FilterChips>
  );
  return (
    <PageBody>
      {!query.data ? (
        <>
          <PageHeader
            back={{ label: 'All translations', href: '/translations' }}
            title="Translations"
            description={about}
            controls={picker}
          />
          {query.error ? (
            <div className={styles.empty}>
              <Failure
                error={query.error}
                what="These translations"
                onRetry={() => void query.refetch()}
              />
            </div>
          ) : (
            <Waiting>
              <EditorSkeleton height={420} />
            </Waiting>
          )}
        </>
      ) : (
        <LanguageEditor
          key={locale}
          workflow={workflow}
          locale={locale}
          saved={dictionaries.find((item) => item.locale === locale)}
          baseEntries={baseEntries}
          readFailed={query.isError}
          problem={
            <ProblemBanner
              error={query.error}
              title="This may be out of date"
              onRetry={() => void query.refetch()}
            />
          }
          picker={picker}
          chips={chips}
          add={add}
          writable={writable}
          editable={editable}
        />
      )}
      <FormDialog
        open={adding}
        onClose={() => {
          setAdding(false);
          setLocaleError(undefined);
        }}
        title="Add a language"
        description="Write its texts next to English, or import a file. It is saved with its first text."
        submitLabel="Add language"
        submit={(form) => {
          const next = String(form.get('locale')).trim();
          const wrong = isLocale(next)
            ? undefined
            : 'Write a language and a country, such as fr_FR or pt_BR.';
          setLocaleError(wrong);
          if (wrong) return undefined;
          show(next);
          return Promise.resolve();
        }}
      >
        <Field
          label="Language"
          help="Language and country, such as fr_FR for French in France."
          error={localeError}
        >
          <Input
            mono
            name="locale"
            list="common-locales"
            spellCheck={false}
            autoCapitalize="none"
            placeholder="fr_FR"
          />
        </Field>
        <datalist id="common-locales">
          {['fr_FR', 'es_ES', 'pt_BR', 'de_DE', 'it_IT', 'ar_SA', 'nl_NL', 'ja_JP']
            .filter((name) => !locales.includes(name))
            .map((name) => (
              <option key={name} value={name}>
                {localeName(name)}
              </option>
            ))}
        </datalist>
      </FormDialog>
    </PageBody>
  );
}

function LanguageEditor({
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
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [held, setHeld] = useState<ReadonlySet<string>>(new Set());
  const [wantedPage, setPage] = useState(1);
  const [newKey, setNewKey] = useState('');
  const [panel, setPanel] = useState<'versions' | 'delete'>();
  const [asked, setAsked] = useState<DictionaryVersion>();
  const [asking, setAsking] = useState(false);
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
      <div className={styles.tray} ref={table}>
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
                  onSelectedChange={(on) => {
                    setOnlyMissing(on);
                    setHeld(new Set());
                    setPage(1);
                  }}
                >
                  Missing only
                </FilterChip>
              </FilterChips>
            )}
          </TableToolbar>
          <p className={styles.note}>
            {saved ? `Version ${saved.current_version}` : 'Not saved yet'}. Use a text in the
            workflow as <code>{'{{t.key}}'}</code>.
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
                <tr key={key} data-missing={missing.includes(key) || undefined}>
                  <th scope="row">
                    <span className={styles.key}>
                      <code title={key}>{key}</code>
                      {!isBase && !(key in baseEntries) && (
                        <Badge tone="amber">Not in English</Badge>
                      )}
                      {isBase && editable && (
                        <IconButton
                          label={`Remove ${key}`}
                          size="xs"
                          disabled={pending}
                          onClick={() => draft.setValue(({ [key]: _removed, ...rest }) => rest)}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </IconButton>
                      )}
                    </span>
                  </th>
                  {!isBase && <td className={styles.source}>{baseEntries[key] ?? '–'}</td>}
                  <td>
                    <Textarea
                      rows={1}
                      maxHeight={240}
                      maxLength={10_000}
                      aria-label={`${key} in ${localeName(locale)}`}
                      placeholder={
                        isBase || !baseEntries[key] ? 'Write the text' : 'Missing, English is sent'
                      }
                      className={styles.entry}
                      value={entries[key] ?? ''}
                      readOnly={!editable}
                      disabled={pending}
                      onChange={(event) => set(key, event.target.value)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : search ? (
          <NothingFound text={text} onClear={() => setText('')} />
        ) : onlyMissing ? (
          <EmptyState
            title="Nothing is missing"
            action={
              <Button variant="outline" onClick={() => setOnlyMissing(false)}>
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
      <Drawer open={panel === 'versions'} onOpenChange={(open) => !open && setPanel(undefined)}>
        <DrawerContent aria-describedby={undefined}>
          <DrawerHeader title="Versions" description={localeName(locale)} />
          <DrawerBody>
            <VersionList<DictionaryVersion>
              path={path}
              detail={(row) => `${row.keys} ${row.keys === 1 ? 'text' : 'texts'}`}
              actions={(row) =>
                editable &&
                !row.current && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Restore version ${row.version}`}
                    onClick={() => {
                      setAsked(row);
                      setAsking(true);
                    }}
                  >
                    Restore
                  </Button>
                )
              }
            />
          </DrawerBody>
        </DrawerContent>
      </Drawer>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<History size={18} aria-hidden="true" />}
        title={`Restore version ${asked?.version}?`}
        description={`${asked ? `It was saved ${momentText(asked.created_at)}. ` : ''}Its texts become a new version. The version you have now stays in the list${count ? ', but your unsaved changes are dropped' : ''}.`}
        confirmLabel="Restore"
        confirmVariant="primary"
        onConfirm={async () => {
          await api(`${path}/versions/${asked!.version}/restore`, 'POST');
          draft.discard();
          setPanel(undefined);
          toast.success(`Version ${asked!.version} is restored`);
          await reload();
        }}
      />
      <ConfirmDialog
        open={panel === 'delete'}
        onOpenChange={(open) => !open && setPanel(undefined)}
        title={`Delete ${localeName(locale)}?`}
        description="People who read this language get English instead. This cannot be undone, so export the texts first if you may need them."
        confirmLabel="Delete language"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await api(path, 'DELETE');
          draft.discard();
          toast.success(`${localeName(locale)} is deleted`);
          await reload('none');
          writeAddress('', { locale: base });
          await reload();
        }}
      />
    </>
  );
}
