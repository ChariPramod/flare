'use client';
import { useApi, type Session } from '../lib/api';
import { hrefOf } from '../lib/connections';
import { requestCode } from '../lib/request-code';
import { useApiAddress } from './api-request';
import { CodeSamples } from './code-samples';
import { KeyValue, KeyValueList } from './ds/key-value-list';
import { formatNumber } from './ds/motion';
import { SkeletonSwap, SkeletonText } from './ds/skeleton';
import { TextLink } from './ds/text-link';
import { ProblemBanner, When } from './sending-parts';
import type { Domain } from './settings-key-create';
import type { ApiKey } from './settings-key-parts';
import styles from './settings.module.css';

export type Usage = {
  days: number;
  last_used_at: string | null;
  last_used_ip: string | null;
  requests: number;
  errors: number;
  sends?: number;
  by_endpoint?: { method: string; endpoint: string; requests: number; errors: number }[];
  last_error: {
    log_id: string;
    created_at: string;
    method: string;
    endpoint: string;
    status: number;
    message: string | null;
  } | null;
};

export const useKeyUsage = (id: string) => useApi<Usage>(`platform/api-keys/${id}/usage`);

export function KeyUsage({ item }: { item: ApiKey }) {
  const query = useKeyUsage(item.id);
  const usage = query.data;
  const failure = usage?.last_error;
  const mine = { filter: { api_key_id: item.id } };
  return (
    <section aria-label="Usage" className={styles.fields}>
      <SkeletonSwap
        loading={query.isPending}
        label="Loading the usage"
        skeleton={<SkeletonText lines={2} />}
      >
        <ProblemBanner
          title="The usage could not be loaded"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
        {usage && (
          <>
            <KeyValueList>
              <KeyValue label={`Requests, ${usage.days} days`}>
                {usage.requests ? (
                  <span className={styles.badges}>
                    <TextLink href={hrefOf('log', mine)}>
                      {`${formatNumber(usage.requests)} in total`}
                    </TextLink>
                    {usage.errors ? (
                      <TextLink
                        href={hrefOf('log', { filter: { view: 'errors', api_key_id: item.id } })}
                      >
                        {`${formatNumber(usage.errors)} failed`}
                      </TextLink>
                    ) : (
                      'none failed'
                    )}
                  </span>
                ) : (
                  'None yet'
                )}
              </KeyValue>
              <KeyValue label="Last used">
                {usage.last_used_at ? (
                  <>
                    <When at={usage.last_used_at} />
                    {usage.last_used_ip && ` from ${usage.last_used_ip}`}
                  </>
                ) : (
                  'Never'
                )}
              </KeyValue>
              {item.permission !== 'read_only' && usage.requests > 0 && (
                <KeyValue label="Emails">
                  <TextLink href={hrefOf('email', mine)}>What it sent</TextLink>
                </KeyValue>
              )}
              {failure && (
                <KeyValue label="Last failure">
                  <span className={styles.value}>
                    <TextLink href={hrefOf('log', { id: failure.log_id })}>
                      {`${failure.status} on ${failure.method} ${failure.endpoint}`}
                    </TextLink>
                    <span className={styles.quiet}>
                      {failure.message ?? 'The reason was not kept.'}{' '}
                      <When at={failure.created_at} />
                    </span>
                  </span>
                </KeyValue>
              )}
            </KeyValueList>
            {Boolean(usage.by_endpoint?.length) && (
              <div>
                <p className={styles.quiet}>What it calls most</p>
                <ul className={styles.calls}>
                  {usage.by_endpoint!.map(({ method, endpoint, requests, errors }) => (
                    <li key={`${method} ${endpoint}`}>
                      <span className={styles.code}>{`${method} ${endpoint}`}</span>
                      <span className={styles.quiet}>
                        {formatNumber(requests)}
                        {errors > 0 && `, ${formatNumber(errors)} failed`}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </SkeletonSwap>
    </section>
  );
}

export function KeyCode({ item, session }: { item: ApiKey; session: Session }) {
  const domains = useApi<Domain[]>('domains');
  const address = useApiAddress();
  const reads = item.permission === 'read_only';
  const domain =
    domains.data?.find(({ id }) => id === item.domain_id) ??
    domains.data?.find(({ status, sending }) => status === 'verified' && sending !== false);
  return (
    <section aria-label="Use this key" className={styles.samples}>
      <div className={styles.samplesHead}>
        <div>
          <h3>Use this key</h3>
          <p className={styles.quiet}>
            Put it in <code className={styles.code}>FLARE_API_KEY</code>. Flare only shows the first
            letters. If you lost the rest, rotate the key.
          </p>
        </div>
      </div>
      <CodeSamples
        samples={requestCode(
          reads
            ? { path: '/emails', query: { limit: 5 } }
            : {
                method: 'POST',
                path: '/emails',
                body: {
                  from: `hello@${domain?.name ?? 'yourcompany.com'}`,
                  to: session.user.email,
                  subject: 'First email from Flare',
                  text: 'It works.',
                },
                idempotent: true,
              },
          address,
        )}
      />
    </section>
  );
}
