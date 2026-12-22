'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useApi, type Workflow } from '../../lib/api';
import { base, localeName } from '../content-names';
import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ds/dialog';
import { Select, SelectItem } from '../ds/select';
import { Skeleton } from '../ds/skeleton';
import { Field, Input } from '../ds/text-field';
import { EmailFrame, lockedEmail, PlainText, ProblemBanner } from '../sending-parts';
import { compile } from './compiled';
import styles from './step-form.module.css';
import { isMessage, kindName } from './steps';

export function ContentPreview({
  workflow,
  index,
  locale: startLocale = base,
  title = 'Content preview',
  description = 'Values stay as names here. Simulate the workflow to see them filled in for one person.',
  onClose,
}: {
  workflow: Workflow;
  index?: number;
  locale?: string;
  title?: string;
  description?: string;
  onClose: () => void;
}) {
  const messages = workflow.steps.filter(({ type }) => isMessage(type));
  const [locale, setLocale] = useState(startLocale);
  const [chosen, setChosen] = useState(
    () => (index === undefined ? messages[0] : workflow.steps[index])?.stepId ?? '',
  );
  const languages = useApi<{ locale: string }[]>(
    `translations/${encodeURIComponent(workflow.workflowId)}`,
  );
  const locales = [...new Set([base, ...(languages.data ?? []).map((row) => row.locale)])];
  const query = useQuery({
    queryKey: ['content-preview', workflow, locale],
    queryFn: () => compile(workflow, locale),
    enabled: Boolean(locale.trim()),
    placeholderData: (before) => before,
    retry: false,
  });
  const step = query.data?.steps.find(({ stepId }) => stepId === chosen);
  const body = String(step?.controlValues.body ?? '');
  const subject = step?.controlValues.subject ?? step?.controlValues.title;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="wide">
        <DialogHeader title={title} description={description} />
        <DialogBody>
          <div className={styles.fields}>
            <div className={styles.choices}>
              {index === undefined && messages.length > 1 && (
                <Field label="Step">
                  <Select value={chosen} onValueChange={setChosen}>
                    {messages.map(({ stepId, name, type }) => (
                      <SelectItem key={stepId} value={stepId} hint={kindName(type)}>
                        {name}
                      </SelectItem>
                    ))}
                  </Select>
                </Field>
              )}
              <Field label="Preview locale" help="Shows your translations for this language.">
                {locales.length > 1 && locales.includes(locale) ? (
                  <Select value={locale} onValueChange={setLocale}>
                    {locales.map((name) => (
                      <SelectItem key={name} value={name} hint={name}>
                        {localeName(name)}
                      </SelectItem>
                    ))}
                  </Select>
                ) : (
                  <Input
                    value={locale}
                    spellCheck={false}
                    autoCapitalize="none"
                    onChange={(event) => setLocale(event.target.value)}
                  />
                )}
              </Field>
            </div>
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
