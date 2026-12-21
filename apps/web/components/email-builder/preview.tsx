'use client';
import { useMemo, useState } from 'react';
import { AlignLeft, Monitor, Moon, Smartphone, Sun } from 'lucide-react';
import type { Design } from './design';
import { fillFields, renderDesign, usedFields } from './render';
import { fieldLabel } from './field-label';
import { SafeEmailPreview } from './safe-email-preview';
import styles from './email-builder.module.css';

const unsubscribe = 'https://example.test/preferences/preview';

export function DesignPreview({ design, subject }: { design: Design; subject: string }) {
  const [view, setView] = useState<'desktop' | 'phone' | 'text'>('desktop');
  const [scheme, setScheme] = useState<'light' | 'dark'>('light');
  const [person, setPerson] = useState<'sample' | 'empty'>('sample');
  const content = useMemo(() => renderDesign(design, subject), [design, subject]);
  const values: Record<string, string> = { FLARE_UNSUBSCRIBE_URL: unsubscribe };
  const known: Record<string, string> = {
    first_name: 'Alex',
    last_name: 'Morgan',
    email: 'alex@example.test',
  };
  for (const name of usedFields(design, subject))
    values[name] =
      person === 'sample'
        ? (known[name] ?? `[${fieldLabel(name)}]`)
        : name === 'email'
          ? known.email!
          : (content.variables[name] ?? '');
  const preheader = fillFields(design.preheader, values, false);
  return (
    <section className={styles.previewPane} aria-label="Design preview">
      <div className={styles.previewBar}>
        <div className={styles.segments} role="group" aria-label="Preview size">
          <button
            type="button"
            aria-pressed={view === 'desktop'}
            onClick={() => setView('desktop')}
          >
            <Monitor size={15} aria-hidden="true" /> Desktop
          </button>
          <button type="button" aria-pressed={view === 'phone'} onClick={() => setView('phone')}>
            <Smartphone size={15} aria-hidden="true" /> Phone
          </button>
          <button type="button" aria-pressed={view === 'text'} onClick={() => setView('text')}>
            <AlignLeft size={15} aria-hidden="true" /> Plain text
          </button>
        </div>
        <div className={styles.segments} role="group" aria-label="Preview theme">
          <button
            type="button"
            aria-pressed={scheme === 'light'}
            disabled={view === 'text'}
            onClick={() => setScheme('light')}
          >
            <Sun size={15} aria-hidden="true" /> Light
          </button>
          <button
            type="button"
            aria-pressed={scheme === 'dark'}
            disabled={view === 'text'}
            onClick={() => setScheme('dark')}
          >
            <Moon size={15} aria-hidden="true" /> Dark
          </button>
        </div>
        <select
          aria-label="Preview contact"
          className={styles.previewPerson}
          value={person}
          onChange={(event) => setPerson(event.target.value as 'sample' | 'empty')}
        >
          <option value="sample">Sample contact: Alex Morgan</option>
          <option value="empty">Contact with missing details</option>
        </select>
      </div>
      <div className={styles.inboxLine}>
        <strong>{fillFields(subject, values, false) || 'No subject yet'}</strong>
        {preheader && <span>{preheader}</span>}
      </div>
      {view === 'text' ? (
        <pre className={styles.previewText}>{fillFields(content.text, values, false)}</pre>
      ) : (
        <SafeEmailPreview
          html={fillFields(content.html, values, true)}
          images
          scheme={scheme}
          width={view === 'phone' ? 390 : undefined}
          height={680}
        />
      )}
      <p className="small muted">
        Email apps differ a little. Dark colours show in apps that support them.
      </p>
    </section>
  );
}
