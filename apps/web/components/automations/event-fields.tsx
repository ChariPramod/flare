'use client';

import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../lib/api';
import { FormDialog } from '../audience-parts';
import { useReload } from '../content-parts';
import { Button, IconButton } from '../ds/button';
import { Select, SelectItem } from '../ds/select';
import { Field, Input } from '../ds/text-field';
import { toast } from '../ds/toast';
import styles from './events.module.css';
import { fieldTypes, type EventDefinition, type FieldType } from './events';
import { eventHelp, isEventName } from './sequence';

type Row = { key: number; name: string; type: FieldType };
const rowsOf = (schema: EventDefinition['schema']): Row[] =>
  Object.entries(schema ?? {}).map(([name, type], key) => ({ key, name, type }));

function problemsOf(rows: Row[]) {
  const names = rows.map(({ name }) => name.trim());
  return rows.map((_, index) => {
    const name = names[index]!;
    if (!name) return 'Name this field, or take it out.';
    if (name.includes('.')) return 'A name cannot have a dot.';
    return names.indexOf(name) === index ? undefined : 'This name is already there.';
  });
}

export function EventForm({
  event,
  definition,
  open,
  onClose,
  onSaved,
}: {
  event?: string;
  definition?: EventDefinition;
  open: boolean;
  onClose: () => void;
  onSaved?: (name: string) => void;
}) {
  const reload = useReload('events');
  const [rows, setRows] = useState(() => rowsOf(definition?.schema ?? null));
  const [checked, setChecked] = useState(false);
  const [nameProblem, setNameProblem] = useState('');
  const problems = checked ? problemsOf(rows) : [];
  const change = (key: number, part: Partial<Row>) =>
    setRows(rows.map((row) => (row.key === key ? { ...row, ...part } : row)));
  const submit = (form: FormData) => {
    const name = event ?? String(form.get('name')).trim();
    const wrongName = isEventName(name) ? '' : `Use a name such as order_paid. ${eventHelp}`;
    setNameProblem(wrongName);
    setChecked(true);
    if (wrongName || problemsOf(rows).some(Boolean)) return undefined;
    const schema = rows.length
      ? Object.fromEntries(rows.map((row) => [row.name.trim(), row.type]))
      : null;
    return api(
      definition ? `platform/events/${definition.id}` : 'platform/events',
      definition ? 'PATCH' : 'POST',
      definition ? { schema } : { name, schema },
    ).then(async () => {
      toast.success(definition ? 'Fields saved' : 'Event added');
      onSaved?.(name);
      await reload();
    });
  };
  return (
    <FormDialog
      open={open}
      onClose={onClose}
      title={event ? `Fields of ${event}` : 'Add an event'}
      description="Name what your app sends with it. Flare then refuses an event whose values have the wrong type."
      submitLabel="Save event"
      submit={submit}
    >
      {!event && (
        <Field label="Event name" error={nameProblem || undefined} help={eventHelp}>
          <Input
            mono
            name="name"
            maxLength={100}
            spellCheck={false}
            autoCapitalize="none"
            autoComplete="off"
            placeholder="order_paid"
          />
        </Field>
      )}
      <div role="group" aria-label="Fields" className={styles.rows}>
        {rows.map((row, index) => (
          <div key={row.key} className={styles.row}>
            <Field label="Field" error={problems[index]}>
              <Input
                mono
                value={row.name}
                maxLength={100}
                spellCheck={false}
                autoCapitalize="none"
                placeholder="plan"
                onChange={({ target }) => change(row.key, { name: target.value })}
              />
            </Field>
            <Field label="Kind">
              <Select
                value={row.type}
                onValueChange={(type) => change(row.key, { type: type as FieldType })}
              >
                {Object.entries(fieldTypes).map(([type, label]) => (
                  <SelectItem key={type} value={type}>
                    {label}
                  </SelectItem>
                ))}
              </Select>
            </Field>
            <IconButton
              label={`Take out ${row.name || 'this field'}`}
              size="sm"
              className={styles.out}
              onClick={() => setRows(rows.filter(({ key }) => key !== row.key))}
            >
              <X aria-hidden="true" />
            </IconButton>
          </div>
        ))}
        <Button
          variant="ghost"
          size="sm"
          className={styles.add}
          leading={<Plus aria-hidden="true" />}
          disabled={rows.length >= 100}
          onClick={() =>
            setRows([
              ...rows,
              { key: Math.max(-1, ...rows.map(({ key }) => key)) + 1, name: '', type: 'string' },
            ])
          }
        >
          Add a field
        </Button>
      </div>
    </FormDialog>
  );
}
