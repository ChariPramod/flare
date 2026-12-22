'use client';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, LogOut, Moon, ShieldCheck, Sun } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { api, useAction, useApi } from '../lib/api';
import { BrandMark } from './brand-mark';
import { Badge } from './ds/badge';
import { Button, IconButton } from './ds/button';
import { Card, CardHeader } from './ds/card';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { IconSwap } from './ds/motion';
import { Field, Input } from './ds/text-field';
import { Tooltip } from './ds/tooltip';
import { OperatorHealth } from './operator-health';
import { OperatorOrganization } from './operator-organization';
import { OperatorOrganizations } from './operator-organizations';
import { Waiting } from './operator-parts';
import { OperatorRoutePanel } from './operator-route-panel';
import { message } from './sending-parts';
import { clock } from './side-panel/sections/numbers';
import { useTheme } from './theme-provider';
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
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (session.isPending || rejected)
    return (
      <Frame>
        <div className={styles.gate}>
          <Waiting label="Checking your access" />
        </div>
      </Frame>
    );
  if (!session.data || session.error)
    return (
      <Frame>
        <div className={styles.gate}>
          <EmptyState
            kind="failure"
            headingLevel={2}
            picture={<EmptyPicture name="keys" />}
            title="This area is for the hosting team"
            action={
              <Button href="/home" variant="primary">
                Back to your workspace
              </Button>
            }
            secondary={
              <Button
                variant="ghost"
                loading={session.isFetching}
                onClick={() => void session.refetch()}
              >
                Try again
              </Button>
            }
          >
            {message(session.error).replace(/\.?$/, '.')} Access needs an approved account with{' '}
            <Link href="/settings/security">two-factor authentication</Link>.
          </EmptyState>
        </div>
      </Frame>
    );
  const { step_up_required, verified_until, user } = session.data;
  if (step_up_required || !verified_until || Date.parse(verified_until) <= now)
    return (
      <Frame signedIn>
        <Verify />
      </Frame>
    );
  return (
    <Frame signedIn view={view} email={user.email} until={verified_until}>
      {view.section === 'health' ? (
        <OperatorHealth />
      ) : view.section === 'routes' ? (
        <OperatorRoutePanel />
      ) : view.id ? (
        <OperatorOrganization key={view.id} id={view.id} />
      ) : (
        <OperatorOrganizations />
      )}
    </Frame>
  );
}

function Frame({
  view,
  signedIn = false,
  email,
  until,
  children,
}: {
  view?: OperatorView;
  signedIn?: boolean;
  email?: string;
  until?: string;
  children: ReactNode;
}) {
  const { theme, toggleTheme } = useTheme();
  return (
    <div className={styles.shell}>
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>
      <header className={styles.top}>
        <div aria-hidden="true" className={styles.edge} />
        <div className={styles.bar}>
          <span className={styles.brand}>
            <span className={styles.mark}>
              <BrandMark />
            </span>
            Flare
            <Badge variant="outline" icon={<ShieldCheck size={12} />}>
              Hosting team
            </Badge>
          </span>
          {view && (
            <nav aria-label="Platform console" className={styles.sections}>
              {sections.map((item) => (
                <Link
                  key={item.section}
                  href={item.href}
                  aria-current={item.section === view.section ? 'page' : undefined}
                  className={styles.section}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          )}
          <div className={styles.actions}>
            {until && (
              <span className={styles.until} title={email}>
                Verified until <time dateTime={until}>{clock(new Date(until))}</time>
              </span>
            )}
            <Button
              href="/home"
              variant="ghost"
              size="sm"
              aria-label="Workspace"
              leading={<ArrowLeft size={16} aria-hidden="true" />}
            >
              <span className={styles.toWorkspace}>Workspace</span>
            </Button>
            <Tooltip label={theme === 'light' ? 'Dark theme' : 'Light theme'} side="bottom">
              <IconButton label="Toggle color theme" size="sm" onClick={toggleTheme}>
                <IconSwap
                  active={theme === 'dark'}
                  icon={<Moon aria-hidden="true" />}
                  activeIcon={<Sun aria-hidden="true" />}
                />
              </IconButton>
            </Tooltip>
            {signedIn && (
              <Tooltip label="Sign out" side="bottom">
                <IconButton
                  label="Sign out"
                  size="sm"
                  onClick={() => {
                    void api('operator/logout', 'POST', {}).finally(() => {
                      location.assign('/login');
                    });
                  }}
                >
                  <LogOut aria-hidden="true" />
                </IconButton>
              </Tooltip>
            )}
          </div>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className={styles.main}>
        {children}
      </main>
    </div>
  );
}

function Verify() {
  const proof = useAction('operator/step-up', 'POST', false, {
    successMessage: 'Operator access verified',
  });
  const [code, setCode] = useState('');
  return (
    <div className={styles.gate}>
      <Card>
        <CardHeader
          title="Verify operator access"
          description="Enter a fresh code. It opens this area for 15 minutes, in this session only."
        />
        <form
          method="post"
          noValidate
          className={styles.fields}
          onSubmit={(event) => {
            event.preventDefault();
            if (code) proof.mutate({ code: code.trim() }, { onSettled: () => setCode('') });
          }}
        >
          <Field
            label="Operator authenticator or recovery code"
            help="A code you just used to sign in does not work twice. Wait for the next one."
            error={proof.error && <span role="alert">{proof.error.message}</span>}
          >
            <Input
              mono
              autoFocus
              autoComplete="one-time-code"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={128}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          <Button type="submit" variant="primary" disabled={!code} loading={proof.isPending}>
            Verify operator access
          </Button>
        </form>
      </Card>
    </div>
  );
}
