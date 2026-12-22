'use client';

import { NumberField } from '../ds/number-field';
import { Segment, Segmented } from '../ds/segmented';
import { Field, Input } from '../ds/text-field';
import { EmailFields } from './email-fields';
import { HttpFields } from './http-fields';
import {
  isObject,
  LengthControl,
  MessageControl,
  text,
  TextControl,
  without,
  type StepProps,
} from './step-controls';

function InAppFields(props: StepProps) {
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

function DelayFields(props: StepProps) {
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

export function ContentFields(props: StepProps) {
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
