'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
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
import { roles } from '../../components/navigation';
import entry from '../../components/public-entry.module.css';
import { api, ApiError, date, useApi, type Session } from '../../lib/api';

const schema = z.object({
  name: z.string().trim().min(1).max(120),
  password: z.string().min(12).max(256),
});
type NewAccount = z.infer<typeof schema>;
type Invitation = {
  organization: string;
  email: string;
  role: string;
  expires_at: string;
  has_account: boolean;
};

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
  const invitation = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => api<Invitation>('auth/invitation', 'POST', { token }),
    enabled: Boolean(token),
    retry: false,
  });
  const invited = invitation.data;
  const loading = token === null || session.isPending || invitation.isPending;
  const sessionUnavailable = Boolean(
    session.error && (!('status' in session.error) || session.error.status !== 401),
  );
  const rejected = error instanceof ApiError && error.status === 400;
  const ended =
    invitation.error instanceof ApiError && [400, 404].includes(invitation.error.status);
  const otherPerson = Boolean(
    session.data &&
    invited &&
    session.data.user.email.toLowerCase() !== invited.email.toLowerCase(),
  );
  const signInFirst = Boolean(invited?.has_account && !session.data && !sessionUnavailable);
  const signIn = `/login?next=${encodeURIComponent(`/invite?token=${token}`)}`;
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
  if (ended)
    return (
      <EntryPage
        icon={<LinkIcon size={18} />}
        title="This invitation no longer works"
        description="It was used, revoked or replaced by a newer one, or its seven days are over. Ask the person who invited you for a new link."
      >
        <div className={entry.form}>
          <Button variant="primary" size="lg" className={entry.wide} href="/login">
            Go to sign in
          </Button>
        </div>
      </EntryPage>
    );
  return (
    <EntryPage
      icon={<UsersRound size={18} />}
      title={invited ? `Join ${invited.organization}` : 'Join your team'}
      description={
        invited
          ? `This invitation is for ${invited.email}.`
          : session.data
            ? 'Accept to add this workspace to your account.'
            : 'Choose a password and you are in. You sign in with the email address that was invited.'
      }
      footnote={
        !loading &&
        !sessionUnavailable &&
        !signInFirst &&
        !otherPerson && (
          <span>
            {session.data ? 'Invited with another address?' : 'Already have an account?'}{' '}
            {session.data ? (
              <TextLink disabled={busy} onClick={signOut}>
                Sign out
              </TextLink>
            ) : (
              <TextLink href={signIn}>Sign in first</TextLink>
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
        ) : signInFirst || otherPerson ? (
          <div className={entry.form}>
            {invited && <Offer {...invited} />}
            <p className={entry.note}>
              {otherPerson ? (
                <>
                  You are signed in as <strong>{session.data?.user.email}</strong>. Sign out, then
                  open this page again as {invited?.email}.
                </>
              ) : (
                'This address already has a Flare account. Sign in, and you come back here to accept.'
              )}
            </p>
            {Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
            {otherPerson ? (
              <Button variant="primary" size="lg" className={entry.wide} onClick={signOut}>
                Sign out
              </Button>
            ) : (
              <Button variant="primary" size="lg" className={entry.wide} href={signIn}>
                Sign in to accept
              </Button>
            )}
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
            {invited && <Offer {...invited} />}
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

function Offer({ role, expires_at }: Invitation) {
  const known = roles[role];
  return (
    <p className={entry.note}>
      {known && (
        <>
          Your role will be <strong>{known.label}</strong>. {known.help}{' '}
        </>
      )}
      The link works until {date(expires_at)}.
    </p>
  );
}
