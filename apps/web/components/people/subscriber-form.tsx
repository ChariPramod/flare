'use client';

import { useState } from 'react';
import { api, pretty } from '../../lib/api';
import type { ApiCall } from '../../lib/request-code';
import {
  batchSize,
  readSubscribers,
  subscriberColumns,
  type SubscriberRows,
} from '../../lib/subscriber-rows';
import { FormDialog, people } from '../audience-parts';
import { Banner } from '../ds/banner';
import { Dropzone } from '../ds/dropzone';
import { FieldRow } from '../ds/form-layout';
import { Field, Input } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import { toast } from '../ds/toast';
import { FormCode } from './form-code';
import styles from './people.module.css';
import { personChange, personFields, readObject, type Person, type PersonField } from './person';
import { RefusedRows, type Refused } from './refused-rows';
import { usePeopleReload } from './use-people-reload';

const readForm = (form: FormData) => {
  const read = (name: string) => String(form.get(name) ?? '').trim();
  const values = Object.fromEntries(personFields.map((name) => [name, read(name)]));
  return {
    read,
    values,
    given: Object.fromEntries(Object.entries(values).filter(([, value]) => value)),
  };
};

const batchCall = (subscribers: object[]): ApiCall => ({
  method: 'POST',
  path: '/subscribers/batch',
  body: { subscribers },
  idempotent: true,
});

function profileCall(form: FormData, subscriber?: Person): ApiCall {
  const { read, values, given } = readForm(form);
  if (!subscriber)
    return batchCall([{ subscriber_id: read('subscriber_id') || 'user_123', ...given }]);
  const change = personChange(subscriber, values, readObject(read('data')) ?? subscriber.data);
  return {
    method: 'PATCH',
    path: `/subscribers/${encodeURIComponent(subscriber.subscriber_id)}`,
    body: Object.keys(change).length ? change : given,
  };
}

const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function SubscriberDialog({
  open,
  close,
  subscriber,
  done,
}: {
  open: boolean;
  close: () => void;
  subscriber?: Person;
  done?: (id: string) => void;
}) {
  const reload = usePeopleReload();
  const [problems, setProblems] = useState<{ id?: string; email?: string; data?: string }>({});
  const text = (
    label: string,
    name: PersonField,
    extra: React.ComponentProps<typeof Input> & { help?: string } = {},
  ) => {
    const { help, ...input } = extra;
    return (
      <Field label={label} optional help={help} error={name === 'email' && problems.email}>
        <Input name={name} autoComplete="off" defaultValue={subscriber?.[name] ?? ''} {...input} />
      </Field>
    );
  };
  return (
    <FormDialog
      open={open}
      onClose={() => {
        setProblems({});
        close();
      }}
      title={subscriber ? 'Edit profile' : 'Add subscriber'}
      description={
        subscriber
          ? 'Workflows use the new values from their next step on.'
          : 'Use the same stable ID your product uses. An ID you already have gets the new values.'
      }
      submitLabel={subscriber ? 'Save profile' : 'Add subscriber'}
      submit={(form) => {
        const { read, values, given } = readForm(form);
        const id = subscriber?.subscriber_id ?? read('subscriber_id');
        const data = subscriber ? readObject(read('data')) : {};
        const found = {
          id: id ? undefined : 'Enter an ID.',
          email:
            values.email && !looksLikeEmail.test(values.email)
              ? 'This does not look like an email address. For example: ada@example.com'
              : undefined,
          data: data ? undefined : 'Write a JSON object, for example {"plan": "pro"}.',
        };
        setProblems(found);
        if (found.id || found.email || !data) return;
        return (async () => {
          if (subscriber) {
            const change = personChange(subscriber, values, data);
            if (!Object.keys(change).length) return;
            await api(`platform/subscribers/${encodeURIComponent(id)}`, 'PATCH', change);
          } else {
            const answer = await api<BatchAnswer>(
              'platform/subscribers/batch',
              'POST',
              { subscribers: [{ subscriber_id: id, ...given }] },
              crypto.randomUUID(),
            );
            const refused = answer.data[0]?.error;
            if (refused) throw new Error(refused.message);
          }
          await reload();
          toast.success(subscriber ? 'Profile saved' : 'Subscriber added');
          done?.(id);
        })();
      }}
    >
      {!subscriber && (
        <Field label="Subscriber ID" error={problems.id}>
          <Input name="subscriber_id" mono autoComplete="off" placeholder="user_123" />
        </Field>
      )}
      <FieldRow>
        {text('First name', 'first_name')}
        {text('Last name', 'last_name')}
      </FieldRow>
      {text('Email address', 'email', {
        type: 'email',
        help: 'Email steps skip people who have none.',
      })}
      {text('Phone number', 'phone', { type: 'tel', placeholder: '+225 07 00 00 00 00' })}
      <FieldRow>
        {text('Language', 'locale', { placeholder: 'en_US' })}
        {text('Time zone', 'timezone', { placeholder: 'Africa/Abidjan' })}
      </FieldRow>
      {subscriber && (
        <Field
          label="Custom data"
          optional
          error={problems.data}
          help="A JSON object. Steps read it as subscriber.data."
        >
          <Textarea
            name="data"
            className={styles.rows}
            rows={5}
            spellCheck={false}
            placeholder='{"plan": "pro"}'
            defaultValue={Object.keys(subscriber.data).length ? pretty(subscriber.data) : ''}
          />
        </Field>
      )}
      <FormCode
        call={(form) => profileCall(form, subscriber)}
        note={
          subscriber
            ? 'Only what you send changes. Send null to clear a value.'
            : `One request takes up to ${batchSize} people, so this also works for all of them at once.`
        }
      />
    </FormDialog>
  );
}

type BatchAnswer = {
  data: {
    index: number;
    subscriber_id: string | null;
    status: 'created' | 'updated' | 'failed';
    error?: { message: string } | null;
  }[];
};

export function AddManyDialog({ open, close }: { open: boolean; close: () => void }) {
  const reload = usePeopleReload();
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState('');
  const [refused, setRefused] = useState<Refused[]>([]);
  const parsed: SubscriberRows | undefined = text.trim() ? readSubscribers(text) : undefined;
  const change = (next: string) => {
    setText(next);
    setProblem('');
    setRefused([]);
  };
  return (
    <FormDialog
      open={open}
      onClose={() => {
        change('');
        setFile(null);
        close();
      }}
      title="Add many subscribers"
      description="Paste rows from a spreadsheet, or choose a CSV file. The first line names the columns. For an ID you already have, only the values in its row change."
      submitLabel={parsed?.rows.length ? `Add ${people(parsed.rows.length)}` : 'Add people'}
      submit={() => {
        const found = parsed ? parsed.problem : 'Paste some rows or choose a file first.';
        setProblem(found ?? '');
        if (found) return;
        return (async () => {
          const rows = parsed!.rows;
          const failed: Refused[] = [];
          for (let start = 0; start < rows.length; start += batchSize) {
            const answer = await api<BatchAnswer>(
              'platform/subscribers/batch',
              'POST',
              { subscribers: rows.slice(start, start + batchSize) },
              crypto.randomUUID(),
            );
            for (const row of answer.data)
              if (row.status === 'failed')
                failed.push({
                  place: `Line ${start + row.index + 2}`,
                  id: row.subscriber_id ?? '',
                  message: row.error?.message ?? 'This row was refused.',
                });
          }
          await reload();
          setRefused(failed);
          const saved = rows.length - failed.length;
          if (saved) toast.success(`${people(saved)} saved`);
          if (failed.length)
            throw new Error(
              `${people(saved)} saved, ${failed.length.toLocaleString('en')} not. Correct the rows below and add them again.`,
            );
        })();
      }}
    >
      <Field label="Rows" error={problem} help={`Columns: ${subscriberColumns.join(', ')}`}>
        <Textarea
          className={styles.rows}
          rows={5}
          spellCheck={false}
          placeholder={'subscriber_id,email,first_name\nuser_123,ada@example.com,Ada'}
          value={text}
          onChange={(event) => change(event.target.value)}
        />
      </Field>
      <Dropzone
        file={file}
        title="Or drop a CSV file here"
        onFileChange={(next) => {
          setFile(next);
          if (next) void next.text().then(change, () => setProblem('The file could not be read.'));
          else change('');
        }}
      />
      {parsed && !parsed.problem && parsed.ignored.length > 0 && (
        <Banner tone="amber" title="Some columns are left out">
          {parsed.ignored.join(', ')}
        </Banner>
      )}
      <RefusedRows rows={refused} />
      <FormCode
        call={() =>
          batchCall(
            parsed?.rows.length
              ? parsed.rows.slice(0, 2)
              : [
                  { subscriber_id: 'user_123', email: 'ada@example.com', first_name: 'Ada' },
                  { subscriber_id: 'user_124', email: 'kofi@example.com', first_name: 'Kofi' },
                ],
          )
        }
        note={`Send up to ${batchSize} people in one request. The answer has one line per person, with the reason when one is refused.`}
      />
    </FormDialog>
  );
}
