'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import { AlignLeft, Monitor, Moon, Search, Smartphone } from 'lucide-react';
import { api } from '../lib/api';
import { emailPreview } from '../lib/email-preview';
import type { SavedDesign } from './email-builder/design';
import { insertAtCursor, noRoom, useContactFields } from './email-builder/field-menu';
import { isDesigned, SafeEmailPreview } from './email-builder/safe-email-preview';
import { Button, Field, ErrorBox, Loading, Modal } from './ui';
import styles from './campaign-import.module.css';

const CampaignDesign = dynamic(() => import('./email-builder/campaign-design'), {
  ssr: false,
  loading: () => <Loading />,
});
const StarterPicker = dynamic(() => import('./email-builder/starter-picker'), {
  ssr: false,
  loading: () => <Loading />,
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
  if (!writing && !value.html.trim() && !value.subject)
    return (
      <>
        <StarterPicker value={choice} onChange={setChoice} />
        <ErrorBox error={error} />
        <div className="actions">
          <Button type="button" className="primary" onClick={() => void begin()}>
            Start designing
          </Button>
          <Button
            type="button"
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
        <Button type="button" onClick={() => setChoosing(true)}>
          Use the visual editor
        </Button>
      </div>
      <Modal
        wide
        open={choosing}
        onOpenChange={setChoosing}
        title="Start a visual design?"
        description="The new design replaces the HTML and plain text of this campaign. Your subject, sender and audience stay the same."
      >
        <StarterPicker value={choice} onChange={setChoice} />
        <ErrorBox error={error} />
        <div className="dialog-actions">
          <Button type="button" onClick={() => setChoosing(false)}>
            Keep the HTML
          </Button>
          <Button type="button" className="primary" onClick={() => void begin()}>
            Start designing
          </Button>
        </div>
      </Modal>
    </>
  );
}

type TextFieldName = 'subject' | 'html' | 'text';
function HtmlFields({
  value,
  onChange,
}: {
  value: CampaignEmail;
  onChange: (change: Partial<CampaignEmail>) => void;
}) {
  const { names } = useContactFields();
  const [target, setTarget] = useState<TextFieldName>('html');
  const [mergeField, setMergeField] = useState('first_name');
  const [full, setFull] = useState(false);
  const elements = useRef<Record<TextFieldName, HTMLInputElement | HTMLTextAreaElement | null>>({
    subject: null,
    html: null,
    text: null,
  });
  return (
    <>
      <div className={styles.studioTools}>
        <Field
          label="Personalization field"
          hint={`Insert at your last cursor position in ${target === 'subject' ? 'the subject' : target === 'html' ? 'the HTML' : 'plain text'}. Custom fields use their configured defaults when available.`}
        >
          <select value={mergeField} onChange={(event) => setMergeField(event.target.value)}>
            {names.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </Field>
        <Button
          type="button"
          onClick={() => {
            const next = insertAtCursor(elements.current[target]!, mergeField);
            setFull(next === null);
            if (next !== null) onChange({ [target]: next });
          }}
        >
          Insert field
        </Button>
      </div>
      <Field label="Email subject" error={full ? noRoom(998) : undefined}>
        <input
          required
          maxLength={998}
          ref={(element) => {
            elements.current.subject = element;
          }}
          onSelect={() => setTarget('subject')}
          value={value.subject}
          onChange={(event) => {
            setFull(false);
            onChange({ subject: event.target.value });
          }}
        />
      </Field>
      <Field
        label="Email HTML"
        hint="Personalize with {{first_name}}. Keep the FLARE_UNSUBSCRIBE_URL link so recipients can opt out."
      >
        <textarea
          required
          ref={(element) => {
            elements.current.html = element;
          }}
          onSelect={() => setTarget('html')}
          value={value.html}
          onChange={(event) => onChange({ html: event.target.value })}
          spellCheck={false}
        />
      </Field>
      <Field
        label="Plain-text alternative"
        hint="Optional text version for mail clients that do not display HTML."
      >
        <textarea
          className={styles.plainText}
          ref={(element) => {
            elements.current.text = element;
          }}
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
    <div className={styles.previewRecipient}>
      <p className="small muted">
        Preview recipient: <strong>{selected?.email ?? 'Sample — Alex Morgan'}</strong>. This does
        not select who receives the campaign.
      </p>
      <div className={styles.studioTools}>
        <Field
          label="Search preview contacts"
          hint="Search your current audience by name or email. A preview does not send mail or change preferences."
        >
          <input
            type="search"
            maxLength={120}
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
        </Field>
        <Button type="button" disabled={busy} onClick={() => void search()}>
          <Search size={15} />
          {busy ? 'Searching…' : 'Find contacts'}
        </Button>
        {selected && (
          <Button type="button" onClick={() => onSelect()}>
            Use sample recipient
          </Button>
        )}
      </div>
      <ErrorBox error={error} />
      {results && (
        <div className={styles.contactChoices} aria-label="Preview contact results">
          {!results.length ? (
            <p role="status">No matching contacts. Try a different name or email.</p>
          ) : (
            <>
              <p className="small muted" role="status">
                Showing up to 10 matches. Refine your search to find another contact.
              </p>
              {results.map((contact) => (
                <Button
                  type="button"
                  key={contact.id}
                  aria-pressed={selected?.id === contact.id}
                  onClick={() => onSelect(contact)}
                >
                  {contact.first_name} {contact.last_name} · {contact.email}
                </Button>
              ))}
            </>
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
  return (
    <section className={styles.review} aria-label="Email preview">
      <div className={styles.previewHeader}>
        <div>
          <span className="small muted">Subject</span>
          <p>
            <strong>{preview.subject}</strong>
          </p>
        </div>
        <div className="section-tabs" role="group" aria-label="Email preview format">
          <Button
            type="button"
            aria-pressed={view === 'desktop'}
            onClick={() => setView('desktop')}
          >
            <Monitor size={15} />
            Desktop
          </Button>
          <Button type="button" aria-pressed={view === 'mobile'} onClick={() => setView('mobile')}>
            <Smartphone size={15} />
            Mobile
          </Button>
          <Button type="button" aria-pressed={view === 'text'} onClick={() => setView('text')}>
            <AlignLeft size={15} />
            Plain text
          </Button>
          {isDesigned(preview.html) && (
            <Button
              type="button"
              aria-pressed={scheme === 'dark'}
              disabled={view === 'text'}
              onClick={() => setScheme(scheme === 'dark' ? 'light' : 'dark')}
            >
              <Moon size={15} />
              Dark
            </Button>
          )}
        </div>
      </div>
      <p className="small muted">
        {recipient
          ? `Preview uses ${recipient.email}.`
          : 'Preview uses sample recipient Alex Morgan.'}{' '}
        No email is sent.
      </p>
      {!!preview.missing_variable_count && (
        <div className={styles.note} role="status">
          {preview.missing_variable_count}{' '}
          {preview.missing_variable_count === 1 ? 'field has' : 'fields have'} no value in this
          preview: {preview.missing_variables?.join(', ')}
          {preview.missing_variable_count > 50 ? ' (first 50 shown)' : ''}. These render as blank;
          check your contact data or template defaults.
        </div>
      )}
      {view === 'text' ? (
        <pre className={styles.textPreview}>
          {preview.text || 'No plain-text alternative provided.'}
        </pre>
      ) : (
        <div className={styles.previewCanvas}>
          {isDesigned(preview.html) ? (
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
              className={styles.preview}
              style={{ maxWidth: view === 'mobile' ? 360 : 640 }}
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={emailPreview(preview.html)}
            />
          )}
        </div>
      )}
      <p className="small muted">
        Browser preview only; email apps may render differently.{' '}
        {isDesigned(preview.html) ? 'Links are' : 'Remote images and links are'} disabled. One
        contact preview does not validate the whole audience.
      </p>
    </section>
  );
}
