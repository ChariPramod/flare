'use client';

import { useApi } from '../../lib/api';
import { NumberField } from '../ds/number-field';
import { Segment, Segmented } from '../ds/segmented';
import { Select, SelectItem } from '../ds/select';
import { Switch } from '../ds/switch';
import { Field, Input } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import styles from './step-form.module.css';
import { units, type Step } from './steps';

type Values = Record<string, unknown>;
type Props = { step: Step; disabled: boolean; onChange: (values: Values) => void };
type Layout = { identifier: string; name: string; current_version: number };

const noLayout = 'none';
const text = (value: unknown) => (typeof value === 'string' ? value : '');
const isObject = (value: unknown): value is Values =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function without(values: Values, ...names: string[]) {
  return Object.fromEntries(Object.entries(values).filter(([name]) => !names.includes(name)));
}
const put = (values: Values, name: string, value: unknown) =>
  value === '' || value === null || value === undefined
    ? without(values, name)
    : { ...values, [name]: value };

function TextControl({
  step,
  disabled,
  onChange,
  name,
  label,
  help,
  placeholder,
  mono,
  optional,
}: Props & {
  name: string;
  label: string;
  help?: string;
  placeholder?: string;
  mono?: boolean;
  optional?: boolean;
}) {
  return (
    <Field label={label} help={help} optional={optional}>
      <Input
        value={text(step.controlValues[name])}
        placeholder={placeholder}
        mono={mono}
        disabled={disabled}
        autoComplete="off"
        spellCheck={!mono}
        onChange={(event) => onChange(put(step.controlValues, name, event.target.value))}
      />
    </Field>
  );
}

function MessageControl({
  step,
  disabled,
  onChange,
  label = 'Message',
  mono = false,
}: Props & { label?: string; mono?: boolean }) {
  return (
    <Field label={label}>
      <Textarea
        value={text(step.controlValues.body)}
        maxHeight={320}
        className={mono ? styles.code : undefined}
        spellCheck={!mono}
        disabled={disabled}
        onChange={(event) => onChange({ ...step.controlValues, body: event.target.value })}
      />
    </Field>
  );
}

function LengthControl({ step, disabled, onChange, label }: Props & { label: string }) {
  const { amount, unit } = step.controlValues;
  const chosen = units.find((name) => name === unit) ?? 'seconds';
  return (
    <Field label={label}>
      <span className={styles.length}>
        <NumberField
          min={1}
          value={typeof amount === 'number' ? amount : Number(amount) || null}
          disabled={disabled}
          onValueChange={(value) =>
            onChange({ ...put(step.controlValues, 'amount', value), unit: chosen })
          }
        />
        <Select
          id={`${step.stepId}-unit`}
          aria-label="Unit of time"
          value={chosen}
          disabled={disabled}
          onValueChange={(value) => onChange({ ...step.controlValues, unit: value })}
        >
          {units.map((name) => (
            <SelectItem key={name} value={name}>
              {name}
            </SelectItem>
          ))}
        </Select>
      </span>
    </Field>
  );
}

function EmailFields(props: Props) {
  const { step, disabled, onChange } = props;
  const layouts = useApi<Layout[]>('layouts');
  const values = step.controlValues;
  const used = text(values.layoutIdentifier);
  const known = layouts.data?.some(({ identifier }) => identifier === used);
  return (
    <>
      <TextControl {...props} name="subject" label="Subject" />
      <TextControl
        {...props}
        name="from"
        label="From"
        placeholder="Company <hello@company.com>"
        help="Use an address on one of your verified domains."
      />
      <MessageControl {...props} label="Message (HTML)" mono />
      <Field label="Email layout">
        <Select
          value={used || noLayout}
          disabled={disabled}
          onValueChange={(identifier) => {
            const rest = without(values, 'layoutIdentifier', 'layoutVersion');
            const layout = layouts.data?.find((item) => item.identifier === identifier);
            if (layout)
              onChange({
                ...rest,
                layoutIdentifier: layout.identifier,
                layoutVersion: layout.current_version,
              });
            else if (identifier === noLayout) onChange(rest);
          }}
        >
          <SelectItem value={noLayout}>No layout</SelectItem>
          {used && !known && <SelectItem value={used}>{used}</SelectItem>}
          {layouts.data?.map((layout) => (
            <SelectItem
              key={layout.identifier}
              value={layout.identifier}
              hint={`latest v${layout.current_version}`}
            >
              {layout.name}
            </SelectItem>
          ))}
        </Select>
      </Field>
      {used && (
        <Field
          label="Pinned layout version"
          help="A new version of the layout changes nothing here until you pick it."
        >
          <NumberField
            min={1}
            value={Number(values.layoutVersion ?? 1)}
            disabled={disabled}
            onValueChange={(version) => onChange({ ...values, layoutVersion: version ?? 1 })}
          />
        </Field>
      )}
      <TextControl
        {...props}
        name="to"
        label="Send to"
        optional
        placeholder="{{subscriber.email}}"
        help="Leave it empty to write to the person’s own address."
      />
      <TextControl {...props} name="replyTo" label="Answers go to" optional />
    </>
  );
}

function InAppFields(props: Props) {
  const { step, disabled, onChange } = props;
  const values = step.controlValues;
  const redirect = isObject(values.redirect) ? values.redirect : {};
  const action = isObject(values.primaryAction) ? values.primaryAction : {};
  const target = isObject(action.redirect) ? action.redirect : {};
  const setAction = (label: string, url: string) =>
    onChange(
      label || url
        ? {
            ...values,
            primaryAction: { ...action, label, ...(url && { redirect: { ...target, url } }) },
          }
        : without(values, 'primaryAction'),
    );
  return (
    <>
      <TextControl {...props} name="subject" label="Title" optional />
      <MessageControl {...props} />
      <Field label="Opens" optional help="Where a click on the message goes.">
        <Input
          value={text(redirect.url)}
          placeholder="https://company.com/orders"
          disabled={disabled}
          spellCheck={false}
          onChange={(event) =>
            onChange(
              event.target.value
                ? { ...values, redirect: { ...redirect, url: event.target.value } }
                : without(values, 'redirect'),
            )
          }
        />
      </Field>
      <Field label="Button" optional>
        <Input
          value={text(action.label)}
          placeholder="View order"
          disabled={disabled}
          onChange={(event) => setAction(event.target.value, text(target.url))}
        />
      </Field>
      {Boolean(values.primaryAction) && (
        <Field label="Button opens">
          <Input
            value={text(target.url)}
            placeholder="https://company.com/orders"
            disabled={disabled}
            spellCheck={false}
            onChange={(event) => setAction(text(action.label), event.target.value)}
          />
        </Field>
      )}
    </>
  );
}

function DelayFields(props: Props) {
  const { step, disabled, onChange } = props;
  const values = step.controlValues;
  const dynamic = values.type === 'dynamic';
  return (
    <>
      <Segmented
        block
        label="How long to wait"
        value={dynamic ? 'dynamic' : 'regular'}
        disabled={disabled}
        onValueChange={(type) =>
          onChange(
            type === 'dynamic'
              ? { dynamicKey: 'payload.sendAt', ...without(values, 'amount', 'unit'), type }
              : { amount: 1, unit: 'hours', ...without(values, 'dynamicKey'), type },
          )
        }
      >
        <Segment value="regular">For some time</Segment>
        <Segment value="dynamic">Until a date</Segment>
      </Segmented>
      {dynamic ? (
        <TextControl
          {...props}
          name="dynamicKey"
          label="Date to wait for"
          mono
          help="The name of a payload value that holds a date, such as payload.sendAt."
        />
      ) : (
        <LengthControl {...props} label="Wait" />
      )}
    </>
  );
}

function HttpFields(props: Props) {
  const { step, disabled, onChange } = props;
  const values = step.controlValues;
  return (
    <>
      <Field label="Method">
        <Select
          value={text(values.method) || 'POST'}
          disabled={disabled}
          onValueChange={(method) => onChange({ ...values, method })}
        >
          {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => (
            <SelectItem key={method} value={method}>
              {method}
            </SelectItem>
          ))}
        </Select>
      </Field>
      <TextControl
        {...props}
        name="url"
        label="Address"
        placeholder="https://api.company.com/orders"
        mono
        help={`Later steps can use the answer as steps.${step.stepId}.`}
      />
      <Switch
        label="Go on when it fails"
        description="Without this, a failed request stops the rest of the workflow."
        checked={values.continueOnFailure === true}
        disabled={disabled}
        onCheckedChange={(on) => onChange(put(values, 'continueOnFailure', on || null))}
      />
    </>
  );
}

export function ContentFields(props: Props) {
  const { step, disabled, onChange } = props;
  switch (step.type) {
    case 'email':
      return <EmailFields {...props} />;
    case 'in_app':
      return <InAppFields {...props} />;
    case 'delay':
      return <DelayFields {...props} />;
    case 'digest':
      return (
        <>
          <LengthControl {...props} label="Collect events for" />
          <TextControl
            {...props}
            name="digestKey"
            label="Keep apart by"
            optional
            mono
            placeholder="payload.projectId"
            help="Events with a different value get a message of their own."
          />
        </>
      );
    case 'throttle':
      return (
        <>
          <Field label="At most" help="How many runs may pass here for one person.">
            <NumberField
              min={1}
              value={Number(step.controlValues.threshold ?? 1)}
              disabled={disabled}
              onValueChange={(threshold) =>
                onChange({ ...step.controlValues, threshold: threshold ?? 1 })
              }
            />
          </Field>
          <LengthControl {...props} label="Every" />
          <TextControl
            {...props}
            name="throttleKey"
            label="Count apart by"
            optional
            mono
            placeholder="payload.projectId"
          />
        </>
      );
    case 'http_request':
      return <HttpFields {...props} />;
    case 'chat':
      return (
        <>
          <MessageControl {...props} />
          <TextControl
            {...props}
            name="webhookUrl"
            label="Webhook address"
            optional
            mono
            help="Leave it empty to use the address of the person or the integration."
          />
        </>
      );
    case 'push':
      return (
        <>
          <TextControl {...props} name="title" label="Title" optional />
          <MessageControl {...props} />
        </>
      );
    default:
      return (
        <>
          <MessageControl {...props} />
          <TextControl
            {...props}
            name="to"
            label="Send to"
            optional
            placeholder="{{subscriber.phone}}"
          />
        </>
      );
  }
}
