'use client';
import { SlidersHorizontal, X } from 'lucide-react';
import { Button, IconButton } from '../ds/button';
import { Checkbox, CheckboxGroup } from '../ds/checkbox';
import { DatePicker } from '../ds/date-picker';
import { formatDay } from '../ds/dates';
import { Popover, PopoverContent, PopoverTrigger } from '../ds/popover';
import { Select, SelectItem } from '../ds/select';
import { Field, Input } from '../ds/text-field';
import { useTyped } from '../sending-list';
import styles from './filter-button.module.css';
import { LabelDot } from './label-chip';
import type { AppliedLabel } from './labels';
import { useTeam } from './use-team';
import { filterCount, noFilters, type View } from './view';

type Change = (patch: Partial<View>) => void;

function TextFilter({
  label,
  value,
  onValue,
}: {
  label: string;
  value: string;
  onValue: (value: string) => void;
}) {
  const [typed, type] = useTyped(value, onValue);
  return (
    <Field label={label}>
      <Input
        size="sm"
        autoComplete="off"
        placeholder="Name or address"
        value={typed}
        onChange={(event) => type(event.target.value)}
      />
    </Field>
  );
}

function AssigneeFilter({ value, onValue }: { value: string; onValue: (value: string) => void }) {
  const { members } = useTeam();
  return (
    <Field label="Assigned to">
      <Select
        size="sm"
        value={value || 'anyone'}
        onValueChange={(next) => onValue(next === 'anyone' ? '' : next)}
      >
        <SelectItem value="anyone">Anyone</SelectItem>
        <SelectItem value="none">Nobody</SelectItem>
        {members.map(({ id, name, email }) => (
          <SelectItem key={id} value={email}>
            {name}
          </SelectItem>
        ))}
      </Select>
    </Field>
  );
}

export function FilterButton({
  view,
  labels,
  onChange,
}: {
  view: View;
  labels: AppliedLabel[];
  onChange: Change;
}) {
  const count = filterCount(view);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton
          label={count ? `Filter, ${count} on` : 'Filter'}
          size="sm"
          variant="outline"
          count={count}
        >
          <SlidersHorizontal size={16} aria-hidden="true" />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="end" title="Filter conversations" className={styles.panel}>
        <div className={styles.fields}>
          <div className={styles.switches}>
            <Checkbox
              label="Unread only"
              checked={view.unread}
              onCheckedChange={(next) => onChange({ unread: next === true })}
            />
            <Checkbox
              label="Has files"
              checked={view.attachment}
              onCheckedChange={(next) => onChange({ attachment: next === true })}
            />
          </div>
          <div className={styles.pair}>
            <TextFilter label="From" value={view.from} onValue={(from) => onChange({ from })} />
            <TextFilter label="To" value={view.to} onValue={(to) => onChange({ to })} />
          </div>
          <AssigneeFilter value={view.assignee} onValue={(assignee) => onChange({ assignee })} />
          <div className={styles.pair}>
            <Field label="Received after">
              <DatePicker
                size="sm"
                placeholder="Any day"
                value={view.start || null}
                max={view.end || undefined}
                onValueChange={(start) => onChange({ start })}
              />
            </Field>
            <Field label="And before">
              <DatePicker
                size="sm"
                placeholder="Any day"
                value={view.end || null}
                min={view.start || undefined}
                onValueChange={(end) => onChange({ end })}
              />
            </Field>
          </div>
          {labels.length > 0 && (
            <CheckboxGroup legend="Labels" className={styles.labels}>
              {labels.map((label) => (
                <Checkbox
                  key={label.id}
                  label={
                    <span className={styles.label}>
                      <LabelDot color={label.color} />
                      {label.name}
                    </span>
                  }
                  checked={view.labels.includes(label.id)}
                  onCheckedChange={(next) =>
                    onChange({
                      labels:
                        next === true
                          ? [...view.labels, label.id]
                          : view.labels.filter((id) => id !== label.id),
                    })
                  }
                />
              ))}
            </CheckboxGroup>
          )}
          {count > 0 && (
            <div>
              <Button size="sm" variant="outline" onClick={() => onChange(noFilters)}>
                Clear filters
              </Button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

export function FilterList({
  view,
  labels,
  onChange,
}: {
  view: View;
  labels: AppliedLabel[];
  onChange: Change;
}) {
  const { members } = useTeam();
  const person = members.find(({ email }) => email === view.assignee)?.name ?? view.assignee;
  const items: { text: string; off: Partial<View> }[] = [
    ...(view.unread ? [{ text: 'Unread', off: { unread: false } }] : []),
    ...(view.attachment ? [{ text: 'Has files', off: { attachment: false } }] : []),
    ...(view.from ? [{ text: `From ${view.from}`, off: { from: '' } }] : []),
    ...(view.to ? [{ text: `To ${view.to}`, off: { to: '' } }] : []),
    ...(view.assignee
      ? [
          {
            text: view.assignee === 'none' ? 'Assigned to nobody' : `Assigned to ${person}`,
            off: { assignee: '' },
          },
        ]
      : []),
    ...(view.start ? [{ text: `After ${formatDay(view.start)}`, off: { start: '' } }] : []),
    ...(view.end ? [{ text: `Before ${formatDay(view.end)}`, off: { end: '' } }] : []),
    ...view.labels.map((id) => ({
      text: labels.find((label) => label.id === id)?.name ?? 'Deleted label',
      off: { labels: view.labels.filter((other) => other !== id) },
    })),
  ];
  if (!items.length) return null;
  return (
    <ul aria-label="Filters that are on" className={styles.applied}>
      {items.map(({ text, off }) => (
        <li key={text}>
          <button type="button" aria-label={`Remove filter ${text}`} onClick={() => onChange(off)}>
            <span>{text}</span>
            <X size={12} aria-hidden="true" />
          </button>
        </li>
      ))}
    </ul>
  );
}
