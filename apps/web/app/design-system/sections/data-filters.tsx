'use client';

import { CircleDot } from 'lucide-react';
import { useState } from 'react';
import { AppliedFilter, FilterChip, FilterChips } from '../../../components/ds/filter-chip';
import { Filters, type Filter } from '../../../components/ds/filters';
import { Specimen, State } from '../specimen';
import { campaignFields } from './data-sample';
import styles from './data.module.css';
import { Themes } from './display-themes';

const start: Filter[] = [
  { id: 'status-1', field: 'status', operator: 'is', values: ['sent', 'scheduled'] },
  { id: 'list-1', field: 'list', operator: 'is-not', values: ['Beta testers'] },
  { id: 'opened-1', field: 'opened', operator: 'over', values: ['40'] },
];

function Sentence({ initial = start }: { initial?: Filter[] }) {
  const [filters, setFilters] = useState(initial);
  return (
    <Filters fields={campaignFields} value={filters} onValueChange={setFilters} shortcut={null} />
  );
}

const part = { label: 'Change', menu: null };
const chip = (
  <AppliedFilter
    name="Status"
    icon={<CircleDot />}
    operator="is"
    editors={{ field: part, operator: part, value: part }}
    onRemove={() => undefined}
  >
    Sent +1
  </AppliedFilter>
);

export function DataFilters() {
  return (
    <>
      <Specimen
        title="Filter sentence"
        description="Each part is its own button. Click a word to change it."
        motion="part hover 100ms · editor in 150ms from its part · a new chip fades in over 150ms"
        layout="block"
        replay
      >
        <div className={styles.stack}>
          <Sentence />
          <Sentence initial={[]} />
          <div className={styles.states}>
            <State label="Rest">{chip}</State>
            <State label="Every part, hover" force="hover">
              {chip}
            </State>
            <State label="Every part, focus" force="focus-visible">
              {chip}
            </State>
            <State label="Not editable">
              <AppliedFilter name="List" onRemove={() => undefined}>
                Newsletter
              </AppliedFilter>
            </State>
          </div>
          <Themes>
            <Sentence initial={start.slice(0, 2)} />
          </Themes>
        </div>
      </Specimen>
      <Specimen
        title="Status chips"
        description="For the one filter people use most, with its counts."
        motion="colour 150ms ease-soft"
        layout="block"
      >
        <Themes>
          <FilterChips label="Status of contacts">
            <FilterChip defaultSelected count={11772}>
              All
            </FilterChip>
            <FilterChip count={11416}>Subscribed</FilterChip>
            <FilterChip count={318}>Unsubscribed</FilterChip>
            <FilterChip count={38}>Bounced</FilterChip>
          </FilterChips>
        </Themes>
      </Specimen>
    </>
  );
}
