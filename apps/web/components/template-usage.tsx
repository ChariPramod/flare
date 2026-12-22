'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, useApi } from '../lib/api';
import { hrefOf } from '../lib/connections';
import { Failure, useReload, Waiting } from './content-parts';
import { StatusPill, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from './ds/drawer';
import { SkeletonText } from './ds/skeleton';
import { TextLink } from './ds/text-link';
import { toast } from './ds/toast';
import { localDay } from './monitoring/data';
import { words } from './save-dock';
import styles from './template-usage.module.css';

type Used = { id: string; name: string; status: string; version: number | null };
type Usage = {
  campaigns: Used[];
  automations: Used[];
  workflows: Used[];
  last_30_days: { sent: number; delivered: number; opened: number; clicked: number };
};
type Named = { id: string; name: string };

const kinds = [
  { key: 'campaigns', title: 'Campaigns', place: 'broadcasts' },
  { key: 'automations', title: 'Automations', place: 'automations' },
  { key: 'workflows', title: 'Workflows', place: 'workflows' },
] as const;
const states: Record<string, { label: string; tone: Tone; stops?: boolean }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'blue', stops: true },
  queued: { label: 'Sending', tone: 'blue', stops: true },
  waiting: { label: 'Waiting', tone: 'amber', stops: true },
  sent: { label: 'Sent', tone: 'sage' },
  canceled: { label: 'Cancelled', tone: 'neutral' },
  enabled: { label: 'On', tone: 'sage', stops: true },
  draining: { label: 'Finishing', tone: 'amber', stops: true },
  disabled: { label: 'Off', tone: 'neutral' },
  active: { label: 'Active', tone: 'sage', stops: true },
  inactive: { label: 'Off', tone: 'neutral' },
};
const stops = ({ status }: Used) => Boolean(states[status]?.stops);
const useUsage = (id: string) => useApi<Usage>(`platform/templates/${id}/usage`);

function Results({
  id,
  data: { sent, delivered, opened, clicked },
}: {
  id: string;
  data: Usage['last_30_days'];
}) {
  if (!sent) return <p className={styles.note}>It sent no email in the last 30 days.</p>;
  const share = (value: number) => `${Math.round((value / sent) * 100)}%`;
  const figures = [
    { label: 'Sent', step: 'sent', value: sent },
    ...(delivered
      ? [{ label: 'Delivered', step: 'delivered', value: delivered, part: share(delivered) }]
      : []),
    { label: 'Opened', step: 'opened', value: opened, part: share(opened) },
    { label: 'Clicked', step: 'clicked', value: clicked, part: share(clicked) },
  ];
  const from = new Date();
  from.setDate(from.getDate() - 30);
  const period = { from: localDay(from), to: localDay(new Date()) };
  return (
    <section className={styles.part}>
      <h3 className={styles.title}>Last 30 days</h3>
      <dl className={styles.figures}>
        {figures.map(({ label, step, value, part }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {value ? (
                <TextLink
                  variant="inherit"
                  href={hrefOf('email', { filter: { template_id: id, reached: step, ...period } })}
                >
                  {value.toLocaleString()}
                </TextLink>
              ) : (
                0
              )}
              {part && <span>{part}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function UsedBy({ usage, only }: { usage: Usage; only?: (used: Used) => boolean }) {
  return kinds.map(({ key, title, place }) => {
    const rows = only ? usage[key].filter(only) : usage[key];
    if (!rows.length) return null;
    return (
      <section key={key} className={styles.part}>
        <h3 className={styles.title}>{title}</h3>
        <ul className={styles.list}>
          {rows.map((row) => (
            <li key={`${row.id}:${row.version}`}>
              <span className={styles.name}>
                <TextLink href={`/${place}/${row.id}`} variant="inherit">
                  {row.name}
                </TextLink>
                <span className={styles.note}>
                  {row.version ? `Sends version ${row.version}` : 'Sends the published version'}
                </span>
              </span>
              <StatusPill tone={states[row.status]?.tone}>
                {states[row.status]?.label ?? row.status}
              </StatusPill>
            </li>
          ))}
        </ul>
      </section>
    );
  });
}

export function TemplateUsage({
  template,
  open,
  onClose,
}: {
  template: Named;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Drawer open={open} onOpenChange={(next) => !next && onClose()}>
      <DrawerContent aria-describedby={undefined}>
        <DrawerHeader title="Where it is used" description={template.name} />
        <DrawerBody>
          <UsageBody id={template.id} />
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}

function UsageBody({ id }: { id: string }) {
  const query = useUsage(id);
  if (query.data) {
    const unused = kinds.every(({ key }) => !query.data[key].length);
    return (
      <div className={styles.stack}>
        <Results id={id} data={query.data.last_30_days} />
        {unused ? (
          <p className={styles.note}>No campaign, automation or workflow sends this template.</p>
        ) : (
          <UsedBy usage={query.data} />
        )}
      </div>
    );
  }
  if (query.error)
    return <Failure error={query.error} what="This list" onRetry={() => void query.refetch()} />;
  return (
    <Waiting>
      <SkeletonText lines={6} />
    </Waiting>
  );
}

export function useBringBack() {
  const reload = useReload('templates');
  return async ({ id, name }: Named) => {
    try {
      const { alias } = await api<{ alias: string | null }>(
        `platform/templates/${id}/unarchive`,
        'POST',
      );
      toast.success(`“${name}” is back`, {
        description: alias
          ? undefined
          : 'Another template took its identifier. Give it a new one, or use its id in your code.',
      });
      await reload();
    } catch (problem) {
      toast.error(`“${name}” could not be brought back`, { description: words(problem) });
    }
  };
}

export function DeleteTemplate({
  template,
  open,
  leave = false,
  onClose,
}: {
  template: Named;
  open: boolean;
  leave?: boolean;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent aria-describedby={undefined}>
        <DeleteFace
          template={template}
          leave={leave}
          busy={busy}
          onBusy={setBusy}
          onClose={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}

function DeleteFace({
  template,
  leave,
  busy,
  onBusy,
  onClose,
}: {
  template: Named;
  leave: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const query = useUsage(template.id);
  const reload = useReload('templates');
  const router = useRouter();
  const bringBack = useBringBack();
  const [error, setError] = useState<unknown>();
  const usage = query.data;
  const used = usage ? kinds.flatMap(({ key }) => usage[key]) : [];
  const blocked = used.some(stops);
  const remove = async () => {
    if (busy) return;
    onBusy(true);
    setError(undefined);
    try {
      await api(`platform/templates/${template.id}`, 'DELETE');
      toast.success(`“${template.name}” is deleted`, {
        action: { label: 'Undo', onClick: () => void bringBack(template) },
      });
      onClose();
      if (leave) router.push('/templates');
      await reload(leave ? 'none' : 'active');
    } catch (problem) {
      setError(problem);
    } finally {
      onBusy(false);
    }
  };
  return (
    <>
      <DialogHeader
        title={blocked ? 'This template is in use' : `Delete “${template.name}”?`}
        description={
          blocked
            ? `These still send “${template.name}”. Turn them off or give them another template first.`
            : 'You can bring it back from Deleted, with its draft and all its versions.'
        }
        closeDisabled={busy}
      />
      <DialogBody>
        <div className={styles.stack}>
          {usage ? (
            <>
              <UsedBy usage={usage} only={blocked ? stops : undefined} />
              {!blocked && (used.length > 0 || usage.last_30_days.sent > 0) && (
                <Results id={template.id} data={usage.last_30_days} />
              )}
              {!blocked && !used.length && (
                <p className={styles.note}>
                  No campaign, automation or workflow sends this template
                  {usage.last_30_days.sent ? '.' : ', and it sent no email in the last 30 days.'}
                </p>
              )}
            </>
          ) : query.error ? (
            <Banner tone="amber">
              Flare could not check where it is used. {words(query.error)}
            </Banner>
          ) : (
            <SkeletonText lines={3} />
          )}
          {Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={busy}>
            {blocked ? 'Close' : 'Keep it'}
          </Button>
        </DialogClose>
        {!blocked && (
          <Button
            variant="danger"
            loading={busy}
            disabled={query.isPending}
            onClick={() => void remove()}
          >
            Delete template
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
