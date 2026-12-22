'use client';

import { useApi } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { NumberField } from '../ds/number-field';
import { Select, SelectItem } from '../ds/select';
import { Field } from '../ds/text-field';
import { TextLink } from '../ds/text-link';
import type { LayoutRow } from './readiness';
import { MessageControl, text, TextControl, without, type StepProps } from './step-controls';
import styles from './step-form.module.css';

const noLayout = 'none';

export function EmailFields(props: StepProps) {
  const { step, disabled, onChange } = props;
  const layouts = useApi<LayoutRow[]>('layouts');
  const values = step.controlValues;
  const used = text(values.layoutIdentifier);
  const known = layouts.data?.find(({ identifier }) => identifier === used);
  const version = Number(values.layoutVersion ?? 1);
  return (
    <>
      <TextControl {...props} name="subject" label="Subject" />
      <TextControl
        {...props}
        name="from"
        label="From"
        optional
        placeholder="Company <hello@company.com>"
        help="Leave it empty to use the sender of your email integration. Another address needs a verified domain."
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
        <>
          <Field
            label="Pinned layout version"
            help="A new version of the layout changes nothing here until you pick it."
          >
            <NumberField
              min={1}
              value={version}
              disabled={disabled}
              onValueChange={(next) => onChange({ ...values, layoutVersion: next ?? 1 })}
            />
          </Field>
          <p className={styles.links}>
            <TextLink href={hrefOf('layout', { id: used })} arrow>
              Open the layout
            </TextLink>
            {known && version < known.current_version && !disabled && (
              <TextLink
                onClick={() => onChange({ ...values, layoutVersion: known.current_version })}
              >
                Use the latest, version {known.current_version}
              </TextLink>
            )}
          </p>
        </>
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
