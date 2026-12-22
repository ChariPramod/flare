'use client';
import { Ban, Code, CopyPlus, Link2, Send } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useAction, useApi } from '../lib/api';
import type { TimelineEntry } from '../lib/email-timeline';
import { ApiRequestDialog } from './api-request';
import { Compose } from './compose-email';
import { copyOf, type EmailRequest } from './compose-parts';
import { Connections } from './connections';
import { ConfirmDialog } from './ds/dialog';
import { PageHeader, type PageAction } from './ds/page-header';
import { PageBody, PageColumns } from './ds/page-layout';
import { ResendDialog, ShareDialog } from './email-actions';
import { Content, RecordedTimeline } from './email-content';
import { DeliveryFacts, Files, Labels, Recipients, ScheduleCard } from './email-facts';
import { emailPlace } from './email-filter';
import { repeatBody, type Email, type EmailExtras } from './email-model';
import { EmailNeighbours } from './email-neighbours';
import { StatusNotes } from './email-notes';
import { EmailTimeline } from './email-timeline';
import { PageTrail } from './page-trail';
import { SendingAccess } from './sending-access';
import {
  DeliveryPill,
  DetailSkeleton,
  NotFound,
  ProblemBanner,
  waitingToLeave,
} from './sending-parts';

type Opened = 'cancel' | 'resend' | 'copy' | 'share' | 'code';

function recipientLine({ to }: EmailRequest) {
  const more = to.length - 1;
  return `To ${to[0]}${more > 0 ? ` and ${more} more` : ''}`;
}

export function EmailDetail({ id, writable }: { id: string; writable: boolean }) {
  const place = emailPlace(useSearchParams());
  const query = useApi<Email>(`emails/${id}`, 5000);
  const timeline = useApi<{ data: TimelineEntry[] }>(`platform/emails/${id}/timeline`, 5000);
  const extras = useApi<EmailExtras>(`platform/emails/${id}`, 15000);
  const cancel = useAction(`emails/${id}/cancel`, 'POST', false, {
    successMessage: 'Email cancellation requested',
  });
  const [opened, setOpened] = useState<Opened>();
  const dialog = (name: Opened) => ({
    open: opened === name,
    onOpenChange: (open: boolean) => setOpened(open ? name : undefined),
  });
  if (query.isPending) return <DetailSkeleton label="Loading the email" />;
  const email = query.data;
  if (!email)
    return (
      <PageBody>
        <PageHeader title="Email" />
        <NotFound
          title="This email could not be loaded"
          error={query.error}
          back={{ label: 'All emails', href: '/emails' }}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      </PageBody>
    );
  const { request } = email;
  const title = request.subject || '(No subject)';
  const uncertain = email.attempts.some(({ status }) => status === 'ambiguous');
  const waiting = waitingToLeave.includes(email.status);
  const changeable = writable && waiting && !email.delivery_started_at;
  const hasContent = Boolean(request.html || request.text);
  const actions: (PageAction | false)[] = [
    writable &&
      !waiting &&
      !uncertain &&
      hasContent && {
        label: 'Send again',
        icon: <Send size={16} aria-hidden="true" />,
        onSelect: () => setOpened('resend'),
      },
    writable &&
      hasContent && {
        label: 'Use as a new email',
        icon: <CopyPlus size={16} aria-hidden="true" />,
        onSelect: () => setOpened('copy'),
      },
    hasContent && {
      label: 'Send with the API',
      icon: <Code size={16} aria-hidden="true" />,
      onSelect: () => setOpened('code'),
    },
    writable &&
      hasContent && {
        label: 'Share',
        icon: <Link2 size={16} aria-hidden="true" />,
        onSelect: () => setOpened('share'),
      },
    changeable && {
      label: 'Cancel email',
      icon: <Ban size={16} aria-hidden="true" />,
      danger: true,
      onSelect: () => setOpened('cancel'),
    },
  ];
  return (
    <PageBody>
      <PageTrail items={[{ label: title }]} />
      <PageHeader
        back={place ? { label: 'Back to the filtered list', href: `/emails${place}` } : undefined}
        title={title}
        status={
          <DeliveryPill status={email.status} uncertain={uncertain && email.status === 'failed'} />
        }
        description={recipientLine(request)}
        controls={<EmailNeighbours id={id} />}
        actions={actions.filter((action) => action !== false)}
        data-tour="emails-actions"
      />
      <ProblemBanner
        title="Refresh failed, showing the last loaded version"
        error={query.error}
        busy={query.isFetching}
        onRetry={() => void query.refetch()}
      />
      <ProblemBanner title="This email stopped with an error" error={email.error} />
      <SendingAccess onlyProblems />
      <StatusNotes email={email} uncertain={uncertain} />
      <PageColumns
        asideLabel="Email details"
        aside={
          <>
            {changeable && <ScheduleCard id={id} />}
            <Recipients email={email} extras={extras.data} />
            <DeliveryFacts email={email} extras={extras.data} />
            <Labels request={request} />
            <Files request={request} files={extras.data?.attachments} />
          </>
        }
      >
        {timeline.data ? (
          <EmailTimeline entries={timeline.data.data} />
        ) : (
          !timeline.isPending && <RecordedTimeline email={email} />
        )}
        <Content id={id} request={request} />
        <Connections kind="email" id={id} />
      </PageColumns>
      <ConfirmDialog
        {...dialog('cancel')}
        icon={<Ban size={18} aria-hidden="true" />}
        title={email.status === 'held' ? 'Cancel held email?' : 'Cancel scheduled email?'}
        description="This email will not be delivered. Messages already being delivered cannot be canceled."
        confirmLabel="Cancel email"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await cancel.mutateAsync({});
        }}
      />
      <ResendDialog
        {...dialog('resend')}
        id={id}
        request={request}
        onEdit={() => setOpened('copy')}
      />
      <ShareDialog {...dialog('share')} id={id} />
      <Compose {...dialog('copy')} draft={copyOf(request, email.traffic_class)} />
      <ApiRequestDialog
        {...dialog('code')}
        title="Send this email from your code"
        description="The same sender, recipients and content. Each run sends a new email."
        call={{
          method: 'POST',
          path: '/emails',
          idempotent: true,
          body: repeatBody(request, email.traffic_class),
        }}
      />
    </PageBody>
  );
}
