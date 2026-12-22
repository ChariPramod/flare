'use client';

import { useState } from 'react';
import { NumberField } from '../../../components/ds/number-field';
import { Slider } from '../../../components/ds/slider';
import { Field } from '../../../components/ds/text-field';
import { Specimen, State } from '../specimen';
import { Both } from './inputs-both';
import styles from './inputs.module.css';

function Amount({
  start = 1200,
  ...rest
}: { start?: number | null } & Partial<Parameters<typeof NumberField>[0]>) {
  const [value, setValue] = useState<number | null>(start);
  return (
    <NumberField
      aria-label="Daily limit"
      min={1}
      max={1_000_000}
      value={value}
      onValueChange={setValue}
      {...rest}
    />
  );
}
function Share({ start = 40, disabled }: { start?: number; disabled?: boolean }) {
  const [value, setValue] = useState(start);
  return (
    <Slider
      aria-label="Share of the list"
      value={value}
      onValueChange={setValue}
      valueText={`${value}%`}
      disabled={disabled}
    />
  );
}
function Rate() {
  const [value, setValue] = useState<number | null>(600);
  return (
    <div className={styles.rate}>
      <Field label="Send rate per minute" help="From 50 to 2,000. Your plan allows 2,000.">
        <NumberField
          value={value}
          onValueChange={setValue}
          min={50}
          max={2000}
          step={50}
          unit="emails"
        />
      </Field>
      <Slider
        aria-label="Send rate per minute"
        value={value ?? 50}
        onValueChange={setValue}
        min={50}
        max={2000}
        step={50}
        valueText={`${value ?? 50} emails per minute`}
      />
    </div>
  );
}

const wide = (children: React.ReactNode) => <div className={styles.wide}>{children}</div>;

export function NumberSpecimens() {
  return (
    <>
      <Specimen
        title="Number field"
        description="For limits. Up and down move by one step, with Shift by ten. A number outside its limits is put back inside when you leave."
        motion="border and ring 150ms ease-soft · the number changes at once"
      >
        <State label="Rest, live">{wide(<Amount />)}</State>
        <State label="Unit">{wide(<Amount unit="emails / day" start={5000} />)}</State>
        <State label="Small steps">
          {wide(<Amount aria-label="Hard bounce rate" min={0} max={1} step={0.001} start={0.05} />)}
        </State>
        <State label="At its lowest">{wide(<Amount start={1} />)}</State>
        <State label="Empty">{wide(<Amount start={null} placeholder="No limit" />)}</State>
        <State label="Hover" force="hover">
          {wide(<Amount />)}
        </State>
        <State label="Focus, keyboard" force="focus-visible">
          <div className={styles.alone}>{wide(<Amount />)}</div>
        </State>
        <State label="Invalid">{wide(<Amount invalid />)}</State>
        <State label="Read only">{wide(<Amount readOnly />)}</State>
        <State label="Disabled">{wide(<Amount disabled />)}</State>
        <State label="Small">{wide(<Amount size="sm" />)}</State>
        <State label="Large">{wide(<Amount size="lg" />)}</State>
      </Specimen>
      <Specimen
        title="Slider"
        description="For a rough amount. Put a number field beside it when the exact value matters."
        motion="follows the finger · halo 150ms ease-soft"
      >
        <State label="Rest, live">{wide(<Share />)}</State>
        <State label="Hover" force="hover">
          {wide(<Share />)}
        </State>
        <State label="Pressed" force="hover active">
          {wide(<Share />)}
        </State>
        <State label="Focus, keyboard" force="focus-visible">
          {wide(<Share />)}
        </State>
        <State label="Lowest">{wide(<Share start={0} />)}</State>
        <State label="Highest">{wide(<Share start={100} />)}</State>
        <State label="Disabled">{wide(<Share disabled />)}</State>
        <Both>
          <Rate />
        </Both>
      </Specimen>
    </>
  );
}
