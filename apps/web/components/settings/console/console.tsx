'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RotateCcw, SendHorizontal } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { api, useApi, type Session } from '../../../lib/api';
import { requestCode } from '../../../lib/request-code';
import { useApiAddress } from '../../api-request';
import { CodeSamples } from '../../code-samples';
import { Banner } from '../../ds/banner';
import { Button } from '../../ds/button';
import { ConfirmDialog } from '../../ds/dialog';
import { SectionCard } from '../../ds/page-layout';
import { Skeleton } from '../../ds/skeleton';
import { TextLink } from '../../ds/text-link';
import { JsonEditor } from '../../json-editor';
import { writeAddress } from '../../sending-list';
import { ProblemBanner } from '../../sending-parts';
import { environmentName } from '../environment-name';
import { useSettings, type WritableSettings } from '../use-settings';
import { AnswerCard } from './answer';
import styles from './console.module.css';
import { draftFrom, parseBody, personal, type Draft } from './draft';
import { hidden, keepRequest } from './history';
import { addressOf, missingOf, operationsOf, type OpenApi, type Operation } from './openapi';
import { MethodName, OperationPicker } from './operation-picker';
import { ParameterFields } from './parameter-fields';
import { PastRequests } from './past-requests';
import { questionFor } from './questions';
import { sendRequest, type Answer } from './send';

const idempotency = 'header:Idempotency-Key';
const placeOf = (...parts: (string | null)[]) => JSON.stringify(parts.map((part) => part ?? ''));

const waiting = <Skeleton style={{ height: 320 }} aria-label="Loading the endpoints" />;
type Domain = { name: string; status: string; sending?: boolean };

export function ConsolePart({ session }: { session: Session }) {
  const spec = useQuery({
    queryKey: ['openapi'],
    queryFn: () => api<OpenApi>('platform/openapi.json'),
    staleTime: Infinity,
    retry: false,
  });
  const operations = useMemo(() => (spec.data ? operationsOf(spec.data) : undefined), [spec.data]);
  if (operations) return <Console session={session} operations={operations} />;
  if (spec.error)
    return (
      <ProblemBanner
        title="The list of endpoints could not be loaded"
        error={spec.error}
        busy={spec.isFetching}
        onRetry={() => void spec.refetch()}
      />
    );
  return waiting;
}

function Console({ session, operations }: { session: Session; operations: Operation[] }) {
  const domains = useApi<Domain[]>('domains');
  const settings = useSettings();
  if (domains.isPending || settings.isPending) return waiting;
  const domain = domains.data?.find(
    ({ status, sending }) => status === 'verified' && sending !== false,
  );
  const from = settings.data?.default_from ?? (domain && `hello@${domain.name}`);
  const letter = { from, to: session.user.email };
  return (
    <Workbench
      session={session}
      operations={operations.map((operation) =>
        operation.body
          ? {
              ...operation,
              body: { ...operation.body, example: personal(operation.body.example, letter) },
            }
          : operation,
      )}
      mode={settings.data?.delivery_mode}
    />
  );
}

function Workbench({
  session,
  operations,
  mode,
}: {
  session: Session;
  operations: Operation[];
  mode?: WritableSettings['delivery_mode'];
}) {
  const params = useSearchParams();
  const asked = placeOf(params.get('method'), params.get('path'), params.get('body'));
  const fromAddress = () =>
    draftFrom(operations, {
      method: params.get('method'),
      path: params.get('path'),
      body: params.get('body'),
    });
  const [draft, setDraft] = useState<Draft>(fromAddress);
  const [address, setAddress] = useState({ seen: asked, own: asked });
  const [missing, setMissing] = useState<string[]>([]);
  const [wrongBody, setWrongBody] = useState<string>();
  const [answer, setAnswer] = useState<Answer>();
  const [problem, setProblem] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<ReturnType<typeof questionFor>>();
  const [asking, setAsking] = useState(false);
  const running = useRef<AbortController>(null);
  const client = useQueryClient();
  const base = useApiAddress();
  const { principal, user } = session;

  const fresh = () => {
    setMissing([]);
    setWrongBody(undefined);
    setAnswer(undefined);
    setProblem(undefined);
  };
  if (address.seen !== asked) {
    setAddress({ ...address, seen: asked });
    if (address.own !== asked) {
      setDraft(fromAddress());
      fresh();
    }
  }
  const show = (next: Draft) => {
    setDraft(next);
    fresh();
    if (!next.operation) return;
    const { method } = next.operation;
    const path = addressOf(next.operation, next.values);
    setAddress({ seen: asked, own: placeOf(method, path, null) });
    writeAddress('', { method, path, body: '' });
  };

  const { operation, values } = draft;
  const place = operation && addressOf(operation, values);
  const body = parseBody(operation?.body ? draft.body : '');
  const run = async () => {
    if (!operation || !place) return;
    const control = new AbortController();
    running.current = control;
    setBusy(true);
    setAnswer(undefined);
    setProblem(undefined);
    const text = operation.body && draft.body.trim() ? draft.body : undefined;
    try {
      const result = await sendRequest(
        {
          method: operation.method,
          address: place,
          body: text,
          idempotencyKey: values[idempotency],
        },
        control.signal,
      );
      setAnswer(result);
      keepRequest(user.id, {
        environment: principal.environmentId,
        method: operation.method,
        address: place,
        body: text,
        status: result.status,
        milliseconds: result.milliseconds,
        at: new Date().toISOString(),
      });
      if (operation.method !== 'GET') void client.invalidateQueries({ queryKey: ['api'] });
    } catch (error) {
      if (!control.signal.aborted) setProblem(error);
    } finally {
      setBusy(false);
    }
  };
  const submit = () => {
    if (!operation || !place || busy) return;
    const absent = missingOf(operation, values);
    setMissing(absent);
    setWrongBody(body.wrong);
    if (absent.length || body.wrong) return;
    const next = questionFor(
      { operation, address: place, body: body.value },
      { production: principal.production, mode },
    );
    if (next) {
      setQuestion(next);
      setAsking(true);
    } else void run();
  };
  const change = (key: string, value: string) => {
    setMissing((now) => now.filter((one) => one !== key));
    setDraft((now) => ({ ...now, values: { ...now.values, [key]: value } }));
  };

  return (
    <div className={styles.console}>
      <SectionCard
        role="region"
        aria-label="Request"
        title="Request"
        description={`Runs in ${environmentName(session)}, signed in as you. Nothing is sent until you press Send.`}
        data-tour="console-request"
      >
        <form
          noValidate
          className={styles.block}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {draft.unknown && (
            <Banner tone="amber" title="This endpoint cannot be used here">
              {draft.unknown} is not an address of this API. Choose one below.
            </Banner>
          )}
          <div className={styles.line}>
            <OperationPicker
              operations={operations}
              chosen={operation}
              onChoose={(next) =>
                show({ operation: next, values: {}, body: next.body?.example ?? '' })
              }
            />
            {busy ? (
              <Button variant="outline" onClick={() => running.current?.abort()}>
                Stop waiting
              </Button>
            ) : (
              <Button
                type="submit"
                variant="primary"
                disabled={!operation || Boolean(operation.problem)}
                leading={<SendHorizontal size={16} aria-hidden="true" />}
              >
                {principal.production ? 'Send in Production' : 'Send'}
              </Button>
            )}
          </div>
          {operation && (
            <>
              <p className={styles.address}>
                <MethodName method={operation.method} /> {base}
                {place}
              </p>
              {operation.help && (
                <p className={styles.help}>{operation.help.replaceAll('`', '')}</p>
              )}
              {operation.problem && (
                <Banner tone="amber" title="This one cannot be sent from here">
                  {operation.problem}
                </Banner>
              )}
              <ParameterFields
                key={operation.id}
                parameters={operation.parameters}
                values={values}
                missing={missing}
                onChange={change}
              />
              {operation.body && (
                <section aria-label="Body" className={styles.block}>
                  <div className={styles.heading}>
                    <h4>Body</h4>
                    {draft.body !== operation.body.example && (
                      <Button
                        size="sm"
                        variant="ghost"
                        leading={<RotateCcw size={16} aria-hidden="true" />}
                        onClick={() => {
                          setWrongBody(undefined);
                          setDraft({ ...draft, body: operation.body!.example });
                        }}
                      >
                        Back to the example
                      </Button>
                    )}
                  </div>
                  <JsonEditor
                    height={Math.min(
                      420,
                      Math.max(140, operation.body.example.split('\n').length * 19 + 40),
                    )}
                    value={draft.body}
                    onChange={(next) => {
                      setWrongBody(undefined);
                      setDraft((now) => ({ ...now, body: next }));
                    }}
                  />
                  {draft.body.includes(hidden) && (
                    <p className={styles.help}>
                      Secrets are not kept. Replace {hidden} before you send this again.
                    </p>
                  )}
                  {wrongBody && (
                    <p role="alert" className={styles.wrong}>
                      {wrongBody}
                    </p>
                  )}
                </section>
              )}
            </>
          )}
          <ProblemBanner title="The request did not reach the server" error={problem} />
        </form>
      </SectionCard>
      {answer && <AnswerCard answer={answer} />}
      {operation && place && (
        <SectionCard
          role="region"
          aria-label="The same request as code"
          title="The same request as code"
          description="With an API key instead of your sign-in. A key can only do what it was made for."
          link={{ label: 'Create an API key', href: '/api-keys?create=1' }}
        >
          <CodeSamples
            samples={requestCode(
              {
                method: operation.method,
                path: place,
                body: body.value,
                idempotent: values[idempotency]?.trim() || false,
              },
              base,
            )}
          />
        </SectionCard>
      )}
      <PastRequests
        userId={user.id}
        environment={principal.environmentId}
        onOpen={(past) =>
          show(draftFrom(operations, { method: past.method, path: past.address, body: past.body }))
        }
      />
      <p className={styles.help}>
        Files, streams and the addresses for subscribers are not listed here.{' '}
        {base && (
          <TextLink external href={`${base}/reference`}>
            See every endpoint in the reference
          </TextLink>
        )}
      </p>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<SendHorizontal size={18} aria-hidden="true" />}
        title={`Send this ${operation?.method} request?`}
        description={question?.reasons.join(' ') ?? ''}
        confirmLabel="Send it"
        confirmVariant={question?.danger ? 'danger' : 'primary'}
        cancelLabel="Go back"
        onConfirm={() => {
          void run();
        }}
      />
    </div>
  );
}
