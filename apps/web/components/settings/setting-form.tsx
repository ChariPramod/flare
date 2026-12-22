'use client';
import { useState, type ReactNode } from 'react';
import { useAction } from '../../lib/api';
import { ApiRequestButton } from '../api-request';
import { Button } from '../ds/button';
import { ConfirmDialog } from '../ds/dialog';
import { SectionCard } from '../ds/page-layout';
import { useEditorDraft } from '../drafts';
import { ProblemBanner, ReadOnly } from '../sending-parts';
import styles from './settings-parts.module.css';
import {
  changesBetween,
  errorsByField,
  viewerReason,
  type EnvironmentSettings,
  type WritableSettings,
} from './use-settings';

export type Question = {
  title: string;
  description: ReactNode;
  confirm: string;
  danger?: boolean;
  icon: ReactNode;
};
type Errors<T> = Partial<Record<keyof T, string>>;

export function SettingForm<T extends Partial<WritableSettings>>({
  id,
  title,
  description,
  status,
  saved,
  locked,
  done,
  saveLabel = 'Save',
  prepare = (value) => value,
  check,
  ask,
  tour,
  children,
}: {
  id: string;
  title: string;
  description?: ReactNode;
  status?: ReactNode;
  saved: T;
  locked: boolean;
  done: string;
  saveLabel?: string;
  prepare?: (value: T) => T;
  check?: (value: T) => Errors<T>;
  ask?: (next: T) => Question | undefined;
  tour?: string;
  children: (form: {
    value: T;
    set: (change: Partial<T>) => void;
    errors: Errors<T>;
    locked: boolean;
  }) => ReactNode;
}) {
  const save = useAction<EnvironmentSettings>('platform/settings', 'PATCH', false, {
    successMessage: done,
  });
  const draft = useEditorDraft<T>(`settings:${id}`, saved);
  const [mistakes, setMistakes] = useState<Errors<T>>({});
  const [question, setQuestion] = useState<Question>();
  const [asking, setAsking] = useState(false);
  const value = draft.value ?? saved;
  const ready = prepare(value);
  const changes = changesBetween(saved, ready);
  const changed = Object.keys(changes).length > 0;
  const keys = Object.keys(saved) as (keyof T & string)[];
  const refused = errorsByField(save.error, keys);
  const send = async () => {
    const finish = draft.startSaving();
    try {
      await save.mutateAsync(changes);
      draft.saved(value, ready);
    } finally {
      finish();
    }
  };
  const submit = () => {
    const found = check?.(ready) ?? {};
    setMistakes(found);
    if (Object.keys(found).length || save.isPending) return;
    const next = ask?.(ready);
    if (next) {
      setQuestion(next);
      setAsking(true);
    } else void send().catch(() => undefined);
  };
  return (
    <SectionCard
      id={id}
      role="region"
      aria-label={title}
      title={title}
      description={description}
      action={status}
      data-tour={tour}
    >
      <form
        noValidate
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {children({
          value,
          locked: locked || save.isPending,
          errors: { ...refused.fields, ...mistakes },
          set: (change) => {
            setMistakes({});
            save.reset();
            draft.setValue((now) => ({ ...now, ...change }));
          },
        })}
        <ProblemBanner title="This was not saved" error={refused.rest} />
        <div className={styles.foot}>
          <div className={styles.note}>{locked && <ReadOnly>{viewerReason}</ReadOnly>}</div>
          <div className={styles.buttons}>
            <ApiRequestButton
              title={`${title} with the API`}
              call={{ method: 'PATCH', path: '/settings', body: changed ? changes : ready }}
            />
            {!locked && changed && (
              <Button
                variant="outline"
                disabled={save.isPending}
                onClick={() => {
                  setMistakes({});
                  save.reset();
                  draft.discard();
                }}
              >
                Undo
              </Button>
            )}
            {!locked && (
              <Button
                type="submit"
                variant={changed ? 'primary' : 'outline'}
                disabled={!changed}
                loading={save.isPending}
              >
                {saveLabel}
              </Button>
            )}
          </div>
        </div>
      </form>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={question?.icon}
        title={question?.title ?? ''}
        description={question?.description ?? ''}
        confirmLabel={question?.confirm ?? 'Confirm'}
        cancelLabel="Keep it as it is"
        confirmVariant={question?.danger ? 'danger' : 'primary'}
        onConfirm={() =>
          send().catch((error: unknown) => {
            if (errorsByField(error, keys).rest) throw error;
          })
        }
      />
    </SectionCard>
  );
}
