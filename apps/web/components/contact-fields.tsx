'use client';

import { useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import type { ContactRow } from '../lib/contacts';
import { messageOf, useAudienceReload } from './audience-parts';
import styles from './contact-detail.module.css';
import {
  customProblem,
  customText,
  CustomValueInput,
  readCustomValue,
  showCustomValue,
  type CustomFieldRow,
} from './custom-fields';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { useLeaveGuard } from './ds/leave-guard';
import { SectionCard } from './ds/page-layout';
import { Field, Input } from './ds/text-field';
import { toast } from './ds/toast';
import { UnsavedBar } from './ds/unsaved-bar';

function DetailRow({
  label,
  mono,
  problem,
  children,
}: {
  label: string;
  mono?: boolean;
  problem?: string;
  children: ReactNode;
}) {
  return (
    <Field
      label={<span data-mono={mono || undefined}>{label}</span>}
      error={problem}
      className={styles.row}
    >
      {children}
    </Field>
  );
}

export function ContactFields({
  contact,
  fields,
  writable,
}: {
  contact: ContactRow;
  fields: CustomFieldRow[];
  writable: boolean;
}) {
  const reload = useAudienceReload();
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState('');
  const [checked, setChecked] = useState(false);
  const saved: Record<string, string> = {
    first_name: contact.first_name ?? '',
    last_name: contact.last_name ?? '',
    ...Object.fromEntries(
      fields.map(({ name }) => [`properties.${name}`, customText(contact.properties[name])]),
    ),
  };
  const value = (key: string) => edits[key] ?? saved[key] ?? '';
  const edit = (key: string) => (next: string) => {
    setFailure('');
    setEdits({ ...edits, [key]: next });
  };
  const count = Object.keys(edits).filter((key) => edits[key] !== saved[key]).length;
  const { nudge } = useLeaveGuard(count > 0);
  const problemOf = ({ name, type }: CustomFieldRow) =>
    checked ? customProblem(type, value(`properties.${name}`)) : '';
  const save = async () => {
    setChecked(true);
    if (fields.some(({ name, type }) => customProblem(type, value(`properties.${name}`)))) {
      setFailure('One value needs another look');
      return;
    }
    setSaving(true);
    setFailure('');
    try {
      await api(`contacts/${contact.id}`, 'PATCH', {
        first_name: value('first_name'),
        last_name: value('last_name'),
        properties: Object.fromEntries(
          fields.map(({ name, type }) => [
            name,
            readCustomValue(type, value(`properties.${name}`)),
          ]),
        ),
      });
      await reload();
      setEdits({});
      setChecked(false);
      toast.success('Contact saved');
    } catch (error) {
      setFailure(messageOf(error));
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <SectionCard
        data-tour="audience-details"
        title="Details"
        note={writable ? 'The email address cannot change.' : undefined}
        link={{
          label: writable ? 'Edit fields' : 'See fields',
          href: '/audience/properties',
        }}
      >
        <KeyValueList>
          <KeyValue label="Email address" copy={contact.email}>
            {contact.email}
          </KeyValue>
          {!writable && (
            <>
              <KeyValue label="First name">{contact.first_name || '–'}</KeyValue>
              <KeyValue label="Last name">{contact.last_name || '–'}</KeyValue>
              {fields.map(({ name }) => (
                <KeyValue key={name} label={name}>
                  {showCustomValue(contact.properties[name])}
                </KeyValue>
              ))}
            </>
          )}
        </KeyValueList>
        {writable && (
          <div className={styles.rows}>
            {[
              ['first_name', 'First name'],
              ['last_name', 'Last name'],
            ].map(([key, label]) => (
              <DetailRow key={key} label={label!}>
                <Input
                  maxLength={120}
                  autoComplete="off"
                  placeholder="Not set"
                  value={value(key!)}
                  onChange={(event) => edit(key!)(event.target.value)}
                />
              </DetailRow>
            ))}
            {fields.map((field) => (
              <DetailRow key={field.name} label={field.name} mono problem={problemOf(field)}>
                <CustomValueInput
                  type={field.type}
                  value={value(`properties.${field.name}`)}
                  onValueChange={edit(`properties.${field.name}`)}
                />
              </DetailRow>
            ))}
          </div>
        )}
      </SectionCard>
      {writable && (
        <UnsavedBar
          className={styles.save}
          count={count}
          saving={saving}
          error={failure || undefined}
          nudge={nudge}
          onSave={() => void save()}
          onDiscard={() => {
            setEdits({});
            setFailure('');
            setChecked(false);
          }}
        />
      )}
    </>
  );
}
