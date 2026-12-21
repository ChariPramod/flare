'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError, useApi, type Session } from '../../lib/api';
import { Button, ErrorBox, Field, Loading } from '../../components/ui';
import styles from '../../components/public-entry.module.css';

async function openJoinedWorkspace(before: Session) {
  const after = await api<Session>('session');
  const joined = after.organizations.find(
    ({ id }) => !before.organizations.some((organization) => organization.id === id),
  );
  const environment = joined?.environments[0];
  if (joined && environment)
    await api('session/switch', 'POST', { orgId: joined.id, environmentId: environment.id });
}

export default function Invite() {
  const session = useApi<Session>('session');
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null),
    [error, setError] = useState<unknown>(),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    setToken(new URLSearchParams(location.search).get('token') ?? '');
  }, []);
  const sessionUnavailable = Boolean(
    session.error && (!('status' in session.error) || session.error.status !== 401),
  );
  const signIn = `/login?next=${encodeURIComponent(`/invite?token=${token}`)}`;
  const rejected = error instanceof ApiError && error.status === 400;
  const accept = async (data: Record<string, FormDataEntryValue>) => {
    setBusy(true);
    setError(undefined);
    try {
      await api(session.data ? 'team/accept-invite' : 'auth/accept-invite', 'POST', {
        ...data,
        token,
      });
      if (session.data) await openJoinedWorkspace(session.data).catch(() => undefined);
      router.replace('/');
      router.refresh();
    } catch (error) {
      setError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="Flare home">
          Flare<span>BY PARETO LABS</span>
        </Link>
        <span className={styles.eyebrow}>WORKSPACE INVITATION</span>
      </header>
      <section className={styles.card}>
        <p className={styles.eyebrow}>BETTER TOGETHER</p>
        <h1>Join your team</h1>
        <p className={styles.description}>
          {session.data
            ? 'Accept to add this workspace to your account.'
            : 'Choose a password and you are in. You sign in with the email address that was invited.'}
        </p>
        {token === null || session.isPending ? (
          <Loading />
        ) : !token ? (
          <div role="alert">
            <h2>Invitation link missing</h2>
            <p>
              Open the complete link from your invitation, or ask your workspace owner to send a new
              one.
            </p>
            <Link href="/login">Return to sign in</Link>
          </div>
        ) : sessionUnavailable ? (
          <div>
            <ErrorBox error={session.error} />
            <p>We couldn’t check your account. Retry before accepting this invitation.</p>
            <Button
              type="button"
              disabled={session.isFetching}
              onClick={() => void session.refetch()}
            >
              Retry account check
            </Button>
          </div>
        ) : (
          <form
            aria-busy={busy || undefined}
            onSubmit={(event) => {
              event.preventDefault();
              if (!busy) void accept(Object.fromEntries(new FormData(event.currentTarget)));
            }}
          >
            {session.data ? (
              <p className={styles.account}>
                You are signed in as <strong>{session.data.user.email}</strong>.
              </p>
            ) : (
              <>
                <Field label="Your name">
                  <input name="name" required maxLength={120} autoComplete="name" disabled={busy} />
                </Field>
                <Field label="Create password" hint="At least 12 characters.">
                  <input
                    name="password"
                    type="password"
                    required
                    minLength={12}
                    maxLength={256}
                    autoComplete="new-password"
                    disabled={busy}
                  />
                </Field>
              </>
            )}
            <ErrorBox error={error} />
            {rejected && (
              <p className={`small muted ${styles.account}`}>
                A link works once, for seven days, and only for the address it was sent to. If yours
                no longer works, ask your workspace owner for a new one.
              </p>
            )}
            <Button className="primary full" disabled={busy}>
              {busy ? 'Joining…' : 'Accept invitation'}
            </Button>
          </form>
        )}
        {token && !sessionUnavailable && !session.isPending && (
          <p className={`small muted ${styles.aside}`}>
            {session.data ? 'Invited with another address?' : 'Already have an account?'}{' '}
            {session.data ? (
              <button
                type="button"
                className={styles.textButton}
                disabled={busy}
                onClick={() => {
                  setError(undefined);
                  void api('auth/logout', 'POST', {}).then(() => session.refetch(), setError);
                }}
              >
                Sign out
              </button>
            ) : (
              <Link className="strong" href={signIn}>
                Sign in first
              </Link>
            )}
            .
          </p>
        )}
      </section>
      <footer className={styles.footer}>Your next chapter starts with a conversation.</footer>
    </main>
  );
}
