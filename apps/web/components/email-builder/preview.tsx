'use client';
import { useMemo, useState } from 'react';
import { AlignLeft, Monitor, Moon, Smartphone, Sun } from 'lucide-react';
import { SlidingHighlight } from '../ds/motion';
import { Segment, Segmented } from '../ds/segmented';
import { Select, SelectItem } from '../ds/select';
import type { Design } from './design';
import { fillFields, renderDesign, usedFields } from './render';
import { fieldLabel } from './field-label';
import { SafeEmailPreview } from './safe-email-preview';
import styles from './preview.module.css';

type Scheme = 'light' | 'dark';
type Layer = { key: number; html: string; scheme: Scheme; ready: boolean };

const unsubscribe = 'https://example.test/preferences/preview';

function SmoothEmail({ html, scheme }: { html: string; scheme: Scheme }) {
  const [layers, setLayers] = useState<Layer[]>([{ key: 0, html, scheme, ready: false }]);
  const last = layers.at(-1)!;
  if (last.html !== html || last.scheme !== scheme)
    setLayers([
      ...layers.filter((layer) => layer.ready).slice(-1),
      { key: last.key + 1, html, scheme, ready: false },
    ]);
  return (
    <div className={styles.layers}>
      {layers.map((layer) => {
        const current = layer === last;
        return (
          <div
            key={layer.key}
            data-ready={layer.ready || undefined}
            className={styles.layer}
            aria-hidden={!current || undefined}
            inert={!current}
            onTransitionEnd={() => current && layers.length > 1 && setLayers([last])}
          >
            <SafeEmailPreview
              title={current ? 'Email preview' : ''}
              html={layer.html}
              images
              scheme={layer.scheme}
              height={680}
              onLoad={() =>
                setLayers((now) =>
                  now.map((item) => (item.key === layer.key ? { ...item, ready: true } : item)),
                )
              }
            />
          </div>
        );
      })}
    </div>
  );
}

export function DesignPreview({ design, subject }: { design: Design; subject: string }) {
  const [view, setView] = useState('desktop');
  const [scheme, setScheme] = useState<Scheme>('light');
  const [person, setPerson] = useState('sample');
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
  const icon = { size: 16, 'aria-hidden': true } as const;
  return (
    <section className={styles.pane} aria-label="Design preview">
      <div className={styles.bar}>
        <Segmented label="Preview size" value={view} onValueChange={setView}>
          <Segment value="desktop" icon={<Monitor {...icon} />}>
            Desktop
          </Segment>
          <Segment value="phone" icon={<Smartphone {...icon} />}>
            Phone
          </Segment>
          <Segment value="text" icon={<AlignLeft {...icon} />}>
            Plain text
          </Segment>
        </Segmented>
        <Segmented
          label="Preview theme"
          value={scheme}
          disabled={view === 'text'}
          onValueChange={(next) => setScheme(next as Scheme)}
        >
          <Segment value="light" icon={<Sun {...icon} />}>
            Light
          </Segment>
          <Segment value="dark" icon={<Moon {...icon} />}>
            Dark
          </Segment>
        </Segmented>
        <Select
          aria-label="Preview contact"
          tone="surface"
          className={styles.person}
          value={person}
          onValueChange={setPerson}
        >
          <SelectItem value="sample">Sample contact: Alex Morgan</SelectItem>
          <SelectItem value="empty">Contact with missing details</SelectItem>
        </Select>
      </div>
      <div className={styles.stage}>
        <div key={view} data-view={view} className={styles.device}>
          <SlidingHighlight group="email-preview-device" spring="snap" className={styles.plate} />
          <div className={styles.inbox}>
            <strong>{fillFields(subject, values, false) || 'No subject yet'}</strong>
            {preheader && <span>{preheader}</span>}
          </div>
          {view === 'text' ? (
            <pre className={styles.plain}>{fillFields(content.text, values, false)}</pre>
          ) : (
            <SmoothEmail html={fillFields(content.html, values, true)} scheme={scheme} />
          )}
        </div>
      </div>
      <p className={styles.note}>
        Email apps differ a little. Dark colours show in apps that support them.
      </p>
    </section>
  );
}
