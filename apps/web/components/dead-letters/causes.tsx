'use client';
import { useQueryClient } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react';
import { useState } from 'react';
import { api, useApi } from '../../lib/api';
import { Badge } from '../ds/badge';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { TableNumber, TableTitle } from '../ds/data-table';
import { ConfirmDialog } from '../ds/dialog';
import { formatNumber } from '../ds/motion';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import { TableCard } from '../monitoring/table-card';
import { When } from '../sending-parts';
import { explainCause, kindOf, type Cause, type Failure } from './data';

export const useCauses = () => useApi<{ data: Cause[] }>('dead-letters/causes', 15000);

export type Again = { kind: string; cause: string } | { items: Pick<Failure, 'kind' | 'id'>[] };
const mostAtOnce = 500;
const things = (count: number) => `${formatNumber(count)} ${count === 1 ? 'thing' : 'things'}`;

export function useRetry() {
  const client = useQueryClient();
  return async (body: Again) => {
    let queued = 0;
    let skipped = 0;
    let more = true;
    while (more) {
      const part = await api<{ queued: number; skipped: number }>(
        'dead-letters/redrive',
        'POST',
        body,
      );
      queued += part.queued;
      skipped += part.skipped;
      more = part.queued === mostAtOnce;
    }
    await client.invalidateQueries({ queryKey: ['api'] });
    const left = skipped ? ` ${things(skipped)} could not be tried again now.` : '';
    if (queued) toast.success(`Trying ${things(queued)} again.${left}`);
    else toast(left.trim() || 'There was nothing left to try again');
  };
}

export function RetryCause({ cause }: { cause: Cause }) {
  const [asking, setAsking] = useState(false);
  const retry = useRetry();
  const label =
    cause.redrivable === 1 ? 'Try again' : `Try all ${formatNumber(cause.redrivable)} again`;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        leading={<RotateCw size={16} />}
        onClick={() => setAsking(true)}
      >
        {label}
      </Button>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<RotateCw size={18} aria-hidden="true" />}
        title={`${label}?`}
        description={`${kindOf(cause.kind).again} If the cause is still there, they fail again and come back here.`}
        confirmLabel={label}
        confirmVariant="primary"
        onConfirm={() => retry({ kind: cause.kind, cause: cause.cause })}
      />
    </>
  );
}

export function CauseAdvice({ cause, writable }: { cause: Cause; writable: boolean }) {
  const { title, fix, link } = explainCause(cause);
  return (
    <Banner
      tone="amber"
      title={title}
      data-tour="dead-letters-advice"
      action={writable && cause.redrivable > 0 ? <RetryCause cause={cause} /> : undefined}
    >
      {fix} {link && <TextLink href={link.href}>{link.label}</TextLink>}
    </Banner>
  );
}

export function CausesCard({
  query,
  onOpen,
}: {
  query: ReturnType<typeof useCauses>;
  onOpen: (cause: Cause) => void;
}) {
  return (
    <TableCard<Cause>
      id="causes"
      tour="dead-letters-causes"
      title="What went wrong"
      note="Failures with the same reason, together. Open one to see what to do."
      query={query}
      rows={query.data?.data ?? []}
      rowId={({ kind, cause }) => `${kind}/${cause}`}
      rowName={(cause) => explainCause(cause).title}
      onRowOpen={onOpen}
      noun="causes"
      lines={2}
      empty={{ title: 'Nothing has failed', text: 'There is no failed work to group.' }}
      columns={[
        {
          id: 'cause',
          header: 'Cause',
          cell: (cause) => (
            <TableTitle
              title={explainCause(cause).title}
              detail={
                <span title={cause.error ?? undefined}>{cause.error ?? 'No reason recorded'}</span>
              }
            />
          ),
        },
        {
          id: 'kind',
          header: 'What failed',
          kind: 'pill',
          width: 176,
          cell: ({ kind }) => <Badge>{kindOf(kind).many}</Badge>,
        },
        {
          id: 'count',
          header: 'Failed',
          kind: 'number',
          width: 88,
          cell: ({ count }) => <TableNumber value={count} />,
        },
        {
          id: 'last',
          header: 'Last',
          width: 144,
          cell: ({ last_at }) => <When at={last_at} />,
        },
      ]}
    />
  );
}
