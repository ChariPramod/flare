'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAction, useApi, api } from '../lib/api';
import { Button, ErrorBox, Field, Loading, PageHeader } from './ui';
import { OperatorHealth } from './operator-health';
import { OperatorOrganization } from './operator-organization';
import { OperatorOrganizations } from './operator-organizations';
import { OperatorRoutePanel } from './operator-route-panel';
import styles from './operator.module.css';

export type OperatorView =
  { section: 'organizations'; id?: string } | { section: 'routes' } | { section: 'health' };
type OperatorSession = {
  user: { id: string; name: string; email: string };
  step_up_required: boolean;
  verified_until: string | null;
};
const sections = [
  { section: 'organizations', href: '/operator', label: 'Organizations' },
  { section: 'routes', href: '/operator/routes', label: 'Mail routes' },
  { section: 'health', href: '/operator/health', label: 'Platform health' },
] as const;

export function OperatorPage({ view }: { view: OperatorView }) {
  const session = useApi<OperatorSession>('operator/session', 15000);
  const router = useRouter();
  const client = useQueryClient();
  const rejected = Boolean(
    session.error && 'status' in session.error && session.error.status === 401,
  );
  useEffect(() => {
    if (rejected) {
      client.clear();
      router.replace('/login');
    }
  }, [rejected, client, router]);
  const proof = useAction('operator/step-up', 'POST', false, {
    successMessage: 'Operator access verified',
  });
  const [code, setCode] = useState('');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (session.isPending || rejected) return <Loading />;
  const locked =
    Boolean(session.error) ||
    !session.data ||
    session.data.step_up_required ||
    !session.data.verified_until ||
    Date.parse(session.data.verified_until) <= now;
  return (
    <main className="page">
      <Link href="/home" className="back-link">
        ← Workspace
      </Link>
      <PageHeader
        title="Platform console"
        description="Run Flare for your client organizations."
        actions={
          <Button
            onClick={() => {
              void api('operator/logout', 'POST', {}).finally(() => {
                location.assign('/login');
              });
            }}
          >
            Sign out
          </Button>
        }
      />
      <ErrorBox error={session.error} />
      {!session.data || session.error ? (
        <p>
          Platform access requires an allowlisted user with MFA enabled.{' '}
          <Link href="/login">Sign in</Link> or{' '}
          <Link href="/settings">manage account security</Link>.
        </p>
      ) : locked ? (
        <section className="panel">
          <h2>Verify operator access</h2>
          <p>
            Enter a fresh authenticator or recovery code. Verification lasts 15 minutes and applies
            only to this session.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              proof.mutate({ code }, { onSettled: () => setCode('') });
            }}
          >
            <Field
              label="Operator authenticator or recovery code"
              hint="A code you just used to sign in does not work twice. Wait for the next one."
            >
              <input
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                maxLength={128}
                required
              />
            </Field>
            <ErrorBox error={proof.error} />
            <Button className="primary" disabled={!code || proof.isPending}>
              Verify operator access
            </Button>
          </form>
        </section>
      ) : (
        <>
          <nav className="section-tabs" aria-label="Platform console">
            {sections.map((item) => (
              <Link
                key={item.section}
                href={item.href}
                className={item.section === view.section ? 'active' : ''}
                aria-current={item.section === view.section ? 'page' : undefined}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <p className={styles.verified}>
            <span>{session.data.user.email}</span>
            <span>
              Verified until {new Date(session.data.verified_until!).toLocaleTimeString()}
            </span>
          </p>
          {view.section === 'health' ? (
            <OperatorHealth />
          ) : view.section === 'routes' ? (
            <OperatorRoutePanel />
          ) : view.id ? (
            <OperatorOrganization key={view.id} id={view.id} />
          ) : (
            <OperatorOrganizations />
          )}
        </>
      )}
    </main>
  );
}
