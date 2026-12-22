'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FileUp } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../lib/api';
import {
  dmarcPolicy,
  dmarcSteps,
  nextStep,
  reportText,
  sourceAdvice,
  sourceNames,
  type Dmarc,
  type DmarcSource,
} from '../lib/dmarc';
import { sendText } from '../lib/download';
import { StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Card } from './ds/card';
import { DataTable, TableNumber, TableTitle, type TableColumn } from './ds/data-table';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { Dropzone } from './ds/dropzone';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { formatNumber } from './ds/motion';
import { PageSection, SectionCard } from './ds/page-layout';
import { SkeletonCard } from './ds/skeleton';
import { Stepper } from './ds/stepper';
import { ProblemBanner, Quiet, WithCode } from './sending-parts';
import styles from './sending.module.css';

function Result({ source }: { source: DmarcSource }) {
  if (!source.fail) return <StatusPill tone="sage">Passes</StatusPill>;
  if (!source.pass) return <StatusPill tone="red">Fails</StatusPill>;
  return (
    <StatusPill tone="amber">{Math.floor((source.pass / source.messages) * 100)}% pass</StatusPill>
  );
}

const outcome = ({ quarantined, rejected }: DmarcSource) =>
  [
    rejected > 0 && `${formatNumber(rejected)} refused`,
    quarantined > 0 && `${formatNumber(quarantined)} sent to spam`,
  ]
    .filter(Boolean)
    .join(' · ');

const columnsFor = (domain: string): TableColumn<DmarcSource>[] => [
  {
    id: 'sender',
    header: 'Sender',
    cell: (source) => (
      <TableTitle
        title={sourceNames(source).join(', ') || 'Unknown sender'}
        detail={`From ${source.ip}`}
      />
    ),
  },
  {
    id: 'messages',
    header: 'Emails',
    kind: 'number',
    width: 90,
    cell: (source) => <TableNumber value={source.messages} />,
  },
  {
    id: 'result',
    header: 'Result',
    width: 160,
    cell: (source) => (
      <span className={styles.statusCell}>
        <Result source={source} />
        {outcome(source) && <small>{outcome(source)}</small>}
      </span>
    ),
  },
  {
    id: 'advice',
    header: 'What to do',
    width: 420,
    cell: (source) => <span className={styles.advice}>{sourceAdvice(source, domain)}</span>,
  },
];

function Record({ record }: { record: { type: string; name: string; value: string } }) {
  return (
    <KeyValueList>
      <KeyValue label="Type">{record.type}</KeyValue>
      <KeyValue label="Name" mono copy={record.name}>
        {record.name}
      </KeyValue>
      <KeyValue label="Value" mono copy={record.value}>
        {record.value}
      </KeyValue>
    </KeyValueList>
  );
}

function Policy({ dmarc, published }: { dmarc: Dmarc; published?: string }) {
  const at = dmarcSteps.findIndex(({ policy }) => policy === dmarcPolicy(published));
  const last = dmarcSteps.length - 1;
  const next = nextStep(dmarc, published);
  const advice = at < 0 && next?.record ? undefined : next;
  const { summary, intake, domain } = dmarc;
  const stricter = advice?.record;
  return (
    <SectionCard
      title="DMARC policy"
      description={
        at < 0
          ? 'No DMARC record is published yet. Start with the first step, then move up.'
          : `Your record says p=${dmarcSteps[at]!.policy}. Move up one step at a time.`
      }
      data-tour="domains-dmarc"
    >
      <div className={styles.readiness}>
        <Stepper
          label="From watching to refusing fakes"
          steps={dmarcSteps}
          current={at === last ? dmarcSteps.length : Math.max(at, 0)}
        />
        {advice && (
          <Banner
            tone={stricter || at === last ? 'sage' : summary.fail ? 'amber' : 'blue'}
            title={advice.title}
          >
            <WithCode text={advice.text} />
          </Banner>
        )}
        {stricter ? (
          <Record
            record={{
              type: 'TXT',
              name: intake?.record.name ?? `_dmarc.${domain}`,
              value: stricter,
            }}
          />
        ) : (
          intake &&
          (at < 0 || !summary.reports) && (
            <>
              <Quiet>
                {at < 0
                  ? 'Publish this record. Nothing is blocked, and the reports arrive here.'
                  : 'Publish this value to receive the reports here. It keeps your policy and adds Flare as a reader.'}
              </Quiet>
              <Record record={intake.record} />
            </>
          )
        )}
      </div>
    </SectionCard>
  );
}

function Reports({ dmarc }: { dmarc: Dmarc }) {
  const { summary, sources, domain } = dmarc;
  const share = summary.messages ? Math.floor((summary.pass / summary.messages) * 100) : 0;
  return (
    <DataTable
      label="Who sends as this domain"
      columns={columnsFor(domain)}
      rows={sources}
      rowId={({ ip }) => ip}
      noun="senders"
      lines={2}
      footer={
        <Quiet>
          {`${formatNumber(summary.messages)} emails in ${formatNumber(summary.reports)} ${summary.reports === 1 ? 'report' : 'reports'}, ${share}% pass.`}
          {dmarc.has_more_sources && ' The 100 largest senders are shown.'}
        </Quiet>
      }
    />
  );
}

export function DomainDmarc({
  id,
  verified,
  published,
  writable,
}: {
  id: string;
  verified: boolean;
  published?: string;
  writable: boolean;
}) {
  const query = useApi<Dmarc>(`platform/domains/${id}/dmarc`);
  const [uploading, setUploading] = useState(false);
  const dmarc = query.data;
  const reported = Boolean(dmarc?.summary.reports);
  if (!verified && !reported) return null;
  const upload = writable && (
    <Button
      size="sm"
      variant="outline"
      leading={<FileUp size={16} aria-hidden="true" />}
      onClick={() => setUploading(true)}
    >
      Upload a report
    </Button>
  );
  return (
    <PageSection
      id="dmarc"
      title="Who sends as this domain"
      description="Mailbox providers report once a day who used your domain, and whether it was really you (DMARC). Last 30 days."
      action={reported && upload}
    >
      <ProblemBanner
        title="The reports could not be loaded"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      {query.isPending && <SkeletonCard lines={3} />}
      {dmarc && <Policy dmarc={dmarc} published={published} />}
      {dmarc &&
        (reported ? (
          <Reports dmarc={dmarc} />
        ) : (
          <Card>
            <EmptyState
              size="compact"
              picture={<EmptyPicture name="events" />}
              title="No report yet"
              action={upload}
            >
              {dmarc.intake
                ? 'Publish the record above, and the first reports arrive within a day or two.'
                : 'Upload the reports that mailbox providers send you by email.'}
            </EmptyState>
          </Card>
        ))}
      <UploadReport id={id} open={uploading} onClose={() => setUploading(false)} />
    </PageSection>
  );
}

function UploadReport({ id, open, onClose }: { id: string; open: boolean; onClose: () => void }) {
  const client = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const send = useMutation({
    meta: { successMessage: false },
    mutationFn: async (chosen: File) =>
      sendText<{ reporter: string; duplicate: boolean }>(
        `platform/domains/${id}/dmarc/reports`,
        await reportText(chosen),
      ),
    onSuccess: () => {
      setFile(null);
      return client.invalidateQueries({ queryKey: ['api', `platform/domains/${id}/dmarc`] });
    },
  });
  const close = () => {
    setFile(null);
    send.reset();
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !send.isPending && close()}>
      <DialogContent>
        <DialogHeader
          title="Upload a DMARC report"
          description="Mailbox providers send these files to the address in your DMARC record."
          closeDisabled={send.isPending}
        />
        <DialogBody>
          <div className={styles.fields}>
            {send.data && (
              <Banner
                tone={send.data.duplicate ? 'blue' : 'sage'}
                title={
                  send.data.duplicate
                    ? 'This report was already here'
                    : `Report from ${send.data.reporter} added`
                }
              >
                Add the next one, or close this window.
              </Banner>
            )}
            <Dropzone
              file={file}
              disabled={send.isPending}
              title="Drop a report here"
              hint="XML, gzip or zip, as you received it"
              maxBytes={2_000_000}
              extensions={['.xml', '.gz', '.zip']}
              onFileChange={(next) => {
                setFile(next);
                send.reset();
              }}
            />
            <ProblemBanner title="The report was not added" error={send.error} />
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={send.isPending}>
              Close
            </Button>
          </DialogClose>
          <Button
            variant="primary"
            disabled={!file}
            loading={send.isPending}
            onClick={() => file && send.mutate(file)}
          >
            Add report
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
