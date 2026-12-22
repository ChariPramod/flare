'use client';

import { CircleCheck, FlaskConical, OctagonAlert, RefreshCw, TriangleAlert } from 'lucide-react';
import { useRef, useState } from 'react';
import { api, useApi } from '../lib/api';
import { shortMoment } from './campaign-model';
import styles from './campaign-preflight.module.css';
import { useTestModeText } from './campaign-report';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from './ds/accordion';
import { Badge, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { CodeBlock } from './ds/code-block';
import { useDelayed } from './ds/delayed';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { SectionCard } from './ds/page-layout';
import { Skeleton } from './ds/skeleton';
import { Field } from './ds/text-field';
import { TextLink } from './ds/text-link';
import { Textarea } from './ds/textarea';
import { useDrafts, useEditorDraft } from './drafts';
import { useApiPlace } from './send-samples';

type Preflight = {
  revision: string;
  sandbox: boolean;
  checked_at: string;
  ready: boolean;
  can_test: boolean;
  checks: { id: string; status: 'pass' | 'warning' | 'blocked'; message: string; href: string }[];
};
type TestResult = {
  data: { id: string; status: string }[];
  sandbox: boolean;
  template_version: number;
  replay_until: string;
};
type TestDraft = {
  addresses: string;
  request?: {
    key: string;
    revision: string;
    sandbox: boolean;
    recipients: string[];
    started: number;
  };
  result?: TestResult;
};

const testCode = (
  id: string,
  { revision, sandbox }: Preflight,
  { address = '$FLARE_API_URL', environment, email }: ReturnType<typeof useApiPlace>,
) => `curl "${address}/v1/broadcasts/${id}/preflight" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}"

curl "${address}/v1/broadcasts/${id}/test" \\
  -H "Authorization: Bearer $FLARE_API_KEY" \\
  -H "X-Environment-Id: ${environment}" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -d '${JSON.stringify({ revision, sandbox, recipients: [email] })}'`;

type CheckStatus = Preflight['checks'][number]['status'];
const looks: Record<CheckStatus, { word: string; tone: Tone; Icon: typeof CircleCheck }> = {
  blocked: { word: 'Fix first', tone: 'red', Icon: OctagonAlert },
  warning: { word: 'Take a look', tone: 'amber', Icon: TriangleAlert },
  pass: { word: 'Passed', tone: 'sage', Icon: CircleCheck },
};
const order = Object.keys(looks) as CheckStatus[];
const names: Record<string, string> = {
  permission: 'Your role',
  approval: 'Sending approval',
  sender: 'From address',
  content: 'Email content',
  tracking: 'Open and click tracking',
  audience: 'Audience',
  quota: 'Daily allowance',
  links: 'Unsubscribe links',
};
const grouped = (message: string) =>
  message.replace(/\b\d{4,}\b/g, (digits) => Number(digits).toLocaleString());
const nameOf = (id: string) => names[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

function verdictOf(checks: Preflight) {
  const count = (status: CheckStatus) => checks.checks.filter((c) => c.status === status).length;
  const blocked = count('blocked');
  const warnings = count('warning');
  if (!checks.ready)
    return {
      status: 'blocked' as const,
      title: blocked > 1 ? `${blocked} things to fix before you send` : 'One thing to fix first',
    };
  return warnings
    ? {
        status: 'warning' as const,
        title: `Ready to send, with ${warnings === 1 ? 'one note' : `${warnings} notes`}`,
      }
    : { status: 'pass' as const, title: 'Ready to send' };
}

function Mark({ status, size = 18 }: { status: CheckStatus; size?: number }) {
  const { tone, Icon } = looks[status];
  return (
    <span className={styles.mark} data-tone={tone} aria-hidden="true">
      <Icon size={size} />
    </span>
  );
}

function Checks({ preflight, testMode }: { preflight: Preflight; testMode: boolean }) {
  const verdict = verdictOf(preflight);
  const sorted = preflight.checks.toSorted(
    (one, other) => order.indexOf(one.status) - order.indexOf(other.status),
  );
  const count = (status: CheckStatus) => sorted.filter((check) => check.status === status).length;
  return (
    <>
      <div className={styles.verdict} data-tone={looks[verdict.status].tone} role="status">
        <Mark status={verdict.status} size={20} />
        <div className={styles.words}>
          <p className={styles.headline}>{verdict.title}</p>
          <p className={styles.quiet}>
            Checked {shortMoment(preflight.checked_at)} ·{' '}
            {testMode ? 'Test mode' : preflight.sandbox ? 'Mailpit sandbox' : 'Sends real email'}
          </p>
        </div>
        <span
          className={styles.meter}
          role="img"
          aria-label={`${count('pass')} passed, ${count('warning')} to look at, ${count('blocked')} to fix`}
        >
          {preflight.checks
            .map(({ status }) => status)
            .toSorted((one, other) => order.indexOf(other) - order.indexOf(one))
            .map((status, index) => (
              <span key={index} data-tone={looks[status].tone} />
            ))}
        </span>
      </div>
      <ul className={styles.checks}>
        {sorted.map((check) => (
          <li key={check.id} data-status={check.status}>
            <Mark status={check.status} />
            <div className={styles.words}>
              <p className={styles.name}>
                {nameOf(check.id)}
                <Badge tone={looks[check.status].tone}>{looks[check.status].word}</Badge>
              </p>
              <p className={styles.message}>{grouped(check.message)}</p>
            </div>
            <TextLink variant="quiet" href={check.href} className={styles.review}>
              Review<span className="visually-hidden"> {check.id}</span>
            </TextLink>
          </li>
        ))}
      </ul>
    </>
  );
}

function CheckSkeleton() {
  return (
    <div className={styles.waiting}>
      <Skeleton height={64} />
      {[72, 54, 64, 48, 60].map((width) => (
        <div key={width} className={styles.waitingRow}>
          <Skeleton shape="circle" width={18} height={18} />
          <Skeleton shape="text" width={`${width}%`} />
        </div>
      ))}
    </div>
  );
}

export function CampaignPreflight({ id, writable }: { id: string; writable: boolean }) {
  const query = useApi<Preflight>(`broadcasts/${id}/preflight`);
  const waiting = useDelayed(query.isPending);
  const [open, setOpen] = useState(false);
  const checks = query.data;
  const testMode = useTestModeText();
  const place = useApiPlace();
  return (
    <>
      <SectionCard
        role="region"
        aria-label="Pre-send checklist"
        title="Before you send"
        description="We check your email, your sending setup and your audience. Nothing is sent."
        action={
          <Button
            variant="ghost"
            size="sm"
            aria-label="Refresh checklist"
            loading={query.isFetching && !query.isPending}
            leading={<RefreshCw size={16} aria-hidden="true" />}
            onClick={() => void query.refetch()}
          >
            Check again
          </Button>
        }
        note={
          checks
            ? 'Everything is checked again when the campaign goes out. If something is missing then, sending waits until it is fixed.'
            : undefined
        }
      >
        <div className={styles.stack}>
          {query.error && (
            <Banner tone="red" title="The checklist could not be refreshed">
              {query.error.message}
            </Banner>
          )}
          {waiting && <CheckSkeleton />}
          {query.isPending && !waiting && <div className={styles.blank} />}
          {checks && !waiting && <Checks preflight={checks} testMode={Boolean(testMode)} />}
        </div>
      </SectionCard>
      {checks && writable && (
        <SectionCard
          title="Try one email first"
          description="Send this email to yourself or up to three people. Tests do not count in the results."
          action={
            <Button
              variant="outline"
              disabled={!!query.error || query.isFetching}
              leading={<FlaskConical size={16} aria-hidden="true" />}
              onClick={() => setOpen(true)}
            >
              Review test email
            </Button>
          }
        >
          <Accordion type="single" collapsible className={styles.api}>
            <AccordionItem value="api">
              <AccordionTrigger>Use the API</AccordionTrigger>
              <AccordionContent>
                <div className={styles.stack}>
                  <p className={styles.quiet}>
                    Set FLARE_API_KEY to a full-access key of this environment. The first request
                    fetches the checklist and never sends. The second sends a test of the revision
                    you see here. After a change, use the revision of a new checklist.
                  </p>
                  <CodeBlock language="curl" code={testCode(id, checks, place)} />
                </div>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </SectionCard>
      )}
      {open && checks && (
        <TestEmail
          id={id}
          preflight={checks}
          writable={writable}
          close={() => setOpen(false)}
          refresh={() => query.refetch()}
        />
      )}
    </>
  );
}

function TestEmail({
  id,
  preflight,
  writable,
  close,
  refresh,
}: {
  id: string;
  preflight: Preflight;
  writable: boolean;
  close: () => void;
  refresh: () => Promise<unknown>;
}) {
  const registry = useDrafts();
  const draft = useEditorDraft<TestDraft>(`campaign-test:${id}`, { addresses: '' });
  const value = draft.value!;
  const pending = useRef(false);
  const testMode = useTestModeText();
  const [error, setError] = useState<unknown>();
  const addresses = value.addresses
    .split(/[\s,;]+/)
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
  const valid =
    addresses.length > 0 &&
    addresses.length <= 3 &&
    new Set(addresses).size === addresses.length &&
    addresses.every(
      (address) => address.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address),
    );
  const expired = value.request && Date.now() - value.request.started >= 24 * 60 * 60 * 1000;
  const busy = draft.pending;
  const locked = Boolean(value.request);
  const [asking, setAsking] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent>
        <DialogHeader
          title="Send a controlled test"
          description="Only the addresses you write here receive this test. Your campaign audience is not contacted."
        />
        <form
          noValidate
          className={styles.form}
          onSubmit={(event) => {
            event.preventDefault();
            if (
              pending.current ||
              busy ||
              !valid ||
              !writable ||
              value.result ||
              expired ||
              (!value.request && !preflight.can_test)
            )
              return;
            const request = value.request ?? {
              key: crypto.randomUUID(),
              revision: preflight.revision,
              sandbox: preflight.sandbox,
              recipients: addresses,
              started: Date.now(),
            };
            const submitted = { ...value, request };
            draft.setValue(submitted);
            const finish = draft.startSaving();
            pending.current = true;
            const generation = registry.generation();
            setError(undefined);
            void api<TestResult>(
              `broadcasts/${id}/test`,
              'POST',
              {
                revision: request.revision,
                sandbox: request.sandbox,
                recipients: request.recipients,
              },
              request.key,
            )
              .then((result) => {
                if (registry.generation() === generation)
                  draft.saved(submitted, { ...submitted, result });
              })
              .catch((error) => {
                if (registry.generation() === generation) setError(error);
              })
              .finally(() => {
                finish();
                pending.current = false;
                void refresh();
              });
          }}
        >
          <DialogBody>
            <div className={styles.stack}>
              <Banner tone="blue">
                {testMode
                  ? testMode.trim()
                  : (value.request?.sandbox ?? preflight.sandbox)
                    ? 'Mailpit sandbox: mail is captured locally and does not reach external mailboxes.'
                    : 'Real delivery: these tests use your approved marketing route and normal sending allowance.'}
              </Banner>
              <Field
                label="Test recipient addresses"
                help="One to three different addresses, separated by commas or new lines."
                error={
                  value.addresses && !valid
                    ? 'Enter one to three valid, different email addresses.'
                    : undefined
                }
              >
                <Textarea
                  rows={3}
                  value={value.addresses}
                  disabled={busy || locked}
                  onChange={(event) => draft.setValue({ addresses: event.target.value })}
                  placeholder="you@example.com"
                />
              </Field>
              <p className={styles.quiet}>
                The subject starts with [TEST]. Names use “Test Recipient” and your fallbacks, never
                another contact’s private values. Preference links are switched off. People who
                opted out or are blocked still get nothing.
              </p>
              {!preflight.can_test && !locked && (
                <Banner tone="red">
                  Fix the sending or content problems in the checklist before you test.
                </Banner>
              )}
              {locked && !value.result && (
                <Banner tone="neutral">
                  This test was already submitted once. Trying again uses the same people and the
                  same saved email for 24 hours, even after a lost response.
                </Banner>
              )}
              {expired && !value.result && (
                <Banner tone="red">
                  The time to try again has passed. Look at Emails before you start a separate test.
                </Banner>
              )}
              {Boolean(error) && (
                <Banner tone="red">{error instanceof Error ? error.message : String(error)}</Banner>
              )}
              {value.result && (
                <div role="status" className={styles.result}>
                  <p className={styles.name}>Test request accepted</p>
                  <p className={styles.quiet}>
                    Template v{value.result.template_version}. Acceptance does not establish
                    delivery.
                  </p>
                  <ul>
                    {value.result.data.map((item, index) => (
                      <li key={item.id}>
                        <span>{value.request?.recipients[index] ?? 'Test email'}</span>
                        <Badge>{item.status}</Badge>
                        <TextLink href={`/emails/${item.id}`}>View test email</TextLink>
                      </li>
                    ))}
                  </ul>
                  {value.result.sandbox && (
                    <TextLink href="http://127.0.0.1:8025" external>
                      Open local Mailpit
                    </TextLink>
                  )}
                </div>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            {locked && (
              <Button variant="ghost" disabled={busy} onClick={() => setAsking(true)}>
                Start a separate test
              </Button>
            )}
            <Button variant="outline" disabled={busy} onClick={close}>
              Close
            </Button>
            {!value.result && (
              <Button
                type="submit"
                variant="primary"
                loading={busy}
                disabled={
                  !valid || !writable || Boolean(expired) || (!locked && !preflight.can_test)
                }
              >
                {locked
                  ? 'Retry same test'
                  : preflight.sandbox
                    ? 'Send test to Mailpit'
                    : 'Send test email'}
              </Button>
            )}
          </DialogFooter>
        </form>
        <ConfirmDialog
          open={asking}
          onOpenChange={setAsking}
          icon={<FlaskConical size={18} aria-hidden="true" />}
          title="Start a separate test?"
          description="A test that was accepted before may already have arrived. Look at Emails before you send another one."
          confirmLabel="Start a new test"
          cancelLabel="Keep this one"
          onConfirm={() => {
            draft.saved(value, { addresses: value.addresses });
            setError(undefined);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
