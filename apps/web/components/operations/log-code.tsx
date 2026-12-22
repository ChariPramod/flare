'use client';
import { SquareTerminal } from 'lucide-react';
import { requestCode, type ApiCall } from '../../lib/request-code';
import { consoleHref, useApiAddress } from '../api-request';
import { CodeSamples } from '../code-samples';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { ReadError, withCode } from '../monitoring/parts';
import { useCurl, type LogDetail } from './log-replay';
import styles from './operations.module.css';
import { keyIn, withPlaceholders } from './replay-data';

export const hasCode = ({ endpoint, api_key }: LogDetail) =>
  api_key !== null || !endpoint.startsWith('/v1/');

export function LogCode({ log }: { log: LogDetail }) {
  const query = useCurl(log.id);
  const address = useApiAddress();
  const call: ApiCall = {
    method: log.method as ApiCall['method'],
    path: log.endpoint,
    query: log.query as ApiCall['query'],
    body: log.request_body === null ? undefined : withPlaceholders(log.request_body),
  };
  const curl = query.data;
  const [node, , python] = requestCode(
    { ...call, idempotent: curl ? keyIn(curl.curl) : undefined },
    address,
  );
  return (
    <section className={styles.part} data-tour="logs-code">
      <div className={styles.partTop}>
        <h3>Run it yourself</h3>
        <Button
          size="sm"
          variant="ghost"
          href={consoleHref(call)}
          leading={<SquareTerminal size={16} aria-hidden="true" />}
        >
          Open in the API console
        </Button>
      </div>
      <ReadError query={query} />
      {!query.error && (
        <SkeletonSwap loading={query.isPending} skeleton={<SkeletonText lines={4} />}>
          {curl && (
            <div className={styles.part}>
              {curl.warning && <Banner tone="amber">{withCode(curl.warning)}</Banner>}
              <CodeSamples
                samples={[node, { name: 'cURL', language: 'bash', code: curl.curl }, python!]}
              />
              {curl.missing.length > 0 && (
                <p>
                  Flare does not store content or secrets. Fill in{' '}
                  {curl.missing.map((name, index) => (
                    <span key={name}>
                      {index > 0 && ', '}
                      <code>{name}</code>
                    </span>
                  ))}{' '}
                  before you run it.
                </p>
              )}
            </div>
          )}
        </SkeletonSwap>
      )}
    </section>
  );
}
