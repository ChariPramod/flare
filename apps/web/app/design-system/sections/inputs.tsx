'use client';

import { AtSign, Copy, Globe, Lock, Mail, Users } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { IconButton } from '../../../components/ds/button';
import { Combobox, OptionList, type Option } from '../../../components/ds/combobox';
import { Calendar, DatePicker, TimeSelect } from '../../../components/ds/date-picker';
import { Dropzone } from '../../../components/ds/dropzone';
import { FormErrorSummary } from '../../../components/ds/form-error-summary';
import { Kbd } from '../../../components/ds/kbd';
import { OtpInput } from '../../../components/ds/otp-input';
import { SearchField } from '../../../components/ds/search-field';
import {
  Select,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  type SelectProps,
} from '../../../components/ds/select';
import { TagInput } from '../../../components/ds/tag-input';
import { Field, Input, PasswordInput } from '../../../components/ds/text-field';
import { Textarea } from '../../../components/ds/textarea';
import { Specimen, State } from '../specimen';
import { TestEmailForm } from './inputs-form';
import styles from './inputs.module.css';

const today = '2026-12-22';
const fieldMotion = 'border and ring 150ms ease-soft · keyboard ring at once · error colour 150ms';
const popupMotion =
  'in 150ms ease-panel from scale 0.96 · out 120ms ease-soft · from the field · at once from the keyboard';

function Both({ children }: { children: ReactNode }) {
  return (
    <div className={styles.both}>
      {(['dark', 'light'] as const).map((theme) => (
        <div key={theme} data-theme={theme} className={styles.theme}>
          {children}
        </div>
      ))}
    </div>
  );
}

function PointerFocus({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current!.querySelector<HTMLElement>('[data-slot]')!.dataset.state = 'open';
  }, []);
  return (
    <div ref={ref} className={styles.wide}>
      {children}
    </div>
  );
}

function DropDemo({ start, disabled }: { start?: 'over' | 'reject' | 'file'; disabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File | null>(null);
  useEffect(() => {
    if (!start) return;
    const zone = ref.current!.querySelector('[data-slot="dropzone"]')!;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(
      start === 'reject'
        ? new File(['x'], 'contacts.pdf')
        : new File([new Uint8Array(184_320)], 'newsletter-contacts.csv'),
    );
    zone.dispatchEvent(
      new DragEvent(start === 'over' ? 'dragenter' : 'drop', { bubbles: true, dataTransfer }),
    );
  }, [start]);
  return (
    <div ref={ref} className={styles.zone}>
      <Dropzone
        file={file}
        onFileChange={setFile}
        disabled={disabled}
        hint="CSV, up to 10 MB. The first row holds the column names."
      />
    </div>
  );
}

const senders = (
  <>
    <SelectGroup label="Verified">
      <SelectItem value="hello">hello@mail.northwind.example</SelectItem>
      <SelectItem value="news">news@mail.northwind.example</SelectItem>
    </SelectGroup>
    <SelectSeparator />
    <SelectGroup label="Pending">
      <SelectItem value="offers" disabled>
        offers@news.northwind.example
      </SelectItem>
    </SelectGroup>
  </>
);
function Sender(props: Omit<SelectProps, 'children'>) {
  return (
    <Select aria-label="Sender" placeholder="Choose a sender" {...props}>
      {senders}
    </Select>
  );
}

const audiences: Option[] = [
  { value: 'newsletter', label: 'Newsletter', hint: '8,240', group: 'Lists' },
  { value: 'customers', label: 'Customers', hint: '3,120', group: 'Lists' },
  { value: 'beta', label: 'Beta testers', hint: '412', group: 'Lists' },
  { value: 'opened', label: 'Opened in 30 days', hint: '4,906', group: 'Segments' },
  { value: 'new', label: 'New this month', hint: '318', group: 'Segments' },
];
const zones: Option[] = [
  ['Africa/Abidjan', 'Abidjan', '+00:00'],
  ['Africa/Lagos', 'Lagos', '+01:00'],
  ['America/New_York', 'New York', '−05:00'],
  ['America/Sao_Paulo', 'São Paulo', '−03:00'],
  ['Asia/Kolkata', 'Kolkata', '+05:30'],
  ['Asia/Tokyo', 'Tokyo', '+09:00'],
  ['Australia/Sydney', 'Sydney', '+11:00'],
  ['Europe/Berlin', 'Berlin', '+01:00'],
  ['Europe/Lisbon', 'Lisbon', '+00:00'],
  ['Europe/London', 'London', '+00:00'],
].map(([value, label, hint]) => ({ value: value!, label: label!, hint, keywords: value }));

function Audience({
  start = null,
  create = false,
  ...rest
}: { start?: string | null; create?: boolean } & Partial<Parameters<typeof Combobox>[0]>) {
  const [options, setOptions] = useState(audiences);
  const [value, setValue] = useState<string | null>(start);
  return (
    <Combobox
      label="Audience"
      placeholder="Pick a list or segment"
      leading={<Users size={16} aria-hidden="true" />}
      options={options}
      value={value}
      onValueChange={setValue}
      onCreate={
        create
          ? (text) => {
              setOptions([...options, { value: text, label: text, hint: '0', group: 'Lists' }]);
              setValue(text);
            }
          : undefined
      }
      {...rest}
    />
  );
}
function TimeZone() {
  const [value, setValue] = useState<string | null>('Africa/Abidjan');
  return (
    <Combobox
      label="Time zone"
      leading={<Globe size={16} aria-hidden="true" />}
      options={zones}
      value={value}
      onValueChange={setValue}
    />
  );
}
function StillList(props: Partial<Parameters<typeof OptionList>[0]> & { id: string }) {
  return (
    <div className={styles.popup}>
      <OptionList label="Audience" options={audiences} {...props} />
    </div>
  );
}

function Tags({
  start = [],
  ...rest
}: { start?: string[] } & Partial<Parameters<typeof TagInput>[0]>) {
  const [values, setValues] = useState(start);
  return <TagInput values={values} onValuesChange={setValues} label="Recipients" {...rest} />;
}
function Code({
  start = '',
  ...rest
}: { start?: string } & Partial<Parameters<typeof OtpInput>[0]>) {
  const [value, setValue] = useState(start);
  return <OtpInput value={value} onValueChange={setValue} {...rest} />;
}
function Day({
  start = null,
  ...rest
}: { start?: string | null } & Partial<Parameters<typeof DatePicker>[0]>) {
  const [value, setValue] = useState(start);
  return <DatePicker value={value} onValueChange={setValue} min={today} today={today} {...rest} />;
}
function Month({ start }: { start: string }) {
  const [value, setValue] = useState<string | null>(start);
  return <Calendar value={value} onValueChange={setValue} min="2026-12-07" today={today} />;
}

function CheckedEmail() {
  const [value, setValue] = useState('maya@northwind');
  const [left, setLeft] = useState(false);
  const wrong = left && !/^\S+@\S+\.\S+$/.test(value);
  return (
    <Field
      label="Work email"
      help="We send the sign-in code here."
      error={wrong && 'Finish the domain, like northwind.example.'}
    >
      <Input
        type="email"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onBlur={() => setLeft(true)}
        onFocus={() => setLeft(false)}
      />
    </Field>
  );
}
function Preheader() {
  const [value, setValue] = useState('What we shipped in October, in two minutes.');
  return (
    <Field
      label="Preview text"
      help="Shown after the subject."
      error={value.length > 90 && 'Too long for most inboxes.'}
      count={{ value: value.length, max: 90 }}
    >
      <Input value={value} onChange={(event) => setValue(event.target.value)} />
    </Field>
  );
}
function LiveSearch() {
  const [value, setValue] = useState('');
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!value) return setLoading(false);
    setLoading(true);
    const timer = setTimeout(() => setLoading(false), 1200);
    return () => clearTimeout(timer);
  }, [value]);
  return (
    <SearchField
      placeholder="Search contacts"
      label="Search contacts"
      value={value}
      loading={loading}
      onChange={(event) => setValue(event.target.value)}
    />
  );
}
function OpenSearch() {
  const [opened, setOpened] = useState(0);
  return (
    <div className={styles.stack}>
      <SearchField onOpen={() => setOpened(opened + 1)} />
      <span className={styles.note} role="status">
        {opened ? `Palette asked for ${opened}×` : 'Press it: it asks for the palette'}
      </span>
    </div>
  );
}

const wide = (children: ReactNode) => <div className={styles.wide}>{children}</div>;

export default function Inputs() {
  return (
    <>
      <Specimen
        title="Text field"
        description="Three sizes. An icon in front, a unit, a key cap or a small button behind."
        motion={fieldMotion}
      >
        <State label="Small, 32">
          {wide(<Input size="sm" aria-label="Small" defaultValue="Northwind Studio" />)}
        </State>
        <State label="Medium, 36">
          {wide(<Input aria-label="Medium" defaultValue="Northwind Studio" />)}
        </State>
        <State label="Large, 40">
          {wide(<Input size="lg" aria-label="Large" defaultValue="Northwind Studio" />)}
        </State>
        <State label="Icon">
          {wide(
            <Input
              aria-label="Email"
              leading={<Mail size={16} aria-hidden="true" />}
              placeholder="you@company.com"
            />,
          )}
        </State>
        <State label="Unit">
          {wide(
            <Input
              aria-label="Daily limit"
              inputMode="numeric"
              defaultValue="5000"
              trailing="emails / day"
            />,
          )}
        </State>
        <State label="Prefix">
          {wide(<Input aria-label="Webhook" leading="https://" defaultValue="northwind.example" />)}
        </State>
        <State label="Key cap">
          {wide(<Input aria-label="Filter" placeholder="Filter by name" trailing={<Kbd>/</Kbd>} />)}
        </State>
        <State label="Clear button">
          {wide(<Input aria-label="Name" clearable defaultValue="Autumn sale, last call" />)}
        </State>
        <State label="Password">
          {wide(<PasswordInput aria-label="Password" defaultValue="northwind-2026" />)}
        </State>
        <State label="Copy button">
          {wide(
            <Input
              aria-label="Webhook secret"
              readOnly
              defaultValue="whsec_demo_4f81"
              trailing={
                <IconButton label="Copy the secret" size="xs">
                  <Copy size={16} aria-hidden="true" />
                </IconButton>
              }
            />,
          )}
        </State>
      </Specimen>

      <Specimen
        title="Text field states"
        description="A click gives a thin ring. The Tab key gives the strong one."
        motion={fieldMotion}
      >
        <State label="Rest">{wide(<Input aria-label="Rest" placeholder="Campaign name" />)}</State>
        <State label="Hover" force="hover">
          {wide(<Input aria-label="Hover" placeholder="Campaign name" />)}
        </State>
        <State label="Focus, pointer">
          <PointerFocus>
            <Input aria-label="Pointer focus" placeholder="Campaign name" />
          </PointerFocus>
        </State>
        <State label="Focus, keyboard" force="focus-visible">
          {wide(<Input aria-label="Keyboard focus" placeholder="Campaign name" />)}
        </State>
        <State label="Filled">
          {wide(<Input aria-label="Filled" defaultValue="October product update" />)}
        </State>
        <State label="Invalid">
          {wide(<Input aria-label="Invalid" invalid defaultValue="maya@northwind" />)}
        </State>
        <State label="Invalid, focus">
          <PointerFocus>
            <Input aria-label="Invalid focus" invalid defaultValue="maya@northwind" />
          </PointerFocus>
        </State>
        <State label="Read only">
          {wide(<Input aria-label="Read only" readOnly defaultValue="mail.northwind.example" />)}
        </State>
        <State label="Disabled">
          {wide(<Input aria-label="Disabled" disabled defaultValue="Year in review" />)}
        </State>
      </Specimen>

      <Specimen
        title="Field"
        description="A label, a control and one line under it. Leave the first one to see its error take the place of the help."
        motion="error text in the same line · label, border and text colour 150ms ease-soft · nothing moves"
        layout="block"
      >
        <div className={styles.columns}>
          <CheckedEmail />
          <Preheader />
          <Field label="Reply to" optional help="Leave empty to use the sender.">
            <Input leading={<AtSign size={16} aria-hidden="true" />} />
          </Field>
          <Field label="Campaign name" error="Give the campaign a name.">
            <Input placeholder="October product update" />
          </Field>
        </div>
      </Specimen>

      <Specimen
        title="Sunk in, and the one exception"
        description="A field is always a little darker than what holds it. Only on a tray, which is already sunk in, does it take the lighter fill."
        layout="block"
      >
        <Both>
          <div className={styles.card}>
            <SearchField onOpen={() => undefined} />
            <Field label="Subject" help="Up to 60 characters read best.">
              <Input placeholder="October product update" />
            </Field>
            <Field label="Sender" error="Choose who sends it.">
              <Sender />
            </Field>
            <Field label="Recipients">
              <Tags start={['leo@northwind.example', 'ines@northwind']} />
            </Field>
          </div>
          <div className={styles.tray}>
            <SearchField label="Search contacts" tone="surface" />
            <Input tone="surface" aria-label="Filter by list" placeholder="Filter by list" />
          </div>
        </Both>
      </Specimen>

      <Specimen
        title="Textarea"
        description="Starts at 88 and grows with what you write, up to 240."
        motion={fieldMotion}
      >
        <State label="Rest">
          {wide(<Textarea aria-label="Note" placeholder="Write a short note" />)}
        </State>
        <State label="Hover" force="hover">
          {wide(<Textarea aria-label="Hover" placeholder="Write a short note" />)}
        </State>
        <State label="Focus, keyboard" force="focus-visible">
          {wide(<Textarea aria-label="Focus" placeholder="Write a short note" />)}
        </State>
        <State label="Grown">
          {wide(
            <Textarea
              aria-label="Grown"
              defaultValue={
                'Hi {{first_name}},\n\nOctober was busy. We rebuilt the editor, made results faster and added segments.\n\nMaya'
              }
            />,
          )}
        </State>
        <State label="Invalid">
          {wide(<Textarea aria-label="Invalid" invalid defaultValue="Hi {{first_name" />)}
        </State>
        <State label="Read only">
          {wide(<Textarea aria-label="Read only" readOnly defaultValue="Sent on Dec 12, 2026." />)}
        </State>
        <State label="Disabled">
          {wide(<Textarea aria-label="Disabled" disabled placeholder="Write a short note" />)}
        </State>
      </Specimen>

      <Specimen
        title="Search field"
        description="As a button it opens the command palette. As a field it filters, and Escape clears it."
        motion="clear button 150ms ease-soft from scale 0.9 · spinner only after 300ms"
      >
        <State label="Button, live">{wide(<OpenSearch />)}</State>
        <State label="Button, hover" force="hover">
          {wide(<SearchField onOpen={() => undefined} />)}
        </State>
        <State label="Button, focus" force="focus-visible">
          {wide(<SearchField onOpen={() => undefined} />)}
        </State>
        <State label="Field, live">{wide(<LiveSearch />)}</State>
        <State label="Field, filled">
          {wide(<SearchField label="Filled" defaultValue="northwind" />)}
        </State>
        <State label="Field, searching">
          {wide(<SearchField label="Searching" defaultValue="maya" loading />)}
        </State>
        <State label="Field, focus" force="focus-visible">
          {wide(<SearchField label="Focus" />)}
        </State>
        <State label="Field, disabled">{wide(<SearchField label="Disabled" disabled />)}</State>
        <State label="On a tray">
          {wide(<SearchField label="Search campaigns" tone="surface" />)}
        </State>
      </Specimen>

      <Specimen
        title="Select"
        description="For a short list of known choices. The list looks and moves like every other menu."
        motion={popupMotion}
      >
        <State label="Rest, live">{wide(<Sender />)}</State>
        <State label="Hover" force="hover">
          {wide(<Sender />)}
        </State>
        <State label="Focus, keyboard" force="focus-visible">
          {wide(<Sender />)}
        </State>
        <State label="Chosen">{wide(<Sender defaultValue="hello" />)}</State>
        <State label="Invalid">{wide(<Sender invalid />)}</State>
        <State label="Disabled">{wide(<Sender disabled defaultValue="news" />)}</State>
        <State label="Small">{wide(<Sender size="sm" defaultValue="hello" />)}</State>
        <State label="Large">{wide(<Sender size="lg" defaultValue="hello" />)}</State>
        <State label="Icons and counts">
          {wide(
            <Select
              aria-label="Audience"
              defaultValue="newsletter"
              leading={<Users size={16} aria-hidden="true" />}
            >
              {audiences.map(({ value, label, hint }) => (
                <SelectItem key={value} value={value} hint={hint}>
                  {label}
                </SelectItem>
              ))}
            </Select>,
          )}
        </State>
      </Specimen>

      <Specimen
        title="Combobox"
        description="Type to filter a longer list. Arrow keys, Home, End, Enter and Escape all work."
        motion={popupMotion}
      >
        <State label="Rest, live">{wide(<Audience />)}</State>
        <State label="Chosen">{wide(<Audience start="customers" />)}</State>
        <State label="Can create">{wide(<Audience create placeholder="Type a new name" />)}</State>
        <State label="Time zone">{wide(<TimeZone />)}</State>
        <State label="Invalid">{wide(<Audience invalid />)}</State>
        <State label="Disabled">{wide(<Audience disabled start="beta" />)}</State>
        <State label="List, one row pointed at">
          <StillList id="still-open" selected="customers" active="beta" query="new" />
        </State>
        <State label="No matches">
          <StillList id="still-empty" options={[]} />
        </State>
        <State label="Loading">
          <StillList id="still-loading" options={[]} loading />
        </State>
        <State label="Create">
          <StillList
            id="still-create"
            options={[]}
            active="__create__"
            createLabel="Create “Partners”"
          />
        </State>
      </Specimen>

      <Specimen
        title="Tag input"
        description="Enter, a comma or a paste adds. Backspace removes the last. The left arrow walks back through them."
        motion="tags come and go at once · border and ring 150ms ease-soft"
      >
        <State label="Empty, live">{wide(<Tags />)}</State>
        <State label="Filled">
          {wide(<Tags start={['leo@northwind.example', 'ines@northwind.example']} />)}
        </State>
        <State label="One is not valid">
          {wide(<Tags start={['tom@northwind.example', 'ines@northwind']} />)}
        </State>
        <State label="At its limit">
          {wide(<Tags max={2} start={['leo@northwind.example', 'tom@northwind.example']} />)}
        </State>
        <State label="Focus, keyboard" force="focus-visible">
          {wide(<Tags />)}
        </State>
        <State label="Invalid">{wide(<Tags invalid />)}</State>
        <State label="Read only">
          {wide(<Tags readOnly start={['maya@northwind.example']} />)}
        </State>
        <State label="Disabled">{wide(<Tags disabled start={['maya@northwind.example']} />)}</State>
      </Specimen>

      <Specimen
        title="Code input"
        description="Six boxes, one field. Paste or autofill fills them all."
        motion="ring arrives at once and leaves in 150ms ease-soft · caret blinks every 1.1s"
      >
        <State label="Empty, live">
          <Code />
        </State>
        <State label="Half way">
          <Code start="482" />
        </State>
        <State label="Focus, keyboard" force="focus-visible">
          <Code start="482" />
        </State>
        <State label="Filled">
          <Code start="482913" />
        </State>
        <State label="Invalid">
          <Code start="482910" invalid />
        </State>
        <State label="Disabled">
          <Code start="482913" disabled />
        </State>
      </Specimen>

      <Specimen
        title="Dropzone"
        description="For a contacts file. Drop it, or press anywhere in the box. Its height never changes."
        motion="border and fill 150ms ease-soft"
      >
        <State label="Rest, live">
          <DropDemo />
        </State>
        <State label="Hover" force="hover">
          <DropDemo />
        </State>
        <State label="A file is over it">
          <DropDemo start="over" />
        </State>
        <State label="Chosen">
          <DropDemo start="file" />
        </State>
        <State label="Rejected">
          <DropDemo start="reject" />
        </State>
        <State label="Disabled">
          <DropDemo disabled />
        </State>
      </Specimen>

      <Specimen
        title="Date picker"
        description="One day, with a time beside it. Arrow keys move by day and week, Page Up and Page Down by month."
        motion={popupMotion}
      >
        <State label="Empty, live">{wide(<Day />)}</State>
        <State label="Chosen">{wide(<Day start="2026-12-24" />)}</State>
        <State label="With a time">
          <div className={`${styles.when} ${styles.zone}`}>
            <Day start="2026-12-24" />
            <TimeSelect defaultValue="14:30" />
          </div>
        </State>
        <State label="Hover" force="hover">
          {wide(<Day />)}
        </State>
        <State label="Focus, keyboard" force="focus-visible">
          {wide(<Day />)}
        </State>
        <State label="Invalid">{wide(<Day invalid />)}</State>
        <State label="Disabled">{wide(<Day disabled start="2026-12-24" />)}</State>
        <Both>
          <div className={styles.month}>
            <Month start="2026-12-24" />
          </div>
        </Both>
      </Specimen>

      <Specimen
        title="Form error summary"
        description="At the top of a long form. Each line takes you to its field."
        motion="opens 200ms ease-panel · closes 150ms"
        layout="block"
      >
        <Both>
          <div>
            <FormErrorSummary
              errors={[
                { id: 'summary-name', message: 'Give the campaign a name' },
                { id: 'summary-domain', message: 'Verify news.northwind.example first' },
              ]}
            />
            <div className={styles.stack}>
              <Input aria-label="Campaign name" invalid placeholder="Campaign name" />
              <Input
                aria-label="Domain"
                invalid
                readOnly
                leading={<Lock size={16} aria-hidden="true" />}
                defaultValue="news.northwind.example"
              />
            </div>
          </div>
        </Both>
      </Specimen>

      <Specimen
        title="In use"
        description="Send a test email. Press Send test with the form empty, then fix it."
        motion="errors in place, colour 150ms · summary opens 200ms ease-panel"
        layout="block"
      >
        <TestEmailForm today={today} />
      </Specimen>
    </>
  );
}
