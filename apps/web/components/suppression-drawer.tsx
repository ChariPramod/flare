'use client';
import { Trash2 } from 'lucide-react';
import { date, isMissing, useApi } from '../lib/api';
import { suppressionReason, suppressionStory, type Suppression } from '../lib/suppressions';
import { Connections } from './connections';
import { Badge } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { DrawerBody, DrawerClose, DrawerFooter, DrawerHeader } from './ds/drawer';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { SkeletonSwap, SkeletonText } from './ds/skeleton';
import { TextLink } from './ds/text-link';
import type { EmailExtras } from './email-model';
import { ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

type Cause = Pick<EmailExtras, 'recipients'> & { subject: string; created_at: string };

function CausedBy({ row }: { row: Suppression }) {
  const cause = useApi<Cause>(`platform/emails/${row.source_id}`).data;
  const answer = cause?.recipients.find(({ address }) => address === row.email)?.error;
  return (
    <>
      <KeyValue label="Caused by">
        <TextLink href={`/emails/${row.source_id}`}>{cause?.subject || 'Open the email'}</TextLink>
      </KeyValue>
      {cause && <KeyValue label="Sent">{date(cause.created_at)}</KeyValue>}
      {answer && <KeyValue label="Server’s answer">{answer}</KeyValue>}
    </>
  );
}

function Facts({ row }: { row: Suppression }) {
  const { name, tone } = suppressionReason(row.reason);
  const { why, removing } = suppressionStory(row.reason);
  return (
    <div className={styles.fields}>
      <section className={styles.story}>
        <h3>Why it is blocked</h3>
        <p>{why}</p>
      </section>
      <KeyValueList>
        <KeyValue label="Reason">
          <Badge tone={tone}>{name}</Badge>
        </KeyValue>
        <KeyValue label="Added">{date(row.created_at)}</KeyValue>
        {row.source_id && <CausedBy row={row} />}
      </KeyValueList>
      <section className={styles.story}>
        <h3>If you remove it</h3>
        <p>
          {row.protected
            ? 'You cannot remove this one: the receiving side confirmed the problem. Ask your platform operator to review it.'
            : removing}
        </p>
      </section>
      <Connections kind="suppression" id={row.id} missing={{ contact: null, broadcast: null }} />
    </div>
  );
}

export function SuppressionFace({
  address,
  writable,
  onRemove,
}: {
  address: string;
  writable: boolean;
  onRemove: (row: Suppression) => void;
}) {
  const query = useApi<Suppression>(`platform/suppressions/${encodeURIComponent(address)}`);
  const row = query.data;
  return (
    <>
      <DrawerHeader
        title={row?.email ?? address}
        description={
          row
            ? 'Flare sends nothing to this address, from any domain or environment.'
            : 'Whether Flare sends to this address, and why.'
        }
      />
      <DrawerBody>
        <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={8} />}>
          {row ? (
            <Facts row={row} />
          ) : isMissing(query.error) ? (
            <Banner tone="sage" title="This address is not blocked">
              Flare sends to it as usual. It may have been removed from the list.
            </Banner>
          ) : (
            <ProblemBanner title="This address could not be read" error={query.error} />
          )}
        </SkeletonSwap>
      </DrawerBody>
      <DrawerFooter>
        <DrawerClose asChild>
          <Button variant="outline">Close</Button>
        </DrawerClose>
        {row && writable && !row.protected && (
          <Button
            variant="outline"
            leading={<Trash2 size={16} aria-hidden="true" />}
            onClick={() => onRemove(row)}
          >
            Remove suppression
          </Button>
        )}
      </DrawerFooter>
    </>
  );
}
