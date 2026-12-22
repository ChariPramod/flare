'use client';
import { useEffect, useRef } from 'react';
import { Badge, type Tone } from './ds/badge';
import { Banner } from './ds/banner';
import { ProgressRing } from './ds/progress-ring';
import { TextLink } from './ds/text-link';
import { WithCode } from './sending-parts';
import styles from './sending.module.css';

export type CheckResult = {
  score: number;
  findings: {
    id: string;
    severity: 'high' | 'medium' | 'low';
    title: string;
    detail: string;
    fix: string;
  }[];
  status: string;
  recipients: { address: string; status: string }[];
};
const severities: Record<'high' | 'medium' | 'low', { tone: Tone; name: string }> = {
  high: { tone: 'red', name: 'Fix this' },
  medium: { tone: 'amber', name: 'Worth fixing' },
  low: { tone: 'neutral', name: 'Small' },
};

const verdict = ({ findings }: CheckResult) =>
  findings.some(({ severity }) => severity === 'high')
    ? 'Fix the problems below before you send.'
    : findings.length
      ? 'It can go out. These changes would make it better.'
      : 'Nothing to fix.';

export function EmailCheck({ result }: { result: CheckResult }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  const { score, findings, recipients, status } = result;
  const skipped = recipients.filter((person) => person.status === 'suppressed');
  return (
    <div ref={ref} tabIndex={-1} role="region" aria-label="Email check" className={styles.check}>
      <div className={styles.score}>
        <ProgressRing
          size="lg"
          label="Check score"
          value={score}
          tone={score >= 80 ? 'sage' : score >= 50 ? 'amber' : 'red'}
        />
        <p>
          <strong>{score}</strong> out of 100
          <br />
          {verdict(result)}
        </p>
      </div>
      {status === 'held' && (
        <Banner tone="amber" title="This email would wait">
          A sending restriction applies right now. Flare keeps the email and sends it when the
          restriction is gone.
        </Banner>
      )}
      {skipped.length > 0 && (
        <Banner
          tone="amber"
          title={`${skipped.length} of ${recipients.length} recipients will not get it`}
        >
          {skipped.map(({ address }) => address).join(', ')} {skipped.length === 1 ? 'is' : 'are'}{' '}
          on your suppression list.{' '}
          <TextLink href="/suppressions" external variant="inherit">
            Open suppressions
          </TextLink>
        </Banner>
      )}
      {findings.length > 0 && (
        <ul aria-label="What to change" className={styles.findings}>
          {findings.map(({ id, severity, title, detail, fix }) => (
            <li key={id}>
              <div className={styles.between}>
                <h3>{title}</h3>
                <Badge tone={severities[severity].tone}>{severities[severity].name}</Badge>
              </div>
              <p>
                <WithCode text={detail} />
              </p>
              <p>
                <strong>What to do:</strong> <WithCode text={fix} />
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
