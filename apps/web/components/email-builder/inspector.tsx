'use client';
import { useRef, useState } from 'react';
import { AlignCenter, AlignLeft, AlignRight, ArrowLeftRight } from 'lucide-react';
import { fonts, limits, type Align, type Block, type Design } from './design';
import { FieldMenu, insertAtCursor, noRoom } from './field-menu';
import { usedFields } from './render';
import { fieldLabel } from './field-label';
import { Button, Field } from '../ui';
import styles from './email-builder.module.css';

export type Change = (change: (design: Design) => Design, tag?: string) => void;

function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; name: string; icon?: React.ReactNode }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className={styles.segments} role="group" aria-label={label}>
        {options.map((option) => (
          <button
            type="button"
            key={option.value}
            aria-pressed={option.value === value}
            aria-label={option.icon ? option.name : undefined}
            title={option.icon ? option.name : undefined}
            onClick={() => onChange(option.value)}
          >
            {option.icon ?? option.name}
          </button>
        ))}
      </div>
    </div>
  );
}

const alignments = [
  { value: 'left' as const, name: 'Left', icon: <AlignLeft size={16} aria-hidden="true" /> },
  { value: 'center' as const, name: 'Centre', icon: <AlignCenter size={16} aria-hidden="true" /> },
  { value: 'right' as const, name: 'Right', icon: <AlignRight size={16} aria-hidden="true" /> },
];
const AlignChoice = ({ value, onChange }: { value: Align; onChange: (value: Align) => void }) => (
  <Choice label="Alignment" value={value} options={alignments} onChange={onChange} />
);

function PersonalField({
  label,
  value,
  onChange,
  fields,
  hint,
  placeholder,
  maxLength = limits.line,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  fields: string[];
  hint?: string;
  placeholder?: string;
  maxLength?: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [full, setFull] = useState(false);
  return (
    <div>
      <Field label={label} hint={hint} error={full ? noRoom(maxLength) : undefined}>
        <input
          ref={input}
          value={value}
          maxLength={maxLength}
          placeholder={placeholder}
          onChange={(event) => {
            setFull(false);
            onChange(event.target.value);
          }}
        />
      </Field>
      <FieldMenu
        fields={fields}
        onPick={(name) => {
          const next = insertAtCursor(input.current!, name);
          setFull(next === null);
          if (next !== null) onChange(next);
        }}
      />
    </div>
  );
}

function ColourField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <div className={styles.colour}>
      <input
        type="color"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <span aria-hidden="true">{label}</span>
      <input
        aria-label={`${label} code`}
        value={draft ?? value}
        maxLength={7}
        spellCheck={false}
        onChange={(event) => {
          setDraft(event.target.value);
          const next = event.target.value.trim().replace(/^#?/, '#');
          if (/^#[0-9a-fA-F]{6}$/.test(next)) onChange(next.toLowerCase());
        }}
        onBlur={() => setDraft(undefined)}
      />
    </div>
  );
}

function Fallbacks({ names, design, change }: { names: string[]; design: Design; change: Change }) {
  const shown = names.filter((name) => name !== 'email' && !name.includes('.'));
  if (!shown.length) return null;
  return (
    <fieldset className={styles.group}>
      <legend>When a contact detail is missing</legend>
      {shown.map((name) => (
        <Field key={name} label={`Instead of ${fieldLabel(name).toLowerCase()}, write`}>
          <input
            value={design.fallbacks[name] ?? ''}
            maxLength={500}
            placeholder="Leave empty to show nothing"
            onChange={(event) =>
              change(
                (current) => ({
                  ...current,
                  fallbacks: { ...current.fallbacks, [name]: event.target.value },
                }),
                `fallback:${name}`,
              )
            }
          />
        </Field>
      ))}
    </fieldset>
  );
}

export function BlockSettings({
  block,
  design,
  change,
  update,
  fields,
}: {
  block: Block;
  design: Design;
  change: Change;
  update: (change: Partial<Block>, tag?: string) => void;
  fields: string[];
}) {
  const own = usedFields({ ...design, preheader: '', blocks: [block] });
  return (
    <>
      {block.type === 'heading' && (
        <>
          <Choice
            label="Size"
            value={block.level}
            options={[
              { value: 1 as const, name: 'Large' },
              { value: 2 as const, name: 'Medium' },
              { value: 3 as const, name: 'Small' },
            ]}
            onChange={(level) => update({ level })}
          />
          <AlignChoice value={block.align} onChange={(align) => update({ align })} />
        </>
      )}
      {block.type === 'text' && (
        <>
          <AlignChoice value={block.align} onChange={(align) => update({ align })} />
          <p className="small muted">
            Type in the email itself. Use the bar above the text for bold, links and lists.
          </p>
        </>
      )}
      {block.type === 'image' && (
        <>
          <Field label="Image address" hint="A web address that starts with https://">
            <input
              value={block.src}
              maxLength={2000}
              inputMode="url"
              placeholder="https://yourdomain.com/photo.jpg"
              onChange={(event) => update({ src: event.target.value }, 'src')}
            />
          </Field>
          <Field label="Description" hint="Read aloud, and shown when images are off.">
            <input
              value={block.alt}
              maxLength={2000}
              onChange={(event) => update({ alt: event.target.value }, 'alt')}
            />
          </Field>
          <Field label="Link when clicked (optional)">
            <input
              value={block.link}
              maxLength={2000}
              inputMode="url"
              placeholder="https://"
              onChange={(event) => update({ link: event.target.value }, 'link')}
            />
          </Field>
          <Field label={`Width: ${block.width}%`}>
            <input
              type="range"
              min={10}
              max={100}
              step={5}
              value={block.width}
              onChange={(event) => update({ width: Number(event.target.value) }, 'width')}
            />
          </Field>
          <AlignChoice value={block.align} onChange={(align) => update({ align })} />
        </>
      )}
      {block.type === 'button' && (
        <>
          <PersonalField
            label="Button text"
            value={block.label}
            fields={fields}
            onChange={(label) => update({ label }, 'label')}
          />
          <Field label="Link" hint="Where the button leads.">
            <input
              value={block.link}
              maxLength={2000}
              inputMode="url"
              placeholder="https://yourdomain.com/page"
              onChange={(event) => update({ link: event.target.value }, 'link')}
            />
          </Field>
          <AlignChoice value={block.align} onChange={(align) => update({ align })} />
          <label className="inline-check">
            <input
              type="checkbox"
              checked={block.full}
              onChange={(event) => update({ full: event.target.checked })}
            />
            Full width
          </label>
        </>
      )}
      {block.type === 'spacer' && (
        <Field label={`Height: ${block.height} pixels`}>
          <input
            type="range"
            min={4}
            max={120}
            step={4}
            value={block.height}
            onChange={(event) => update({ height: Number(event.target.value) }, 'height')}
          />
        </Field>
      )}
      {block.type === 'divider' && (
        <p className="small muted">A thin line. Its colour follows the text colour.</p>
      )}
      {block.type === 'columns' && (
        <>
          <p className="small muted">
            Click inside a column to edit it. On phones the right column moves under the left one.
          </p>
          <Button
            type="button"
            className="compact"
            onClick={() => update({ columns: [block.columns[1], block.columns[0]] })}
          >
            <ArrowLeftRight size={14} aria-hidden="true" /> Swap columns
          </Button>
        </>
      )}
      {block.type === 'footer' && (
        <>
          <Field label="Company name">
            <input
              value={block.company}
              maxLength={300}
              onChange={(event) => update({ company: event.target.value }, 'company')}
            />
          </Field>
          <Field label="Postal address" hint="Many countries require it in marketing email.">
            <textarea
              rows={3}
              value={block.address}
              maxLength={1000}
              onChange={(event) => update({ address: event.target.value }, 'address')}
            />
          </Field>
          <Field
            label="Unsubscribe link text"
            hint="The link is added for you and is different for each contact."
          >
            <input
              value={block.unsubscribe}
              maxLength={300}
              placeholder="Unsubscribe"
              onChange={(event) => update({ unsubscribe: event.target.value }, 'unsubscribe')}
            />
          </Field>
        </>
      )}
      <Fallbacks names={own} design={design} change={change} />
    </>
  );
}

export function EmailSettings({
  design,
  change,
  fields,
  subject,
}: {
  design: Design;
  change: Change;
  fields: string[];
  subject: string;
}) {
  const restyle = (next: Partial<Design['style']>) =>
    change(
      (current) => ({ ...current, style: { ...current.style, ...next } }),
      `style:${Object.keys(next)[0]}`,
    );
  const colours = [
    ['brand', 'Buttons and links'],
    ['background', 'Background'],
    ['surface', 'Content background'],
    ['text', 'Text'],
  ] as const;
  return (
    <>
      <PersonalField
        label="Preview line"
        hint="Shown next to the subject in the inbox."
        maxLength={limits.preheader}
        value={design.preheader}
        fields={fields}
        onChange={(preheader) => change((current) => ({ ...current, preheader }), 'preheader')}
      />
      <fieldset className={styles.group}>
        <legend>Colours</legend>
        {colours.map(([name, label]) => (
          <ColourField
            key={name}
            label={label}
            value={design.style[name]}
            onChange={(value) => restyle({ [name]: value })}
          />
        ))}
      </fieldset>
      <Field label="Font" hint="These fonts work in every email app.">
        <select
          value={design.style.font}
          onChange={(event) => restyle({ font: event.target.value as keyof typeof fonts })}
        >
          {Object.entries(fonts).map(([key, font]) => (
            <option key={key} value={key}>
              {font.name}
            </option>
          ))}
        </select>
      </Field>
      <Field label={`Width: ${design.style.width} pixels`}>
        <input
          type="range"
          min={480}
          max={720}
          step={20}
          value={design.style.width}
          onChange={(event) => restyle({ width: Number(event.target.value) })}
        />
      </Field>
      <Fallbacks names={usedFields(design, subject)} design={design} change={change} />
    </>
  );
}
