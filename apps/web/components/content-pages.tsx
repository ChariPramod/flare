'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Download, Eye, Upload } from 'lucide-react';
import { pretty, useAction, useApi } from '../lib/api';
import { EditorSkeleton, Failure, Waiting } from './content-parts';
import styles from './content-pages.module.css';
import { useDrafts, useEditorDraft } from './drafts';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { PageBody, SectionCard } from './ds/page-layout';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { SaveDock, words } from './save-dock';
import { countFieldChanges } from './template-changes';

export { LayoutsPage } from './layout-pages';

type Dictionary = { locale: string; current_version: number; entries: Record<string, string> };
type Workflow = { identifier: string; definition: { name: string } };

const isLocale = (text: string) => /^[a-z]{2}_[A-Z]{2}$/.test(text);

function useSearchValue(read: (params: URLSearchParams) => string, first: string) {
  const [value, setValue] = useState(first);
  const latest = useRef(read);
  useEffect(() => {
    const restore = () => setValue(latest.current(new URLSearchParams(location.search)));
    restore();
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);
  return [value, setValue] as const;
}

function parsed(text: string): Record<string, string> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, string>)
      : null;
  } catch {
    return null;
  }
}

export function TranslationsPage({ editable }: { editable: boolean }) {
  const { confirmNavigation } = useDrafts();
  const workflows = useApi<{ data: Workflow[] }>('workflows?limit=100');
  const [workflow, setWorkflow] = useSearchValue((params) => params.get('workflow') ?? '', '');
  const list = workflows.data?.data;
  const choose = (next: string) => {
    if (next === workflow || !confirmNavigation()) return;
    setWorkflow(next);
    const url = new URL(location.href);
    url.searchParams.set('workflow', next);
    url.searchParams.delete('locale');
    history.pushState(null, '', url);
  };
  return (
    <PageBody>
      <PageHeader
        title="Translations"
        description="The words of each workflow in every language you send. A missing language or key falls back to en_US."
        controls={
          list?.length ? (
            <Select
              aria-label="Translation workflow"
              placeholder="Choose a workflow"
              className={styles.workflow}
              value={workflow}
              onValueChange={choose}
            >
              {list.map((item) => (
                <SelectItem key={item.identifier} value={item.identifier}>
                  {item.definition.name}
                </SelectItem>
              ))}
            </Select>
          ) : undefined
        }
      />
      {workflow ? (
        <DictionaryEditor key={workflow} workflow={workflow} editable={editable} />
      ) : (
        <div className={styles.empty}>
          {workflows.error ? (
            <Failure
              error={workflows.error}
              what="Your workflows"
              onRetry={() => void workflows.refetch()}
            />
          ) : !list ? (
            <Waiting>
              <EditorSkeleton height={320} />
            </Waiting>
          ) : list.length ? (
            <EmptyState
              headingLevel={2}
              picture={<EmptyPicture name="search" />}
              title="Choose a workflow to translate"
            >
              Each workflow has its own words, one list per language.
            </EmptyState>
          ) : (
            <EmptyState
              headingLevel={2}
              picture={<EmptyPicture name="events" />}
              title="Translations belong to a workflow"
              action={
                <Button variant="primary" href="/workflows">
                  Go to workflows
                </Button>
              }
            >
              Make a workflow first. Then add its words here in each language.
            </EmptyState>
          )}
        </div>
      )}
    </PageBody>
  );
}

function DictionaryEditor({ workflow, editable }: { workflow: string; editable: boolean }) {
  const { confirmNavigation } = useDrafts();
  const query = useApi<Dictionary[]>(`translations/${workflow}`);
  const [locale, setLocale] = useSearchValue((params) => {
    const wanted = params.get('locale') ?? '';
    return isLocale(wanted) ? wanted : 'en_US';
  }, 'en_US');
  const [typed, setTyped] = useState<{ from: string; text: string }>();
  const [localeError, setLocaleError] = useState<string>();
  const [error, setError] = useState<unknown>();
  const picker = useRef<HTMLInputElement>(null);
  const save = useAction(`translations/${workflow}/${locale}`, 'PUT');
  const saved = query.data?.find((item) => item.locale === locale);
  const draft = useEditorDraft(
    `translation:${workflow}:${locale}`,
    query.data ? pretty(saved?.entries ?? {}) : undefined,
    query.isError,
  );
  if (query.isPending)
    return (
      <Waiting>
        <EditorSkeleton height={420} />
      </Waiting>
    );
  if (!query.data)
    return (
      <div className={styles.empty}>
        <Failure
          error={query.error}
          what="These translations"
          onRetry={() => void query.refetch()}
        />
      </div>
    );
  const text = draft.value ?? '{}';
  const entries = parsed(text);
  const count = entries && Object.keys(entries).length;
  const pending = save.isPending || draft.pending;
  const locked = !editable || pending;
  const localeText = typed?.from === locale ? typed.text : locale;
  const load = (next: string) => {
    if (!isLocale(next)) return setLocaleError('Use a locale such as en_US or fr_FR.');
    setLocaleError(undefined);
    if (next === locale || !confirmNavigation()) return;
    setLocale(next);
    setTyped(undefined);
    setError(undefined);
    const url = new URL(location.href);
    url.searchParams.set('locale', next);
    history.pushState(null, '', url);
  };
  const store = async () => {
    if (locked) return;
    const finish = draft.startSaving();
    try {
      setError(undefined);
      await save.mutateAsync(JSON.parse(text));
      draft.saved(text);
    } catch (problem) {
      setError(problem);
    } finally {
      finish();
    }
  };
  const exportFile = () => {
    try {
      const data = JSON.stringify(JSON.parse(text), null, 2);
      const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${workflow}.${locale}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (problem) {
      setError(problem);
    }
  };
  const importFile = async (file: File) => {
    try {
      if (file.size > 262144) throw new Error('Maximum dictionary size is 256 KiB');
      draft.setValue(pretty(JSON.parse(await file.text())));
      setError(undefined);
    } catch (problem) {
      setError(problem);
    }
  };
  const changes = () => {
    const before = saved?.entries ?? {};
    if (!entries) return 1;
    const gone = Object.keys(before).filter((key) => !(key in entries)).length;
    return Math.max(1, gone + countFieldChanges(before, entries));
  };
  return (
    <>
      {query.error && (
        <Banner
          tone="red"
          action={
            <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        >
          {words(query.error)}
        </Banner>
      )}
      {!editable && (
        <Banner tone="neutral" icon={<Eye size={18} />}>
          You can look at these translations but not change them.
        </Banner>
      )}
      <SectionCard
        title="Language"
        description="Open a language you already have, or type a new one."
      >
        <div className={styles.languages}>
          {query.data.length > 0 && (
            <div role="group" aria-label="Saved languages" className={styles.saved}>
              {query.data.map((item) => (
                <Button
                  key={item.locale}
                  size="sm"
                  variant={item.locale === locale ? 'secondary' : 'outline'}
                  aria-pressed={item.locale === locale}
                  disabled={pending}
                  onClick={() => load(item.locale)}
                >
                  {item.locale}
                </Button>
              ))}
            </div>
          )}
          <form
            noValidate
            className={styles.locale}
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              load(localeText);
            }}
          >
            <Field label="Locale" error={localeError}>
              <Input
                mono
                spellCheck={false}
                autoCapitalize="none"
                placeholder="en_US"
                value={localeText}
                disabled={pending}
                onChange={(event) => setTyped({ from: locale, text: event.target.value })}
              />
            </Field>
            <Button type="submit" variant="outline" disabled={pending}>
              Load locale
            </Button>
          </form>
        </div>
      </SectionCard>
      <SectionCard title="Words">
        <div className={styles.stack}>
          <p className={styles.note}>
            Active locale: <strong>{locale}</strong> · Version{' '}
            {saved?.current_version ?? 'not saved'} · Reference entries with{' '}
            <code>{'{{t.key}}'}</code> in workflow content.
          </p>
          <Field
            label="Dictionary JSON"
            help={count === null ? undefined : `${count} ${count === 1 ? 'entry' : 'entries'}`}
            error={count === null ? 'This is not valid JSON yet.' : undefined}
          >
            <Textarea
              spellCheck={false}
              maxHeight={560}
              className={`${styles.code} ${styles.tall}`}
              value={text}
              disabled={locked}
              onChange={(event) => draft.setValue(event.target.value)}
            />
          </Field>
          <div className={styles.actions}>
            {editable && (
              <>
                <input
                  ref={picker}
                  type="file"
                  aria-label="Import JSON"
                  tabIndex={-1}
                  className="visually-hidden"
                  accept="application/json,.json"
                  disabled={pending}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = '';
                    if (file) void importFile(file);
                  }}
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  leading={<Upload size={16} aria-hidden="true" />}
                  onClick={() => picker.current?.click()}
                >
                  Import a file
                </Button>
              </>
            )}
            <Button
              variant="outline"
              size="sm"
              leading={<Download size={16} aria-hidden="true" />}
              onClick={exportFile}
            >
              Export JSON
            </Button>
          </div>
          {!draft.dirty && Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
        </div>
      </SectionCard>
      {editable && (
        <SaveDock
          count={draft.dirty ? changes() : 0}
          saving={pending}
          error={draft.dirty ? error : undefined}
          label="Save dictionary version"
          onSave={() => void store()}
          onDiscard={() => {
            draft.discard();
            setError(undefined);
          }}
        />
      )}
    </>
  );
}
