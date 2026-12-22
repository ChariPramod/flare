'use client';
import { useId, useState, type ReactNode } from 'react';
import { AlignCenter, AlignLeft, AlignRight, ArrowLeftRight } from 'lucide-react';
import { Button } from '../ds/button';
import { Segment, Segmented } from '../ds/segmented';
import { Select, SelectItem } from '../ds/select';
import { Slider } from '../ds/slider';
import { Switch } from '../ds/switch';
import { Field, Input } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import { fonts, limits, type Align, type Block, type Design } from './design';
import { PersonalField } from './personal-field';
import { usedFields } from './render';
import { fieldLabel } from './field-label';
import { ChooseImage } from './image-library';
import styles from './inspector.module.css';

export type Change = (change: (design: Design) => Design, tag?: string) => void;

function Choice<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; name: string; icon?: ReactNode }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className={styles.choice}>
      <span aria-hidden="true" className={styles.label}>
        {label}
      </span>
      <Segmented
        block
        label={label}
        value={String(value)}
        onValueChange={(next) =>
          onChange(options.find((option) => String(option.value) === next)!.value)
        }
      >
        {options.map((option) => (
          <Segment
            key={option.value}
            value={String(option.value)}
            icon={option.icon}
            label={option.icon ? option.name : undefined}
          >
            {option.icon ? undefined : option.name}
          </Segment>
        ))}
      </Segmented>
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

function Measure({
  label,
  unit,
  value,
  ...rest
}: {
  label: string;
  unit: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onValueChange: (value: number) => void;
}) {
  const amount = `${value}${unit}`;
  return (
    <Field
      className={styles.measure}
      label={
        <>
          {label} <span className={styles.amount}>{amount}</span>
        </>
      }
    >
      <Slider {...rest} value={value} valueText={amount} />
    </Field>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className={styles.group}>
      <p id={id} className={styles.heading}>
        {title}
      </p>
      {children}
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
        className={styles.swatch}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <span aria-hidden="true">{label}</span>
      <Input
        mono
        size="sm"
        className={styles.code}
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
    <Group title="When a contact detail is missing">
      {shown.map((name) => (
        <Field key={name} label={`Instead of ${fieldLabel(name).toLowerCase()}, write`}>
          <Input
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
    </Group>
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
    <div className={styles.settings}>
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
          <p className={styles.note}>
            Type in the email itself. Use the bar above the text for bold, links and lists.
          </p>
        </>
      )}
      {block.type === 'image' && (
        <>
          <ChooseImage taken={Boolean(block.src)} onChoose={(src) => update({ src })} />
          <Field label="Image address" help="Or paste one that starts with https://">
            <Input
              value={block.src}
              maxLength={2000}
              inputMode="url"
              placeholder="https://yourdomain.com/photo.jpg"
              onChange={(event) => update({ src: event.target.value }, 'src')}
            />
          </Field>
          <Field label="Description" help="Read aloud, and shown when images are off.">
            <Input
              value={block.alt}
              maxLength={2000}
              onChange={(event) => update({ alt: event.target.value }, 'alt')}
            />
          </Field>
          <Field label="Link when clicked" optional>
            <Input
              value={block.link}
              maxLength={2000}
              inputMode="url"
              placeholder="https://"
              onChange={(event) => update({ link: event.target.value }, 'link')}
            />
          </Field>
          <Measure
            label="Width"
            unit="%"
            min={10}
            max={100}
            step={5}
            value={block.width}
            onValueChange={(width) => update({ width }, 'width')}
          />
          <AlignChoice value={block.align} onChange={(align) => update({ align })} />
        </>
      )}
      {block.type === 'button' && (
        <>
          <PersonalField
            label="Button text"
            value={block.label}
            maxLength={limits.line}
            fields={fields}
            onValueChange={(label) => update({ label }, 'label')}
          />
          <Field label="Link" help="Where the button leads.">
            <Input
              value={block.link}
              maxLength={2000}
              inputMode="url"
              placeholder="https://yourdomain.com/page"
              onChange={(event) => update({ link: event.target.value }, 'link')}
            />
          </Field>
          <AlignChoice value={block.align} onChange={(align) => update({ align })} />
          <Switch
            size="sm"
            label="Full width"
            checked={block.full}
            onCheckedChange={(full) => update({ full })}
          />
        </>
      )}
      {block.type === 'spacer' && (
        <Measure
          label="Height"
          unit=" px"
          min={4}
          max={120}
          step={4}
          value={block.height}
          onValueChange={(height) => update({ height }, 'height')}
        />
      )}
      {block.type === 'divider' && (
        <p className={styles.note}>A thin line. Its colour follows the text colour.</p>
      )}
      {block.type === 'columns' && (
        <>
          <p className={styles.note}>
            Click inside a column to edit it. On phones the right column moves under the left one.
          </p>
          <Button
            variant="outline"
            leading={<ArrowLeftRight size={16} aria-hidden="true" />}
            onClick={() => update({ columns: [block.columns[1], block.columns[0]] })}
          >
            Swap columns
          </Button>
        </>
      )}
      {block.type === 'footer' && (
        <>
          <Field label="Company name">
            <Input
              value={block.company}
              maxLength={300}
              onChange={(event) => update({ company: event.target.value }, 'company')}
            />
          </Field>
          <Field label="Postal address" help="Many countries require it in marketing email.">
            <Textarea
              rows={3}
              value={block.address}
              maxLength={1000}
              onChange={(event) => update({ address: event.target.value }, 'address')}
            />
          </Field>
          <Field
            label="Unsubscribe link text"
            help="The link is added for you and is different for each contact."
          >
            <Input
              value={block.unsubscribe}
              maxLength={300}
              placeholder="Unsubscribe"
              onChange={(event) => update({ unsubscribe: event.target.value }, 'unsubscribe')}
            />
          </Field>
        </>
      )}
      <Fallbacks names={own} design={design} change={change} />
    </div>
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
    <div className={styles.settings}>
      <PersonalField
        label="Preview line"
        help="Shown next to the subject in the inbox."
        maxLength={limits.preheader}
        value={design.preheader}
        fields={fields}
        onValueChange={(preheader) => change((current) => ({ ...current, preheader }), 'preheader')}
      />
      <Group title="Colours">
        {colours.map(([name, label]) => (
          <ColourField
            key={name}
            label={label}
            value={design.style[name]}
            onChange={(value) => restyle({ [name]: value })}
          />
        ))}
      </Group>
      <Field label="Font" help="These fonts work in every email app.">
        <Select
          value={design.style.font}
          onValueChange={(font) => restyle({ font: font as keyof typeof fonts })}
        >
          {Object.entries(fonts).map(([key, font]) => (
            <SelectItem key={key} value={key}>
              {font.name}
            </SelectItem>
          ))}
        </Select>
      </Field>
      <Measure
        label="Width"
        unit=" px"
        min={480}
        max={720}
        step={20}
        value={design.style.width}
        onValueChange={(width) => restyle({ width })}
      />
      <Fallbacks names={usedFields(design, subject)} design={design} change={change} />
    </div>
  );
}
