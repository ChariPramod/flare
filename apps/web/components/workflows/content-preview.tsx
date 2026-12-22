'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, type Workflow } from '../../lib/api';
import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ds/dialog';
import { Skeleton } from '../ds/skeleton';
import { Field, Input } from '../ds/text-field';
import { EmailFrame, lockedEmail, PlainText, ProblemBanner } from '../sending-parts';
import styles from './step-form.module.css';

const slot = /{{payload\.__flare_i18n\.([a-z0-9_]+)}}/g;

async function compile(workflow: Workflow, locale: string) {
  const { definition, resolved } = await api<{
    definition: Workflow;
    resolved: Record<string, string>;
  }>('content/preview', 'POST', { workflow, locale });
  return JSON.parse(
    JSON.stringify(definition).replace(slot, (_, key: string) =>
      JSON.stringify(resolved[key] ?? '').slice(1, -1),
    ),
  ) as Workflow;
}

export function ContentPreview({
  workflow,
  index,
  onClose,
}: {
  workflow: Workflow;
  index: number;
  onClose: () => void;
}) {
  const [locale, setLocale] = useState('en_US');
  const query = useQuery({
    queryKey: ['content-preview', workflow, locale],
    queryFn: () => compile(workflow, locale),
    enabled: Boolean(locale.trim()),
    placeholderData: (before) => before,
    retry: false,
  });
  const step = query.data?.steps[index];
  const body = String(step?.controlValues.body ?? '');
  const subject = step?.controlValues.subject ?? step?.controlValues.title;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="wide">
        <DialogHeader
          title="Content preview"
          description="Values stay as names here. Simulate the workflow to see them filled in for one person."
        />
        <DialogBody>
          <div className={styles.fields}>
            <Field label="Preview locale" help="Shows your translations for this language.">
              <Input
                value={locale}
                spellCheck={false}
                autoCapitalize="none"
                onChange={(event) => setLocale(event.target.value)}
              />
            </Field>
            <ProblemBanner title="The preview did not work" error={query.error} />
            {step ? (
              <>
                {typeof subject === 'string' && subject && (
                  <p className={styles.subject}>{subject}</p>
                )}
                {step.type === 'email' ? (
                  <EmailFrame title="Step preview" document={lockedEmail(body)} />
                ) : (
                  <PlainText>{body}</PlainText>
                )}
              </>
            ) : (
              query.isPending && <Skeleton width="100%" height={240} />
            )}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
