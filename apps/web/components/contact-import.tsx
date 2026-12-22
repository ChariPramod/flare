'use client';

import { ArrowRight, ListPlus, ListTree } from 'lucide-react';
import { useId, useMemo, useRef, useState } from 'react';
import { api, useApi } from '../lib/api';
import {
  columnMap,
  headOf,
  largeBytes,
  quickBytes,
  quickRows,
  rowsOf,
  startImport,
} from '../lib/contact-import';
import { fieldName } from '../lib/segment-rules';
import { messageOf, RetryBanner } from './audience-parts';
import styles from './contact-import.module.css';
import { EarlierImports, ImportProgress } from './contact-import-run';
import { useEditorDraft } from './drafts';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import { ChoiceCard, ChoiceCards } from './ds/choice-card';
import { Dialog, DialogBody, DialogContent, DialogHeader } from './ds/dialog';
import { Dropzone } from './ds/dropzone';
import { Select, SelectItem, SelectSeparator } from './ds/select';
import { Field, Input } from './ds/text-field';
import { ReviewItem, ReviewList, Wizard, WizardDone, type WizardStep } from './ds/wizard';

export type ContactList = { id: string; name: string; contact_count: number };
type Source = { format: 'csv' | 'tsv' | 'json' | 'xlsx'; data: string; sheet?: string };
type Validation = {
  valid: number;
  duplicates: number;
  errors: { row: number; message: string }[];
  error_count: number;
  existing: number;
  skipped_deleted: number;
  opt_outs?: number;
};
type Preview = {
  headers: string[];
  sample: string[][];
  rows: number;
  sheets?: string[];
  sheet?: string;
  validation?: Validation;
};
type ImportDraft = {
  filename: string;
  source?: Source;
  preview?: Preview;
  mapping: Record<string, string>;
  listMode: 'new' | 'existing';
  listName: string;
  listId: string;
  reviewed: boolean;
  skipInvalid?: boolean;
  large?: File;
};
type ImportResult = {
  imported: number;
  duplicates: number;
  created: number;
  updated: number;
  skipped_deleted: number;
  skipped_invalid?: number;
  opt_outs_kept?: number;
  list_id: string | null;
  list_name: string | null;
};
const fieldLabels: Record<string, string> = {
  email: 'Email',
  first_name: 'First name',
  last_name: 'Last name',
  unsubscribed: 'Unsubscribed (yes or no)',
};
const empty: ImportDraft = {
  filename: '',
  mapping: {},
  listMode: 'new',
  listName: '',
  listId: '',
  reviewed: false,
};
function suggestedMapping(headers: string[], properties: { name: string }[]) {
  const aliases: Record<string, string> = {
    email: 'email',
    emailaddress: 'email',
    emailaddr: 'email',
    firstname: 'first_name',
    givenname: 'first_name',
    lastname: 'last_name',
    surname: 'last_name',
    familyname: 'last_name',
    unsubscribed: 'unsubscribed',
    optout: 'unsubscribed',
  };
  const used = new Set<string>();
  return Object.fromEntries(
    headers.map((header) => {
      const normalized = header.toLowerCase().replace(/[^a-z0-9]/g, '');
      const property = properties.find(
        (p) => header === p.name || header === `properties.${p.name}`,
      );
      const candidate = aliases[normalized] ?? (property ? `properties.${property.name}` : '');
      const target = used.has(candidate) ? '' : candidate;
      if (target) used.add(target);
      return [header, target];
    }),
  );
}
function mapped(values: Record<string, string>) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value));
}
async function fileSource(file: File): Promise<Source> {
  const format = file.name.split('.').pop()?.toLowerCase();
  if (format !== 'xlsx') return { format: format as Source['format'], data: await file.text() };
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return { format: 'xlsx', data: btoa(binary) };
}

const isTable = (name: string) => /\.(csv|tsv)$/i.test(name);
async function readFile(file: File): Promise<{ source: Source; rows?: number }> {
  if (!isTable(file.name)) {
    if (file.size > quickBytes)
      throw new Error(
        'An Excel or JSON file can hold up to 5,000 rows and 2 MB. Save it as CSV to import more.',
      );
    return { source: await fileSource(file) };
  }
  const source = await fileSource(file);
  const rows = rowsOf(source.data);
  if (file.size <= quickBytes && rows <= quickRows) return { source };
  return { source: { ...source, data: headOf(source.data) }, rows };
}

const skip = 'skip';
const create = 'create';
const extensions = ['.csv', '.tsv', '.json', '.xlsx'];
const count = (value: number, one: string, many = `${one}s`) =>
  `${value.toLocaleString('en')} ${value === 1 ? one : many}`;

type Reading = { file: File; failed?: string };

export function ContactImport({
  close,
  complete,
}: {
  close: () => void;
  complete: (listId: string | null) => void;
}) {
  const properties = useApi<{ name: string; type: string }[]>('contact-properties');
  const lists = useApi<ContactList[]>('contact-lists');
  const draft = useEditorDraft<ImportDraft>('contact-import:new', empty);
  const value = draft.value ?? empty;
  const [resumed, setResumed] = useState(draft.dirty);
  const [turn, setTurn] = useState(0);
  const [reading, setReading] = useState<Reading>();
  const [fieldProblem, setFieldProblem] = useState({ header: '', text: '' });
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<ImportResult>();
  const [started, setStarted] = useState<{ id: string }>();
  const lock = useRef(false);
  const latest = useRef(0);
  const ids = useId();
  const busy = draft.pending || working;
  const { preview, source } = value;
  const known = (properties.data ?? []).map(({ name }) => `properties.${name}`);
  const fields = [...Object.keys(fieldLabels), ...known];
  const file = useMemo(
    () => value.large ?? (source ? new File([source.data], value.filename) : null),
    [source, value.filename, value.large],
  );

  async function locked<T>(action: () => Promise<T>) {
    if (lock.current || draft.pending) throw new Error('Wait for the current step to finish.');
    lock.current = true;
    setWorking(true);
    const finish = draft.startSaving();
    try {
      return await action();
    } finally {
      finish();
      lock.current = false;
      setWorking(false);
    }
  }
  const load = async (next: File) => {
    const turnOf = ++latest.current;
    setReading({ file: next });
    try {
      const loaded = await locked(async () => {
        const { source: read, rows } = await readFile(next);
        const found = await api<Preview>('contacts/import/preview', 'POST', { source: read });
        return { read, found: rows ? { ...found, rows } : found, large: Boolean(rows) };
      });
      if (turnOf !== latest.current) return;
      const { read, found, large } = loaded;
      draft.setValue({
        ...empty,
        source: { ...read, ...(found.sheet ? { sheet: found.sheet } : {}) },
        filename: next.name,
        listName: next.name.replace(/\.[^.]+$/, '').slice(0, 120),
        preview: found,
        mapping: suggestedMapping(found.headers, properties.data ?? []),
        ...(large && { large: next }),
      });
      setReading(undefined);
      setResumed(false);
    } catch (error) {
      if (turnOf === latest.current) setReading({ file: next, failed: messageOf(error) });
    }
  };
  const drop = () => {
    latest.current++;
    setReading(undefined);
    setResumed(false);
    if (!lock.current) draft.discard();
  };
  const selectSheet = async (sheet: string) => {
    if (!source) return;
    setFieldProblem({ header: '', text: '' });
    try {
      const next = { ...source, sheet };
      const found = await locked(() =>
        api<Preview>('contacts/import/preview', 'POST', { source: next }),
      );
      draft.setValue({
        ...value,
        source: next,
        preview: found,
        reviewed: false,
        mapping: suggestedMapping(found.headers, properties.data ?? []),
      });
    } catch (error) {
      setFieldProblem({ header: 'worksheet', text: messageOf(error) });
    }
  };
  const map = (header: string, target: string) =>
    draft.setValue({
      ...value,
      reviewed: false,
      mapping: { ...value.mapping, [header]: target },
    });
  const addField = async (header: string, name: string) => {
    setFieldProblem({ header: '', text: '' });
    try {
      await locked(async () => {
        await api('contact-properties', 'POST', { name, type: 'string', fallback: null });
        await properties.refetch();
      });
      map(header, `properties.${name}`);
    } catch (error) {
      setFieldProblem({ header, text: messageOf(error) });
    }
  };
  const review = async () => {
    if (value.large) return draft.setValue({ ...value, reviewed: true });
    const checked = await locked(() =>
      api<Preview>('contacts/import/preview', 'POST', {
        source,
        mapping: mapped(value.mapping),
      }),
    );
    draft.setValue({ ...value, preview: checked, reviewed: true });
  };
  const validation = value.reviewed ? preview?.validation : undefined;
  const errors = validation?.error_count ?? validation?.errors.length ?? 0;
  const usable = Boolean(validation && (validation.valid > 0 || validation.opt_outs));
  const startLarge = (large: File) =>
    locked(async () => {
      const list =
        value.listMode === 'existing'
          ? { id: value.listId }
          : (lists.data?.find(({ name }) => name === value.listName.trim()) ??
            (await api<{ id: string }>('contact-lists', 'POST', { name: value.listName.trim() })));
      const map = columnMap(value.mapping, properties.data ?? []);
      const { id } = await startImport(large, map, list.id);
      draft.saved(value, empty);
      setStarted({ id });
      complete(list.id);
    });
  const save = () =>
    locked(async () => {
      const saved = await api<ImportResult>('contacts/import', 'POST', {
        source,
        mapping: mapped(value.mapping),
        ...(errors > 0 && value.skipInvalid ? { skip_invalid: true } : {}),
        ...(value.listMode === 'new'
          ? { list_name: value.listName.trim() }
          : { list_id: value.listId }),
      });
      draft.saved(value, empty);
      setResult(saved);
      complete(saved.list_id);
    });

  const targets = Object.values(value.mapping).filter(Boolean);
  const twice = targets.find((target, index) => targets.indexOf(target) !== index);
  const labelOf = (field: string) => fieldLabels[field] ?? field.replace('properties.', '');
  const columnsProblem = !targets.includes('email')
    ? 'Choose the column that holds the email address.'
    : twice
      ? `Two columns go to “${labelOf(twice)}”. Keep one of them.`
      : '';
  const listProblem =
    value.listMode === 'new'
      ? value.listName.trim()
        ? ''
        : 'Give the list a name.'
      : lists.data?.some(({ id }) => id === value.listId)
        ? ''
        : 'Choose a list.';
  const reviewProblem = !usable
    ? 'No row can be imported. Correct the file and choose it again.'
    : errors > 0 && !value.skipInvalid
      ? 'Skip the rows with a problem, or correct the file.'
      : '';
  const listLabel =
    value.listMode === 'new'
      ? value.listName.trim()
      : lists.data?.find(({ id }) => id === value.listId)?.name;
  const used = targets.length;
  const only = (id: string, message: string) => (message ? [{ id, message }] : []);

  const steps: WizardStep[] = [
    {
      label: 'File',
      title: 'Choose a file',
      description:
        'The first row names the columns. A CSV file can be up to 40 MB, an Excel or JSON file up to 5,000 rows. Save older .xls files as .xlsx or CSV first.',
      errors: only(`${ids}-file`, preview && !reading ? '' : 'Choose a file to import.'),
      content: ({ showErrors }) => (
        <>
          <Field
            id={`${ids}-file`}
            label="Contact file"
            error={showErrors && !reading && !preview ? 'Choose a file to import.' : ''}
          >
            <Dropzone
              file={reading?.file ?? file}
              extensions={extensions}
              maxBytes={largeBytes}
              title="Drop a CSV or Excel file here"
              hint="CSV, TSV, JSON or .xlsx"
              disabled={properties.isPending}
              upload={
                reading
                  ? {
                      state: reading.failed ? 'failed' : 'uploading',
                      sent: reading.failed ? undefined : reading.file.size,
                      detail: reading.failed ?? 'Reading the rows…',
                    }
                  : preview && { state: 'done', detail: count(preview.rows, 'row') }
              }
              onRetry={() => reading && void load(reading.file)}
              onFileChange={(next) => (next ? void load(next) : drop())}
            />
          </Field>
          {!reading && Boolean(preview?.sheets?.length) && (
            <Field
              label="Worksheet"
              error={fieldProblem.header === 'worksheet' ? fieldProblem.text : ''}
            >
              <Select
                disabled={busy}
                value={source?.sheet ?? preview!.sheet}
                onValueChange={(sheet) => void selectSheet(sheet)}
              >
                {preview!.sheets!.map((sheet) => (
                  <SelectItem key={sheet} value={sheet}>
                    {sheet}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          )}
          {!reading && !preview && <EarlierImports />}
        </>
      ),
    },
    {
      label: 'Columns',
      title: 'Match your columns',
      description:
        'Say what each column holds. Skip the ones you do not need, or keep them as custom fields.',
      errors: only(`${ids}-columns`, columnsProblem),
      content: () => (
        <ul id={`${ids}-columns`} tabIndex={-1} className={styles.columns}>
          {preview?.headers.map((header, index) => {
            const name = fieldName(header);
            const samples = preview.sample
              .map((row) => row[index])
              .filter(Boolean)
              .slice(0, 2);
            return (
              <li key={`${header}-${index}`}>
                <span className={styles.column}>
                  <strong title={header}>{header}</strong>
                  <span title={samples.join(', ')}>
                    {samples.length ? samples.join(', ') : 'Empty in the first rows'}
                  </span>
                </span>
                <ArrowRight size={14} aria-hidden="true" className={styles.arrow} />
                <span className={styles.target}>
                  <Select
                    aria-label={`Map ${header}`}
                    disabled={busy}
                    value={value.mapping[header] || skip}
                    onValueChange={(next) => {
                      if (next === create) void addField(header, name);
                      else map(header, next === skip ? '' : next);
                    }}
                  >
                    <SelectItem value={skip}>Skip column</SelectItem>
                    <SelectSeparator />
                    {fields.map((field) => (
                      <SelectItem key={field} value={field}>
                        {field in fieldLabels
                          ? fieldLabels[field]
                          : `Custom field: ${labelOf(field)}`}
                      </SelectItem>
                    ))}
                    {name && !fields.includes(`properties.${name}`) && (
                      <SelectItem value={create}>{`Create custom field “${name}”`}</SelectItem>
                    )}
                  </Select>
                  {fieldProblem.header === header && (
                    <span role="alert" className={styles.problem}>
                      {fieldProblem.text}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      ),
    },
    {
      label: 'List',
      title: 'Choose where they go',
      description: 'A list lets you send a campaign to exactly these people.',
      errors: only(`${ids}-list`, listProblem),
      continueLabel: 'Review import',
      onContinue: review,
      content: ({ showErrors }) => (
        <>
          <ChoiceCards
            label="Save contacts to"
            value={value.listMode}
            onValueChange={(next) =>
              draft.setValue({ ...value, listMode: next as ImportDraft['listMode'] })
            }
          >
            <ChoiceCard
              value="new"
              icon={<ListPlus aria-hidden="true" />}
              title="A new list"
              description="Named after your file, or as you like."
            />
            <ChoiceCard
              value="existing"
              icon={<ListTree aria-hidden="true" />}
              title="An existing list"
              description="People already on it stay on it."
              disabled={!lists.data?.length}
            />
          </ChoiceCards>
          {value.listMode === 'new' ? (
            <Field
              id={`${ids}-list`}
              label="List name"
              error={showErrors ? listProblem : ''}
              help="If you already have a list with this name, the contacts are added to it."
            >
              <Input
                maxLength={120}
                autoComplete="off"
                value={value.listName}
                onChange={(event) => draft.setValue({ ...value, listName: event.target.value })}
              />
            </Field>
          ) : (
            <Field id={`${ids}-list`} label="Contact list" error={showErrors ? listProblem : ''}>
              <Select
                value={value.listId}
                placeholder="Choose a list"
                onValueChange={(listId) => draft.setValue({ ...value, listId })}
              >
                {lists.data?.map((list) => (
                  <SelectItem
                    key={list.id}
                    value={list.id}
                    hint={list.contact_count.toLocaleString('en')}
                  >
                    {list.name}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          )}
          <p className={styles.quiet}>
            Importing does not send any email. Only import people who agreed to hear from you.
          </p>
        </>
      ),
    },
    {
      label: 'Review',
      title: 'Review before importing',
      errors: only(
        `${ids}-skip`,
        value.large ? '' : validation ? reviewProblem : 'Go back and review the import again.',
      ),
      continueLabel: value.large ? 'Start the import' : 'Import contacts',
      onContinue: () => (value.large ? startLarge(value.large) : save()),
      content: ({ goTo }) => (
        <section aria-label="Import review" className={styles.review}>
          <ReviewList>
            <ReviewItem
              label="File"
              detail={
                source?.sheet
                  ? `Worksheet: ${source.sheet}`
                  : value.large && `About ${count(preview?.rows ?? 0, 'row')}`
              }
              onEdit={() => goTo(0)}
            >
              {value.filename}
            </ReviewItem>
            <ReviewItem label="Columns" onEdit={() => goTo(1)}>
              {used} of {preview?.headers.length ?? 0} used
            </ReviewItem>
            <ReviewItem label="List" onEdit={() => goTo(2)}>
              {listLabel}
            </ReviewItem>
          </ReviewList>
          {value.large && (
            <p className={styles.quiet}>
              This file is large, so the rows are checked while they come in. A row with a problem
              is skipped, and you can download those rows at the end. People who unsubscribed stay
              unsubscribed.
            </p>
          )}
          {validation && (
            <>
              <dl className={styles.figures}>
                {[
                  [
                    'To import',
                    validation.valid - validation.duplicates - validation.skipped_deleted,
                  ],
                  ['Already here', validation.existing],
                  ['Duplicate rows', validation.duplicates],
                  ['Problems', errors],
                ].map(([label, amount]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{Number(amount).toLocaleString('en')}</dd>
                  </div>
                ))}
              </dl>
              {errors > 0 ? (
                <Banner
                  tone="red"
                  title={`${errors.toLocaleString('en')} ${errors === 1 ? 'row has' : 'rows have'} a problem`}
                >
                  Correct the file and choose it again, or skip{' '}
                  {errors === 1 ? 'this row' : 'these rows'}. Nothing has been imported yet.
                  <ul className={styles.errors} tabIndex={0} aria-label="Rows with a problem">
                    {validation.errors.map((error, index) => (
                      <li key={`${error.row}-${index}`}>
                        <b>Row {error.row}</b>
                        <span>{error.message}</span>
                      </li>
                    ))}
                    {errors > validation.errors.length && (
                      <li>…and {(errors - validation.errors.length).toLocaleString('en')} more</li>
                    )}
                  </ul>
                  {Boolean(validation.opt_outs) && (
                    <p>
                      {validation.opt_outs}{' '}
                      {validation.opt_outs === 1 ? 'opt-out is' : 'opt-outs are'} kept even if you
                      skip: campaigns will not reach{' '}
                      {validation.opt_outs === 1 ? 'that address' : 'those addresses'}.
                    </p>
                  )}
                </Banner>
              ) : (
                <p className={styles.quiet}>
                  Ready to import. Duplicate addresses are merged, and people who unsubscribed stay
                  unsubscribed.
                </p>
              )}
              {errors > 0 && usable && (
                <Checkbox
                  id={`${ids}-skip`}
                  checked={Boolean(value.skipInvalid)}
                  disabled={busy}
                  onCheckedChange={(checked) =>
                    draft.setValue({ ...value, skipInvalid: checked === true })
                  }
                  label={`Skip ${errors === 1 ? 'this row' : 'these rows'} and import the rest`}
                />
              )}
              {validation.skipped_deleted > 0 && (
                <p className={styles.quiet}>
                  {count(validation.skipped_deleted, 'previously deleted contact')} will be skipped.
                </p>
              )}
            </>
          )}
        </section>
      ),
    },
  ];
  const failed = properties.error ?? lists.error;
  const ended = Boolean(result || started);

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent size="wide" className={styles.dialog}>
        <DialogHeader
          title="Import contacts"
          description="Bring in a file and keep it as a list you can send to."
          closeDisabled={busy}
        />
        <DialogBody className={styles.body}>
          {(failed || (resumed && !ended)) && (
            <div className={styles.notices}>
              {failed && (
                <RetryBanner
                  error={failed}
                  retry={() => {
                    void properties.refetch();
                    void lists.refetch();
                  }}
                >
                  Your fields or lists did not load
                </RetryBanner>
              )}
              {resumed && !ended && (
                <Banner
                  title="We kept your unfinished import"
                  action={
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        drop();
                        setTurn(turn + 1);
                      }}
                    >
                      Start over
                    </Button>
                  }
                >
                  {value.filename} stays in this tab until you import it or start over.
                </Banner>
              )}
            </div>
          )}
          <Wizard
            key={turn}
            label="Import contacts"
            className={styles.wizard}
            headingLevel={3}
            defaultStep={turn || !preview ? 0 : value.reviewed ? 3 : 1}
            steps={steps}
            onCancel={close}
            done={
              started ? (
                <WizardDone
                  headingLevel={3}
                  title="Your file is in"
                  actions={
                    <Button variant="outline" onClick={close}>
                      Back to contacts
                    </Button>
                  }
                >
                  <ImportProgress id={started.id} />
                </WizardDone>
              ) : (
                result && (
                  <WizardDone
                    headingLevel={3}
                    title="Contacts are ready"
                    actions={
                      <>
                        <Button
                          variant="primary"
                          trailing={<ArrowRight aria-hidden="true" />}
                          href={`/broadcasts?create=1${result.list_id ? `&list_id=${encodeURIComponent(result.list_id)}` : ''}`}
                        >
                          Create campaign
                        </Button>
                        <Button variant="outline" onClick={close}>
                          View contacts
                        </Button>
                      </>
                    }
                  >
                    <Result result={result} />
                  </WizardDone>
                )
              )
            }
          />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function Result({ result }: { result: ImportResult }) {
  const parts = [
    `${result.created.toLocaleString('en')} new`,
    `${result.updated.toLocaleString('en')} updated`,
    ...(result.duplicates ? [`${count(result.duplicates, 'duplicate row')} merged`] : []),
    ...(result.skipped_deleted
      ? [`${count(result.skipped_deleted, 'deleted contact')} skipped`]
      : []),
    ...(result.skipped_invalid
      ? [`${count(result.skipped_invalid, 'row with a problem', 'rows with problems')} skipped`]
      : []),
  ];
  return (
    <div className={styles.result}>
      <p>
        {count(result.imported, 'contact')} saved to{' '}
        <strong>{result.list_name ?? 'your contacts'}</strong>.
      </p>
      <p>{parts.join(' · ')}</p>
      {Boolean(result.opt_outs_kept) && (
        <p>
          {count(result.opt_outs_kept!, 'opt-out')} kept from skipped rows: campaigns do not reach
          these addresses.
        </p>
      )}
      <p>People who unsubscribed stay unsubscribed. Campaigns skip them and blocked addresses.</p>
    </div>
  );
}
