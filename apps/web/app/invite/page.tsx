'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { LinkIcon, UsersRound } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Banner } from '../../components/ds/banner';
import { Button } from '../../components/ds/button';
import { Skeleton, SkeletonSwap } from '../../components/ds/skeleton';
import { Field, Input, PasswordInput } from '../../components/ds/text-field';
import { TextLink } from '../../components/ds/text-link';
import { EntryPage } from '../../components/public-entry';
import entry from '../../components/public-entry.module.css';
import { api, ApiError, useApi, type Session } from '../../lib/api';

const schema = z.object({
  name: z.string().trim().min(1).max(120),
  password: z.string().min(12).max(256),
});
type NewAccount = z.infer<typeof schema>;

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<NewAccount>({ resolver: zodResolver(schema) });
  useEffect(() => {
    setToken(new URLSearchParams(location.search).get('token') ?? '');
  }, []);
  const loading = token === null || session.isPending;
  const sessionUnavailable = Boolean(
    session.error && (!('status' in session.error) || session.error.status !== 401),
  );
  const rejected = error instanceof ApiError && error.status === 400;
  const accept = async (account?: NewAccount) => {
    setBusy(true);
    setError(undefined);
    try {
      await api(session.data ? 'team/accept-invite' : 'auth/accept-invite', 'POST', {
        ...account,
        token,
      });
      if (session.data) await openJoinedWorkspace(session.data).catch(() => undefined);
      router.replace('/');
      router.refresh();
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy(false);
    }
  };
  const signOut = () => {
    setError(undefined);
    void api('auth/logout', 'POST', {}).then(() => session.refetch(), setError);
  };
  if (token === '')
    return (
      <EntryPage
        icon={<LinkIcon size={18} />}
        title="Invitation link missing"
        description="Open the complete link from your invitation, or ask your workspace owner to send a new one."
      >
        <div className={entry.form}>
          <Button variant="primary" size="lg" className={entry.wide} href="/login">
            Return to sign in
          </Button>
        </div>
      </EntryPage>
    );
  return (
    <EntryPage
      icon={<UsersRound size={18} />}
      title="Join your team"
      description={
        session.data
          ? 'Accept to add this workspace to your account.'
          : 'Choose a password and you are in. You sign in with the email address that was invited.'
      }
      footnote={
        !loading &&
        !sessionUnavailable && (
          <span>
            {session.data ? 'Invited with another address?' : 'Already have an account?'}{' '}
            {session.data ? (
              <TextLink disabled={busy} onClick={signOut}>
                Sign out
              </TextLink>
            ) : (
              <TextLink href={`/login?next=${encodeURIComponent(`/invite?token=${token}`)}`}>
                Sign in first
              </TextLink>
            )}
            .
          </span>
        )
      }
    >
      <SkeletonSwap
        loading={loading}
        label="Checking your account"
        skeleton={
          <div className={entry.form}>
            <Skeleton height={64} />
            <Skeleton height={64} />
            <Skeleton shape="pill" height={44} />
          </div>
        }
      >
        {sessionUnavailable ? (
          <div className={entry.form}>
            <Banner tone="red" title={words(session.error)}>
              We could not check your account. Retry before accepting this invitation.
            </Banner>
            <Button
              variant="outline"
              size="lg"
              className={entry.wide}
              loading={session.isFetching}
              onClick={() => void session.refetch()}
            >
              Retry account check
            </Button>
          </div>
        ) : (
          <form
            method="post"
            className={entry.form}
            noValidate
            aria-busy={busy || undefined}
            onSubmit={(event) => {
              event.preventDefault();
              if (busy) return;
              if (session.data) void accept();
              else void handleSubmit(accept)(event);
            }}
          >
            {session.data ? (
              <p className={entry.note}>
                You are signed in as <strong>{session.data.user.email}</strong>.
              </p>
            ) : (
              <>
                <Field label="Your name" error={errors.name ? 'Enter your name.' : undefined}>
                  <Input
                    size="lg"
                    maxLength={120}
                    autoComplete="name"
                    readOnly={busy}
                    {...register('name')}
                  />
                </Field>
                <Field
                  label="Create password"
                  help="At least 12 characters."
                  error={errors.password ? 'Use between 12 and 256 characters.' : undefined}
                >
                  <PasswordInput
                    size="lg"
                    autoComplete="new-password"
                    readOnly={busy}
                    {...register('password')}
                  />
                </Field>
              </>
            )}
            {Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
            {rejected && (
              <p className={entry.note}>
                A link works once, for seven days, and only for the address it was sent to. If yours
                no longer works, ask your workspace owner for a new one.
              </p>
            )}
            <Button type="submit" variant="primary" size="lg" className={entry.wide} loading={busy}>
              Accept invitation
            </Button>
          </form>
        )}
      </SkeletonSwap>
    </EntryPage>
  );
}
