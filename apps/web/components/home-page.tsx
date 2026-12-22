'use client';
import Link from 'next/link';
import {
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Circle,
  FlaskConical,
  LayoutTemplate,
  Plus,
  Send,
  Upload,
} from 'lucide-react';
import { date, isMissing, useApi } from '../lib/api';
import type { Session } from '../lib/api';
import {
  campaignResults,
  checklist,
  sendingState,
  wasSent,
  type ContactSummary,
  type HomeCampaign,
  type HomeDomain,
  type SendingPolicy,
} from '../lib/campaign-home';
import { campaignStatus } from '../lib/campaign-report';
import type { DeliverySettings } from './delivery-mode';
import { Badge, Button, ErrorBox, Loading, PageHeader } from './ui';
import styles from './home.module.css';

function TestModeBanner() {
  const { data } = useApi<DeliverySettings>('platform/settings');
  if (!data || data.delivery_mode === 'live') return null;
  const capture = data.delivery_mode === 'capture';
  return (
    <section className={styles.testMode} role="status" aria-label="Test mode">
      <FlaskConical size={20} aria-hidden="true" />
      <div>
        <strong>
          {capture
            ? 'Test mode: emails are captured, not delivered'
            : `Test mode: every email goes to ${data.redirect_to}`}
        </strong>
        <p>
          {capture
            ? 'Your contacts receive nothing. Read what would have been sent in the test inbox.'
            : 'Your contacts receive nothing until this environment is switched to live.'}
        </p>
      </div>
      <div className="actions">
        {capture && (
          <Link className="button compact" href="/test-inbox">
            Open test inbox
          </Link>
        )}
        <Link className="button compact" href="/settings">
          Change delivery mode
        </Link>
      </div>
    </section>
  );
}

function CampaignRow({ campaign }: { campaign: HomeCampaign }) {
  const sent = wasSent(campaign);
  const status = campaignStatus(campaign);
  return (
    <li>
      <Link href={`/broadcasts/${campaign.id}`}>
        <div>
          <strong>{campaign.name}</strong>
          {sent ? (
            <small>{campaignResults(campaign)}</small>
          ) : (
            <small>
              {campaign.status === 'scheduled'
                ? `Goes out ${date(campaign.scheduled_at)}`
                : `Created ${date(campaign.created_at)}`}
            </small>
          )}
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </Link>
    </li>
  );
}

export function HomePage({ session }: { session: Session }) {
  const policy = useApi<SendingPolicy>('sending-policy', 30000);
  const domains = useApi<HomeDomain[]>('domains', 30000);
  const contacts = useApi<ContactSummary>('contacts/summary', 30000);
  const campaigns = useApi<HomeCampaign[]>('broadcasts', 15000);
  const writable = session.principal.role !== 'viewer';
  const queries = [policy, domains, contacts, campaigns];
  const failed = queries.filter((query) => query.error && !isMissing(query.error));
  const steps =
    policy.data && domains.data && contacts.data && campaigns.data
      ? checklist(policy.data, domains.data, contacts.data, campaigns.data)
      : undefined;
  const finished = steps?.filter((step) => step.done).length ?? 0;
  const next = steps?.find((step) => !step.done && step.href);
  const state = policy.data && domains.data ? sendingState(policy.data, domains.data) : undefined;
  const upcoming = campaigns.data
    ?.filter((campaign) => campaign.status === 'scheduled')
    .toSorted((a, b) => String(a.scheduled_at).localeCompare(String(b.scheduled_at)));
  const recent = campaigns.data?.filter((campaign) => campaign.status !== 'scheduled').slice(0, 5);
  return (
    <div className={styles.page}>
      <PageHeader
        title="Home"
        description="Your campaigns, your contacts and what to do next."
        actions={
          writable && (
            <>
              <Link className="button" href="/audience/contacts?import=1">
                <Upload size={15} aria-hidden="true" />
                Import contacts
              </Link>
              <Link className="button" href="/templates">
                <LayoutTemplate size={15} aria-hidden="true" />
                New template
              </Link>
              <Link className="button primary" href="/broadcasts?create=1">
                <Plus size={15} aria-hidden="true" />
                New campaign
              </Link>
            </>
          )
        }
      />
      <TestModeBanner />
      {failed.length > 0 && (
        <div>
          <ErrorBox error={failed[0]!.error} />
          <Button onClick={() => failed.forEach((query) => void query.refetch())}>Try again</Button>
        </div>
      )}
      {steps && finished < steps.length && (
        <section className="panel" aria-labelledby="getting-started">
          <div className="panel-heading">
            <h2 id="getting-started">Getting started</h2>
            <span className="muted small">
              {finished} of {steps.length} done
            </span>
          </div>
          <ol className={styles.steps}>
            {steps.map((step) => (
              <li key={step.id} data-done={step.done}>
                {step.done ? (
                  <CheckCircle2 size={20} aria-hidden="true" />
                ) : (
                  <Circle size={20} aria-hidden="true" />
                )}
                <div>
                  <strong>
                    {step.title}
                    <span className="sr-only">{step.done ? ' (done)' : ' (to do)'}</span>
                  </strong>
                  <p>{step.help}</p>
                </div>
                {!step.done && step.href && writable && (
                  <Link
                    className={`button compact ${step === next ? 'primary' : ''}`}
                    href={step.href}
                  >
                    {step.action}
                  </Link>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}
      <div className={styles.columns}>
        <section className="panel" aria-labelledby="recent-campaigns">
          <div className="panel-heading">
            <h2 id="recent-campaigns">Recent campaigns</h2>
            <Link className={styles.more} href="/broadcasts">
              All campaigns <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
          {campaigns.isPending ? (
            <Loading />
          ) : recent?.length ? (
            <ul className={styles.campaigns}>
              {recent.map((campaign) => (
                <CampaignRow key={campaign.id} campaign={campaign} />
              ))}
            </ul>
          ) : (
            <p className={styles.quiet}>
              <Send size={18} aria-hidden="true" /> Campaigns you create appear here with their
              results.
            </p>
          )}
        </section>
        <div className={styles.side}>
          <section className="panel" aria-labelledby="sending-state">
            <div className="panel-heading">
              <h2 id="sending-state">Sending</h2>
              {state && <Badge tone={state.tone}>{state.label}</Badge>}
            </div>
            <p className={styles.text}>{state ? state.text : 'Checking your sending setup…'}</p>
            {state?.reason && <p className={styles.text}>Reason: {state.reason}</p>}
          </section>
          <section className="panel" aria-labelledby="upcoming">
            <h2 id="upcoming">Coming up</h2>
            {upcoming?.length ? (
              <ul className={styles.campaigns}>
                {upcoming.slice(0, 5).map((campaign) => (
                  <CampaignRow key={campaign.id} campaign={campaign} />
                ))}
              </ul>
            ) : (
              <p className={styles.quiet}>
                <CalendarClock size={18} aria-hidden="true" /> Nothing scheduled.
              </p>
            )}
          </section>
          <section className="panel" aria-labelledby="your-contacts">
            <div className="panel-heading">
              <h2 id="your-contacts">Contacts</h2>
              <Link className={styles.more} href="/audience/contacts">
                All contacts <ArrowRight size={14} aria-hidden="true" />
              </Link>
            </div>
            {contacts.data ? (
              <dl className={styles.numbers}>
                <div>
                  <dt>Can receive campaigns</dt>
                  <dd>{contacts.data.subscribed.toLocaleString()}</dd>
                </div>
                <div>
                  <dt>Added in 30 days</dt>
                  <dd>{contacts.data.added_30d.toLocaleString()}</dd>
                </div>
                <div>
                  <dt>Unsubscribed in 30 days</dt>
                  <dd>
                    <Link href="/audience/contacts?status=unsubscribed">
                      {contacts.data.unsubscribed_30d.toLocaleString()}
                    </Link>
                  </dd>
                </div>
              </dl>
            ) : (
              contacts.isPending && <Loading />
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
