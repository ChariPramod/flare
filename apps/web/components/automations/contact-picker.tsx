'use client';

import { useDeferredValue, useState } from 'react';
import { useApi } from '../../lib/api';
import { Combobox } from '../ds/combobox';
import { Field } from '../ds/text-field';
import { TextLink } from '../ds/text-link';

export type Contact = {
  id: string;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
};
const nameOf = ({ first_name, last_name }: Contact) =>
  [first_name, last_name].filter(Boolean).join(' ') || undefined;

export function useContactChoice() {
  const [typed, setTyped] = useState('');
  const [chosen, setChosen] = useState<Contact>();
  const search = useDeferredValue(typed.trim());
  const people = useApi<{ data: Contact[] }>(
    `contacts?limit=20&page=1${search ? `&q=${encodeURIComponent(search)}` : ''}`,
    undefined,
    true,
  );
  const known = people.data?.data ?? [];
  const found = [
    ...known,
    ...(chosen && !known.some((contact) => contact.id === chosen.id) ? [chosen] : []),
  ];
  return { typed, setTyped, people, found, person: chosen ?? known[0], setChosen };
}

export function ContactPicker({
  choice: { typed, setTyped, people, found, person, setChosen },
  disabled,
}: {
  choice: ReturnType<typeof useContactChoice>;
  disabled: boolean;
}) {
  return (
    <Field
      label="Contact"
      help={
        people.data && !typed && !person ? (
          <TextLink href="/audience">Add a contact first</TextLink>
        ) : undefined
      }
    >
      <Combobox
        label="Contacts"
        placeholder="Search by email or name"
        options={found.map((contact) => ({
          value: contact.id,
          label: contact.email,
          hint: nameOf(contact),
          keywords: `${nameOf(contact) ?? ''} ${typed}`,
        }))}
        value={person?.id ?? null}
        loading={people.isPending}
        disabled={disabled}
        empty="No contact matches"
        onQueryChange={setTyped}
        onValueChange={(value) => setChosen(found.find((contact) => contact.id === value))}
      />
    </Field>
  );
}
