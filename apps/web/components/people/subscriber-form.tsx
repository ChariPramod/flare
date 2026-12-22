'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../lib/api';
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
import styles from './people.module.css';

export type Profile = {
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  avatar?: string | null;
  locale?: string | null;
  timezone?: string | null;
  data?: Record<string, unknown>;
};
export type Subscriber = {
  id: string;
  subscriber_id: string;
  profile: Profile;
  created_at: string;
};
export const subscriberName = ({ subscriber_id, profile }: Subscriber) =>
  [profile.firstName, profile.lastName].filter(Boolean).join(' ') || subscriber_id;
export const subscriberHref = (id: string) => `/subscribers/${encodeURIComponent(id)}`;

const looksLikeEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function useReload() {
  const client = useQueryClient();
  return () =>
    client.invalidateQueries({
      predicate: ({ queryKey: [kind, path] }) =>
        kind === 'api' && typeof path === 'string' && path.startsWith('subscribers'),
    });
}

export function SubscriberDialog({
  open,
  close,
  subscriber,
  done,
}: {
  open: boolean;
  close: () => void;
  subscriber?: Subscriber;
  done?: (id: string) => void;
}) {
  const reload = useReload();
  const [problems, setProblems] = useState<{ id?: string; email?: string }>({});
  const profile = subscriber?.profile ?? {};
  const text = (
    label: string,
    name: keyof Omit<Profile, 'data'>,
    extra: React.ComponentProps<typeof Input> & { help?: string } = {},
  ) => {
    const { help, ...input } = extra;
    return (
      <Field label={label} optional help={help} error={name === 'email' && problems.email}>
        <Input name={name} autoComplete="off" defaultValue={profile[name] ?? ''} {...input} />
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
          : 'Use the same stable ID your product uses. An ID you already have gets the new profile.'
      }
      submitLabel={subscriber ? 'Save profile' : 'Add subscriber'}
      submit={(form) => {
        const values = Object.fromEntries(
          [...form].flatMap(([name, value]) => {
            const word = String(value).trim();
            return word ? [[name, word]] : [];
          }),
        );
        const id = subscriber?.subscriber_id ?? values.subscriberId;
        const found = {
          id: id ? undefined : 'Enter an ID.',
          email:
            values.email && !looksLikeEmail.test(values.email)
              ? 'This does not look like an email address. For example: ada@example.com'
              : undefined,
        };
        setProblems(found);
        if (found.id || found.email) return;
        return (async () => {
          await api('subscribers', 'POST', {
            ...(profile.avatar && { avatar: profile.avatar }),
            ...(profile.data && { data: profile.data }),
            ...values,
            subscriberId: id,
          });
          await reload();
          toast.success(subscriber ? 'Profile saved' : 'Subscriber added');
          done?.(id!);
        })();
      }}
    >
      {!subscriber && (
        <Field label="Subscriber ID" error={problems.id}>
          <Input name="subscriberId" mono autoComplete="off" placeholder="user_123" />
        </Field>
      )}
      <FieldRow>
        {text('First name', 'firstName')}
        {text('Last name', 'lastName')}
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
type Refused = { line: number; id: string; message: string };

export function AddManyDialog({ open, close }: { open: boolean; close: () => void }) {
  const reload = useReload();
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
      description="Paste rows from a spreadsheet, or choose a CSV file. The first line names the columns. An ID you already have gets the profile from its row."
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
                  line: start + row.index + 2,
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
      {refused.length > 0 && (
        <ul aria-label="Rows that were refused" className={styles.refused}>
          {refused.slice(0, 20).map(({ line, id, message }) => (
            <li key={line}>
              <strong>
                Line {line}
                {id && `, ${id}`}
              </strong>
              <span>{message}</span>
            </li>
          ))}
          {refused.length > 20 && <li>And {refused.length - 20} more.</li>}
        </ul>
      )}
    </FormDialog>
  );
}
