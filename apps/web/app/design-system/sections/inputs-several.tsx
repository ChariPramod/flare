'use client';

import { Users } from 'lucide-react';
import { useState } from 'react';
import { MultiCombobox, OptionList, type Option } from '../../../components/ds/combobox';
import { KeyHints } from '../../../components/ds/key-hints';
import { Field } from '../../../components/ds/text-field';
import { Specimen, State } from '../specimen';
import styles from './inputs.module.css';

const lists: Option[] = [
  { value: 'newsletter', label: 'Newsletter', hint: '8,240', group: 'Lists' },
  { value: 'customers', label: 'Customers', hint: '3,120', group: 'Lists' },
  { value: 'beta', label: 'Beta testers', hint: '412', group: 'Lists' },
  { value: 'opened', label: 'Opened in 30 days', hint: '4,906', group: 'Segments' },
  { value: 'new', label: 'New this month', hint: '318', group: 'Segments' },
  { value: 'suppressed', label: 'Suppressed', hint: '96', group: 'Segments', disabled: true },
];

function Several({
  start = [],
  ...rest
}: { start?: string[] } & Partial<Parameters<typeof MultiCombobox>[0]>) {
  const [values, setValues] = useState(start);
  return (
    <MultiCombobox
      label="Send to"
      placeholder="Choose lists"
      noun={['list', 'lists']}
      options={lists}
      values={values}
      onValuesChange={setValues}
      {...rest}
    />
  );
}

const box = (children: React.ReactNode) => <div className={styles.several}>{children}</div>;

export function SeveralSpecimen() {
  return (
    <Specimen
      title="Choose several"
      description="Chosen items sit in the field while they fit, then become a count. The list stays open. Backspace marks the last one, then removes it."
      motion="list in 150ms ease-panel · out 120ms · tags and marks change at once"
    >
      <State label="Empty, live">{box(<Several />)}</State>
      <State label="They fit">{box(<Several start={['newsletter', 'customers']} />)}</State>
      <State label="They do not fit">
        {box(<Several start={['newsletter', 'customers', 'opened']} />)}
      </State>
      <State label="Icon">
        {box(<Several leading={<Users size={16} aria-hidden="true" />} start={['newsletter']} />)}
      </State>
      <State label="Hover" force="hover">
        {box(<Several start={['beta']} />)}
      </State>
      <State label="Focus, keyboard" force="focus-visible">
        <div className={styles.alone}>{box(<Several start={['beta']} />)}</div>
      </State>
      <State label="Invalid">
        {box(
          <Field label="Send to" error="Choose at least one list.">
            <Several />
          </Field>,
        )}
      </State>
      <State label="Disabled">
        {box(
          <Field label="Send to" help="Only owners can change this.">
            <Several disabled start={['newsletter', 'beta']} />
          </Field>,
        )}
      </State>
      <State label="List, with keys">
        <div className={`${styles.popup} ${styles.listing}`}>
          <OptionList
            id="still-several"
            label="Send to"
            options={lists}
            selected={['newsletter', 'opened']}
            active="customers"
            actions={{ all: 'Select all', allDisabled: false, noneDisabled: false }}
          />
          <KeyHints always />
        </div>
      </State>
      <State label="No match, can create">
        <div className={`${styles.popup} ${styles.listing}`}>
          <OptionList
            id="still-none"
            label="Send to"
            options={[]}
            empty="No list called “autumn”"
            emptyHelp="Check the spelling, or make a new one."
            active="__create__"
            createLabel="Create “autumn”"
          />
          <KeyHints always />
        </div>
      </State>
    </Specimen>
  );
}
