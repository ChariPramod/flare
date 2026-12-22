'use client';

import dynamic from 'next/dynamic';
import { useEffect, useId, useRef, useState } from 'react';
import { AlignLeft, Braces, ChevronDown, Monitor, Moon, Search, Smartphone } from 'lucide-react';
import { api } from '../lib/api';
import { emailPreview } from '../lib/email-preview';
import styles from './campaign-studio.module.css';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { useDelayed } from './ds/delayed';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from './ds/dialog';
import { FilterChip } from './ds/filter-chip';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { Segment, Segmented } from './ds/segmented';
import { Skeleton } from './ds/skeleton';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import type { SavedDesign } from './email-builder/design';
import { insertAtCursor, noRoom, useContactFields } from './email-builder/field-menu';
import { fieldLabel } from './email-builder/field-label';
import { isDesigned, SafeEmailPreview } from './email-builder/safe-email-preview';

function EditorSkeleton() {
  const shown = useDelayed(true);
  return <div className={styles.waiting}>{shown && <Skeleton height={280} />}</div>;
}
const CampaignDesign = dynamic(() => import('./email-builder/campaign-design'), {
  ssr: false,
  loading: EditorSkeleton,
});
const StarterPicker = dynamic(() => import('./email-builder/starter-picker'), {
  ssr: false,
  loading: EditorSkeleton,
});
const htmlStarter =
  '<p>Hi {{first_name}},</p>\n<p>Write your message here.</p>\n<p><a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Manage your preferences or unsubscribe</a></p>';

export type CampaignEmail = {
  subject: string;
  html: string;
  text: string;
  variables: Record<string, unknown>;
  design: SavedDesign | null;
};
export function CampaignEmailEditor({
  value,
  onChange,
}: {
  value: CampaignEmail;
  onChange: (change: Partial<CampaignEmail>) => void;
}) {
  const [choice, setChoice] = useState('announcement');
  const [choosing, setChoosing] = useState(false);
  const [justStarted, setJustStarted] = useState(false);
  const [writing, setWriting] = useState(
    !value.design && Boolean(value.html.trim() || value.subject),
  );
  const [error, setError] = useState<unknown>();
  const begin = async () => {
    setError(undefined);
    try {
      const { startFrom } = await import('./email-builder/prepare');
      const started = startFrom(choice, value.subject);
      setJustStarted(true);
      setChoosing(false);
      setWriting(false);
      onChange(started);
    } catch (error) {
      setError(error);
    }
  };
  if (value.design)
    return (
      <CampaignDesign
        value={{ ...value, design: value.design }}
        startOpen={justStarted}
        onChange={onChange}
        onUseHtml={(rendered) => {
          setWriting(true);
          onChange({ design: null, ...rendered });
        }}
      />
    );
  const problem = Boolean(error) && (
    <Banner tone="red">{error instanceof Error ? error.message : String(error)}</Banner>
  );
  if (!writing && !value.html.trim() && !value.subject)
    return (
      <>
        <StarterPicker value={choice} onChange={setChoice} />
        {problem}
        <div className={styles.actions}>
          <Button variant="primary" onClick={() => void begin()}>
            Start designing
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setWriting(true);
              onChange({ html: htmlStarter });
            }}
          >
            Write HTML instead
          </Button>
        </div>
      </>
    );
  return (
    <>
      <HtmlFields value={value} onChange={onChange} />
      <div>
        <Button variant="outline" onClick={() => setChoosing(true)}>
          Use the visual editor
        </Button>
      </div>
      <Dialog open={choosing} onOpenChange={setChoosing}>
        <DialogContent size="wide">
          <DialogHeader
            title="Start a visual design?"
            description="The new design replaces the HTML and plain text of this campaign. Your subject, sender and audience stay the same."
          />
          <DialogBody>
            <div className={styles.stack}>
              <StarterPicker value={choice} onChange={setChoice} />
              {problem}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" onClick={() => setChoosing(false)}>
              Keep the HTML
            </Button>
            <Button variant="primary" onClick={() => void begin()}>
              Start designing
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

type TextFieldName = 'subject' | 'html' | 'text';
const fieldNames: Record<TextFieldName, string> = {
  subject: 'the subject',
  html: 'the HTML',
  text: 'the plain text',
};
function HtmlFields({
  value,
  onChange,
}: {
  value: CampaignEmail;
  onChange: (change: Partial<CampaignEmail>) => void;
}) {
  const { names } = useContactFields();
  const id = useId();
  const [target, setTarget] = useState<TextFieldName>('html');
  const [full, setFull] = useState(false);
  const insert = (name: string) => {
    const element = document.getElementById(`${id}-${target}`);
    const next = insertAtCursor(element as HTMLInputElement | HTMLTextAreaElement, name);
    setFull(next === null);
    if (next !== null) onChange({ [target]: next });
  };
  return (
    <>
      <Field
        id={`${id}-subject`}
        label="Email subject"
        help="The first thing people read in their inbox."
        error={full ? noRoom(998) : undefined}
      >
        <Input
          maxLength={998}
          autoComplete="off"
          onSelect={() => setTarget('subject')}
          value={value.subject}
          onChange={(event) => {
            setFull(false);
            onChange({ subject: event.target.value });
          }}
        />
      </Field>
      <div className={styles.insert}>
        <Menu modal={false}>
          <MenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              leading={<Braces size={16} aria-hidden="true" />}
              trailing={<ChevronDown size={14} aria-hidden="true" />}
            >
              Insert contact detail
            </Button>
          </MenuTrigger>
          <MenuContent align="start" onCloseAutoFocus={(event) => event.preventDefault()}>
            {names.map((name) => (
              <MenuItem key={name} onSelect={() => requestAnimationFrame(() => insert(name))}>
                {fieldLabel(name)}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
        <p className={styles.quiet}>Goes where your cursor was in {fieldNames[target]}.</p>
      </div>
      <Field
        id={`${id}-html`}
        label="Email HTML"
        help="Personalize with {{first_name}}. Keep the FLARE_UNSUBSCRIBE_URL link so people can opt out."
      >
        <Textarea
          rows={10}
          maxHeight={480}
          className={styles.code}
          onSelect={() => setTarget('html')}
          value={value.html}
          onChange={(event) => onChange({ html: event.target.value })}
          spellCheck={false}
        />
      </Field>
      <Field
        id={`${id}-text`}
        label="Plain-text alternative"
        optional
        help="For mail apps that do not show HTML."
      >
        <Textarea
          rows={4}
          onSelect={() => setTarget('text')}
          value={value.text}
          onChange={(event) => onChange({ text: event.target.value })}
        />
      </Field>
    </>
  );
}

export type PreviewContact = { id: string; email: string; first_name: string; last_name: string };
export function PreviewRecipient({
  selected,
  onSelect,
  audienceQuery,
}: {
  selected?: PreviewContact;
  onSelect: (contact?: PreviewContact) => void;
  audienceQuery: string;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PreviewContact[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const generation = useRef(0);
  const searchId = useId();
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  async function search() {
    if (busy) return;
    const current = ++generation.current;
    setBusy(true);
    setError(undefined);
    setResults(undefined);
    try {
      const result = await api<{ data: PreviewContact[] }>(
        `contacts?limit=10&q=${encodeURIComponent(query)}${audienceQuery}`,
      );
      if (generation.current === current) setResults(result.data);
    } catch (error) {
      if (generation.current === current) setError(error);
    } finally {
      if (generation.current === current) setBusy(false);
    }
  }
  return (
    <div className={styles.recipient}>
      <label htmlFor={searchId} className={styles.finderLabel}>
        Search preview contacts
      </label>
      <div className={styles.finder}>
        <Input
          id={searchId}
          aria-describedby={`${searchId}-help`}
          className={styles.finderInput}
          type="search"
          maxLength={120}
          placeholder="Name or email in this audience"
          leading={<Search size={16} aria-hidden="true" />}
          loading={busy}
          value={query}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void search();
            }
          }}
          onChange={(event) => {
            generation.current++;
            setBusy(false);
            setQuery(event.target.value);
            setResults(undefined);
            setError(undefined);
          }}
        />
        <Button variant="outline" disabled={busy} onClick={() => void search()}>
          Find contacts
        </Button>
      </div>
      <p id={`${searchId}-help`} className={styles.quiet}>
        Showing it as <strong>{selected?.email ?? 'Alex Morgan, a sample person'}</strong>. This
        does not change who gets the campaign.
      </p>
      {selected && (
        <div>
          <Button variant="ghost" size="sm" className={styles.sample} onClick={() => onSelect()}>
            Use the sample person
          </Button>
        </div>
      )}
      {Boolean(error) && (
        <Banner tone="red">{error instanceof Error ? error.message : String(error)}</Banner>
      )}
      {results && (
        <div role="group" aria-label="Preview contact results">
          <p className={styles.quiet} role="status">
            {results.length
              ? results.length < 10
                ? `${results.length} found.`
                : 'The first 10 matches. Type more to find someone else.'
              : 'No matching contacts. Try a different name or email.'}
          </p>
          {results.length > 0 && (
            <ul className={styles.contacts}>
              {results.map((contact) => (
                <li key={contact.id}>
                  <button
                    type="button"
                    className={`pressable ${styles.contact}`}
                    aria-pressed={selected?.id === contact.id}
                    onClick={() => onSelect(contact)}
                  >
                    <span>
                      {`${contact.first_name} ${contact.last_name}`.trim() || contact.email}
                    </span>
                    <span className={styles.address}>{contact.email}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export type CampaignPreview = {
  subject: string;
  html: string;
  text: string | null;
  missing_variables?: string[];
  missing_variable_count?: number;
};
export function CampaignPreviewPanel({
  preview,
  recipient,
}: {
  preview: CampaignPreview;
  recipient?: PreviewContact;
}) {
  const [view, setView] = useState<'desktop' | 'mobile' | 'text'>('desktop');
  const [scheme, setScheme] = useState<'light' | 'dark'>('light');
  const designed = isDesigned(preview.html);
  return (
    <section className={styles.preview} aria-label="Email preview">
      <div className={styles.previewHead}>
        <div className={styles.subject}>
          <span className={styles.quiet}>Subject</span>
          <p>{preview.subject}</p>
        </div>
        <div className={styles.views}>
          {designed && view !== 'text' && (
            <FilterChip
              icon={<Moon aria-hidden="true" />}
              selected={scheme === 'dark'}
              onSelectedChange={(dark) => setScheme(dark ? 'dark' : 'light')}
            >
              Dark
            </FilterChip>
          )}
          <Segmented
            label="Email preview format"
            value={view}
            onValueChange={(next) => setView(next as typeof view)}
          >
            <Segment value="desktop" icon={<Monitor size={16} aria-hidden="true" />}>
              Desktop
            </Segment>
            <Segment value="mobile" icon={<Smartphone size={16} aria-hidden="true" />}>
              Mobile
            </Segment>
            <Segment value="text" icon={<AlignLeft size={16} aria-hidden="true" />}>
              Plain text
            </Segment>
          </Segmented>
        </div>
      </div>
      {!!preview.missing_variable_count && (
        <Banner tone="amber">
          {preview.missing_variable_count}{' '}
          {preview.missing_variable_count === 1 ? 'field has' : 'fields have'} no value here:{' '}
          {preview.missing_variables?.join(', ')}
          {preview.missing_variable_count > 50 ? ' (first 50 shown)' : ''}. They stay blank. Check
          the contact or set a fallback.
        </Banner>
      )}
      {view === 'text' ? (
        <pre className={styles.plain}>
          {preview.text || 'This email has no plain-text alternative.'}
        </pre>
      ) : (
        <div className={styles.canvas}>
          {designed ? (
            <SafeEmailPreview
              title="Campaign email preview"
              html={preview.html}
              images
              scheme={scheme}
              width={view === 'mobile' ? 360 : 640}
              height={560}
            />
          ) : (
            <iframe
              title="Campaign email preview"
              className={styles.frame}
              data-view={view}
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={emailPreview(preview.html)}
            />
          )}
        </div>
      )}
      <p className={styles.quiet}>
        Shown for {recipient ? recipient.email : 'Alex Morgan, a sample person'}. No email is sent.{' '}
        {designed ? 'Links are' : 'Images and links are'} switched off here, and mail apps may show
        it a little differently.
      </p>
    </section>
  );
}
