'use client';

import { useState } from 'react';
import { useApi } from '../lib/api';
import type { Campaign, Content } from './campaign-model';
import { CampaignPreviewPanel } from './campaign-studio';
import styles from './campaign-studio.module.css';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { useDelayed } from './ds/delayed';
import { Dialog, DialogBody, DialogContent, DialogHeader } from './ds/dialog';
import { Segment, Segmented } from './ds/segmented';
import { Skeleton } from './ds/skeleton';
import { fillFields } from './email-builder/render';

const samplePerson = {
  first_name: 'Alex',
  last_name: 'Morgan',
  email: 'alex@example.test',
  FLARE_UNSUBSCRIBE_URL: 'https://example.test/preferences/preview',
};

export function CampaignEmailView({
  campaign,
  close,
}: {
  campaign: Pick<Campaign, 'status' | 'template_id' | 'template_version' | 'variants'>;
  close: () => void;
}) {
  const query = useApi<Content>(
    `templates/${campaign.template_id}?version=${campaign.template_version}`,
  );
  const waiting = useDelayed(query.isPending);
  const [shown, setShown] = useState('0');
  const versions = campaign.variants ?? [];
  const version = versions[Number(shown)];
  const body = version?.html
    ? { html: version.html, text: version.text }
    : { html: query.data?.html ?? '', text: query.data?.text_body };
  const values = {
    ...Object.fromEntries(
      Object.entries(query.data?.variables ?? {}).map(([name, value]) => [
        name,
        String(value ?? ''),
      ]),
    ),
    ...samplePerson,
  };
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent size="wide">
        <DialogHeader
          title="Campaign email"
          description={
            campaign.status === 'draft'
              ? 'This is the saved email. Close this and choose Edit draft to change it.'
              : 'This is the email of this campaign. It can no longer be changed.'
          }
        />
        <DialogBody>
          <div className={styles.stack}>
            {query.error && (
              <Banner
                tone="red"
                action={
                  <Button size="sm" onClick={() => void query.refetch()}>
                    Try again
                  </Button>
                }
              >
                {query.error.message}
              </Banner>
            )}
            {versions.length > 0 && (
              <Segmented label="Version" value={shown} onValueChange={setShown}>
                {versions.map((item, index) => (
                  <Segment key={item.name} value={String(index)}>
                    Version {item.name}
                  </Segment>
                ))}
              </Segmented>
            )}
            {waiting && <Skeleton height={420} />}
            {query.data && !waiting && (
              <CampaignPreviewPanel
                preview={{
                  subject: fillFields(version?.subject ?? query.data.subject, values, false),
                  html: fillFields(body.html, values, true),
                  text: body.text ? fillFields(body.text, values, false) : null,
                }}
              />
            )}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
