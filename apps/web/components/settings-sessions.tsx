'use client';
import { Monitor, Smartphone, SquareTerminal } from 'lucide-react';
import { useState } from 'react';
import { api, useApi } from '../lib/api';
import { Badge } from './ds/badge';
import { Button } from './ds/button';
import { DataListItem } from './ds/data-list';
import { ConfirmDialog } from './ds/dialog';
import { SectionCard } from './ds/page-layout';
import { SkeletonRow, SkeletonSwap } from './ds/skeleton';
import { toast } from './ds/toast';
import { ProblemBanner, When } from './sending-parts';
import { deviceOf } from './settings-devices';
import styles from './settings.module.css';

type SignedIn = {
  id: string;
  current: boolean;
  created_at: string;
  created_ip: string | null;
  user_agent: string | null;
  last_used_at: string | null;
  last_used_ip: string | null;
};
const usual = 4;
const most = 100;
const icons = { computer: Monitor, phone: Smartphone, program: SquareTerminal };
const lastSeen = ({ last_used_at, created_at }: SignedIn) => last_used_at ?? created_at;

export function Sessions() {
  const query = useApi<{ has_more: boolean; data: SignedIn[] }>(`platform/sessions?limit=${most}`);
  const [everyone, setEveryone] = useState(false);
  const [asking, setAsking] = useState(false);
  const [ending, setEnding] = useState<string>();
  const [problem, setProblem] = useState<unknown>();
  const rows = (query.data?.data ?? []).toSorted(
    (a, b) =>
      Number(b.current) - Number(a.current) || Date.parse(lastSeen(b)) - Date.parse(lastSeen(a)),
  );
  const shown = everyone ? rows : rows.slice(0, usual);
  const end = async (id: string) => {
    setEnding(id);
    setProblem(undefined);
    try {
      await api(`platform/sessions/${id}`, 'DELETE');
      await query.refetch();
      toast.success('Device signed out');
    } catch (error) {
      setProblem(error);
    } finally {
      setEnding(undefined);
    }
  };
  return (
    <SectionCard
      id="sessions"
      role="region"
      aria-label="Where you are signed in"
      title="Where you are signed in"
      description="With the time each device was last active. Sign out one you do not know, then change your password."
      className={styles.anchor}
      flush
      action={
        rows.length > 1 && (
          <Button size="sm" variant="outline" onClick={() => setAsking(true)}>
            Sign out all others
          </Button>
        )
      }
    >
      <SkeletonSwap
        loading={query.isPending}
        label="Loading your devices"
        skeleton={
          <div className={styles.inset}>
            <SkeletonRow columns={2} />
            <SkeletonRow columns={2} />
          </div>
        }
      >
        {Boolean(problem || query.error) && (
          <div className={styles.inset}>
            <ProblemBanner title="The device was not signed out" error={problem} />
            <ProblemBanner
              title="Your devices could not be loaded"
              error={query.error}
              busy={query.isFetching}
              onRetry={() => void query.refetch()}
            />
          </div>
        )}
        <ul className={styles.devices}>
          {shown.map((row) => {
            const device = deviceOf(row.user_agent);
            const Icon = icons[device.kind];
            const address = row.last_used_ip ?? row.created_ip;
            return (
              <DataListItem
                key={row.id}
                leading={<Icon aria-hidden="true" />}
                title={device.name}
                badge={row.current && <Badge tone="sage">This device</Badge>}
                detail={
                  <>
                    {row.current ? 'Active now' : <When at={lastSeen(row)} />}
                    {address && ` · ${address}`}
                  </>
                }
                action={
                  !row.current && (
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={`Sign out ${device.name}`}
                      loading={ending === row.id}
                      disabled={Boolean(ending) && ending !== row.id}
                      onClick={() => void end(row.id)}
                    >
                      Sign out
                    </Button>
                  )
                }
              />
            );
          })}
        </ul>
        {rows.length > shown.length && (
          <div className={styles.all}>
            <Button size="sm" variant="ghost" onClick={() => setEveryone(true)}>
              {`Show all ${rows.length}${query.data?.has_more ? '+' : ''}`}
            </Button>
          </div>
        )}
      </SkeletonSwap>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<Monitor size={18} aria-hidden="true" />}
        title="Sign out all other devices?"
        description="You stay signed in here. Everywhere else, you need your password again."
        confirmLabel="Sign out all others"
        onConfirm={async () => {
          const { revoked } = await api<{ revoked: number }>(
            'platform/sessions/revoke-others',
            'POST',
            {},
          );
          await query.refetch();
          toast.success(
            revoked === 1 ? '1 other device signed out' : `${revoked} other devices signed out`,
          );
        }}
      />
    </SectionCard>
  );
}
