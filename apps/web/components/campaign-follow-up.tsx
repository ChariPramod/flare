'use client';

import { MailX, MousePointerClick } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, useApi } from '../lib/api';
import type { Statistics } from '../lib/campaign-report';
import type { FollowUpWhen, RootCampaign } from '../lib/campaign-root';
import styles from './campaign-detail.module.css';
import { people, useCampaignReload, type Campaign } from './campaign-model';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { ChoiceCard, ChoiceCards } from './ds/choice-card';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { Field, Input } from './ds/text-field';
import { TextLink } from './ds/text-link';

export const missedText: Record<FollowUpWhen, string> = {
  not_opened: 'people who did not open the first one',
  not_clicked: 'people who did not click in the first one',
};

export function FollowUpOf({ broadcast_id, when }: { broadcast_id: string; when: FollowUpWhen }) {
  const { data } = useApi<RootCampaign>(`platform/broadcasts/${broadcast_id}`);
  return (
    <>
      <TextLink href={`/broadcasts/${broadcast_id}`}>
        {data?.name ?? 'An earlier campaign'}
      </TextLink>
      , for {missedText[when]}
    </>
  );
}

export function FollowUp({ campaign, close }: { campaign: Campaign; close: () => void }) {
  const { data } = useApi<Statistics>(`platform/broadcasts/${campaign.id}/statistics`);
  const [when, setWhen] = useState<FollowUpWhen>('not_opened');
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const router = useRouter();
  const reload = useCampaignReload();
  const upTo = (count: number) => `Up to ${people(Math.max(0, count))}`;
  const create = async () => {
    setBusy(true);
    setError('');
    try {
      const { id } = await api<{ id: string }>(
        `platform/broadcasts/${campaign.id}/follow-up`,
        'POST',
        { when, ...(subject.trim() && { subject: subject.trim() }) },
      );
      void reload();
      router.push(`/broadcasts/${id}?edit=1`);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent>
        <DialogHeader
          title="Write a follow-up"
          description="You get a draft with the same email, for people who missed it the first time. Nothing is sent until you confirm."
        />
        <form
          noValidate
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void create();
          }}
        >
          <DialogBody>
            <div className={styles.stack}>
              <ChoiceCards
                label="Who gets the follow-up"
                value={when}
                onValueChange={(next) => setWhen(next as FollowUpWhen)}
              >
                <ChoiceCard
                  value="not_opened"
                  icon={<MailX />}
                  title="Did not open it"
                  description={
                    data ? upTo(data.delivered - data.opened) : 'Got it but never opened it'
                  }
                />
                <ChoiceCard
                  value="not_clicked"
                  icon={<MousePointerClick />}
                  title="Did not click"
                  description={
                    data ? upTo(data.delivered - data.clicked) : 'Got it but never clicked a link'
                  }
                />
              </ChoiceCards>
              <Field
                label="New subject"
                optional
                help="A different subject often works better. Leave it empty to keep the same one."
              >
                <Input
                  maxLength={500}
                  autoComplete="off"
                  value={subject}
                  onChange={(event) => setSubject(event.target.value)}
                />
              </Field>
              <p className={styles.quiet}>
                Anyone who opens or clicks in the meantime, unsubscribes or marks it as spam is left
                out.
              </p>
              {error && <Banner tone="red">{error}</Banner>}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>
                Not now
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={busy}>
              Create the draft
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
