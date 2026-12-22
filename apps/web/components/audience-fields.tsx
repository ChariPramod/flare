'use client';

import { Plus } from 'lucide-react';
import { useState } from 'react';
import { api, useApi } from '../lib/api';
import { AudienceHeader, FormDialog, useAudienceReload, useOpen } from './audience-parts';
import { AudienceTable, EditMenu, type AudienceColumn } from './audience-table';
import {
  customProblem,
  customText,
  CustomValueInput,
  fieldTypes,
  readCustomValue,
  showCustomValue,
  type CustomFieldRow,
} from './custom-fields';
import { Button } from './ds/button';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';
import { toast } from './ds/toast';

const namePattern = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/;
const kindOf = ({ type }: CustomFieldRow) => fieldTypes[type] ?? type;

export function CustomFields({ writable }: { writable: boolean }) {
  const query = useApi<CustomFieldRow[]>('contact-properties');
  const reload = useAudienceReload();
  const editing = useOpen<CustomFieldRow | null>(null);
  const [type, setType] = useState('string');
  const [fallback, setFallback] = useState('');
  const [problems, setProblems] = useState({ name: '', fallback: '' });
  const field = editing.item;
  const open = (row: CustomFieldRow | null) => {
    setType(row?.type ?? 'string');
    setFallback(customText(row?.fallback));
    setProblems({ name: '', fallback: '' });
    editing.show(row);
  };
  const columns: AudienceColumn<CustomFieldRow>[] = [
    { id: 'name', header: 'Field', sortValue: ({ name }) => name, cell: ({ name }) => name },
    { id: 'type', header: 'Kind', width: 120, sortValue: kindOf, cell: kindOf },
    {
      id: 'fallback',
      header: 'Used when empty',
      width: 200,
      cell: ({ fallback: value }) => showCustomValue(value),
    },
    ...(writable
      ? [
          {
            id: 'actions',
            header: 'Actions',
            kind: 'actions' as const,
            width: 64,
            cell: (row: CustomFieldRow) => <EditMenu name={row.name} onEdit={() => open(row)} />,
          },
        ]
      : []),
  ];
  return (
    <>
      <AudienceHeader
        section="properties"
        description="Extra details you keep about people, such as a city or a plan. Use them in segments and to personalize emails."
        primary={
          writable
            ? { label: 'Create field', icon: <Plus size={16} />, onSelect: () => open(null) }
            : undefined
        }
      />
      <AudienceTable
        label="Custom fields"
        noun="fields"
        query={query}
        columns={columns}
        onRowOpen={writable ? open : undefined}
        empty={{
          title: writable ? 'Keep more than a name' : 'No custom fields yet',
          text: writable
            ? 'Add a field such as city or plan, then use it in segments and in your emails.'
            : 'Someone who can edit this workspace has to create one first.',
          action: writable && (
            <Button
              variant="primary"
              leading={<Plus aria-hidden="true" />}
              onClick={() => open(null)}
            >
              Create your first field
            </Button>
          ),
        }}
      />
      <FormDialog
        open={editing.open}
        onClose={editing.hide}
        title={field ? 'Edit field' : 'Create a field'}
        description={
          field
            ? 'The name and kind of a field cannot change.'
            : 'The name and kind of a field cannot change later.'
        }
        submitLabel="Save field"
        submit={(form) => {
          const name = field?.name ?? String(form.get('name')).trim();
          const next = {
            name: namePattern.test(name)
              ? ''
              : 'Use letters, numbers and underscores, starting with a letter.',
            fallback: customProblem(type, fallback),
          };
          setProblems(next);
          if (next.name || next.fallback) return;
          return api('contact-properties', 'POST', {
            name,
            type,
            fallback: readCustomValue(type, fallback),
          }).then(() => {
            toast.success(field ? 'Field saved' : 'Field created');
            void reload();
          });
        }}
      >
        <Field
          label="Field name"
          error={problems.name}
          help={
            field
              ? undefined
              : 'Letters, numbers and underscores, starting with a letter. For example: city'
          }
        >
          <Input
            name="name"
            mono
            maxLength={64}
            autoComplete="off"
            defaultValue={field?.name}
            readOnly={Boolean(field)}
          />
        </Field>
        <Field label="Kind">
          {field ? (
            <Input readOnly value={kindOf(field)} />
          ) : (
            <Select
              value={type}
              onValueChange={(next) => {
                setType(next);
                setFallback('');
                setProblems({ ...problems, fallback: '' });
              }}
            >
              {Object.entries(fieldTypes).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label="Use this when a contact has no value"
          optional
          error={problems.fallback}
          help="For example “there” makes “Hello there” when the name is missing."
        >
          <CustomValueInput type={type} value={fallback} onValueChange={setFallback} />
        </Field>
      </FormDialog>
    </>
  );
}
