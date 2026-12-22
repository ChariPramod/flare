'use client';

import { useState } from 'react';
import { api } from '../lib/api';
import type { ContactRow } from '../lib/contacts';
import { FormDialog } from './audience-parts';
import type { ContactList } from './contact-import';
import { FieldRow } from './ds/form-layout';
import { Select, SelectItem } from './ds/select';
import { Field, Input } from './ds/text-field';

const noList = 'none';
const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AddContact({
  open,
  close,
  lists,
  listId,
  done,
}: {
  open: boolean;
  close: () => void;
  lists: ContactList[];
  listId: string;
  done: (contact: ContactRow) => void;
}) {
  const [emailError, setEmailError] = useState('');
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setEmailError('');
        close();
      }}
      title="Add contact"
      description="Only add people who agreed to hear from you. An address you already have is updated, and an earlier opt-out stays."
      submitLabel="Save contact"
      submit={(form) => {
        const email = String(form.get('email')).trim();
        const problem = !email
          ? 'Enter an email address.'
          : looksLikeEmail.test(email)
            ? ''
            : 'This does not look like an email address. For example: ada@example.com';
        setEmailError(problem);
        if (problem) return;
        const target = String(form.get('list') ?? noList);
        return (async () => {
          const contact = await api<ContactRow>('contacts', 'POST', {
            email,
            first_name: form.get('first_name'),
            last_name: form.get('last_name'),
          });
          if (target !== noList)
            await api('contacts/bulk', 'POST', {
              action: 'add_to_list',
              ids: [contact.id],
              list_id: target,
            });
          done(contact);
        })();
      }}
    >
      <Field label="Email address" error={emailError}>
        <Input
          name="email"
          type="email"
          autoComplete="off"
          onChange={() => emailError && setEmailError('')}
        />
      </Field>
      <FieldRow>
        <Field label="First name">
          <Input name="first_name" maxLength={120} autoComplete="off" />
        </Field>
        <Field label="Last name">
          <Input name="last_name" maxLength={120} autoComplete="off" />
        </Field>
      </FieldRow>
      {lists.length > 0 && (
        <Field label="Add to a list">
          <Select name="list" defaultValue={listId || noList}>
            <SelectItem value={noList}>No list</SelectItem>
            {lists.map(({ id, name }) => (
              <SelectItem key={id} value={id}>
                {name}
              </SelectItem>
            ))}
          </Select>
        </Field>
      )}
    </FormDialog>
  );
}
