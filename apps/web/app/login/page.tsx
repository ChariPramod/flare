'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { ArrowRight, ChevronLeft, Mail, ShieldCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Banner } from '../../components/ds/banner';
import { Button, buttonLook } from '../../components/ds/button';
import { Magnetic } from '../../components/ds/motion';
import { OtpInput } from '../../components/ds/otp-input';
import { Field, Input, PasswordInput } from '../../components/ds/text-field';
import { TextLink } from '../../components/ds/text-link';
import { EntryPage } from '../../components/public-entry';
import entry from '../../components/public-entry.module.css';
import { api, ApiError, useApi } from '../../lib/api';
import styles from './login.module.css';

const schema = z.object({ email: z.string().email(), password: z.string().min(1) });
type Step = 'password' | 'code' | 'recovery';
type Accepted = { operator_only?: boolean };

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

export default function Login() {
  const router = useRouter();
  const config = useApi<{ oidc_url: string | null }>('auth/config');
  const [exchange, setExchange] = useState('');
  const [next, setNext] = useState('/');
  const [reason, setReason] = useState<string | null>(null);
  const [step, setStep] = useState<Step>('password');
  const [moved, setMoved] = useState(false);
  const [code, setCode] = useState('');
  const [refused, setRefused] = useState(false);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const {
    register,
    handleSubmit,
    getValues,
    resetField,
    setFocus,
    formState: { errors },
  } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: { email: '', password: '' },
  });
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    setReason(params.get('reason'));
    setExchange(params.get('code') ?? '');
    const target = params.get('next');
    if (target?.startsWith('/invite?')) setNext(target);
    if (params.has('code')) history.replaceState(null, '', '/login');
  }, []);
  useEffect(() => {
    if (moved && step === 'password') setFocus('email');
  }, [moved, step, setFocus]);
  const go = (to: Step) => {
    setStep(to);
    setMoved(true);
    setCode('');
    setRefused(false);
    setError(undefined);
  };
  const send = async (request: () => Promise<Accepted>, onFailure: (problem: unknown) => void) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setRefused(false);
    setError(undefined);
    try {
      const result = await request();
      router.replace(result.operator_only ? '/operator' : next);
      router.refresh();
    } catch (problem) {
      onFailure(problem);
      setBusy(false);
    } finally {
      sending.current = false;
    }
  };
  const signIn = handleSubmit((values) =>
    send(
      () => api<Accepted>('auth/login', 'POST', values),
      (problem) => {
        const needsCode =
          problem instanceof ApiError &&
          problem.status === 401 &&
          /recovery code/i.test(problem.message);
        if (needsCode) go('code');
        else setError(problem);
      },
    ),
  );
  const confirm = (value: string) =>
    send(
      () => api<Accepted>('auth/login', 'POST', { ...getValues(), code: value.trim() }),
      (problem) => {
        if (problem instanceof ApiError && problem.status === 401) {
          setCode('');
          setRefused(true);
        } else setError(problem);
      },
    );
  const complete = (event: FormEvent) => {
    event.preventDefault();
    void send(
      () =>
        api<Accepted>('auth/exchange', 'POST', {
          code: exchange,
          ...(code ? { mfa_code: code } : {}),
        }),
      setError,
    );
  };
  const problem = Boolean(error) && <Banner tone="red">{words(error)}</Banner>;

  if (exchange)
    return (
      <EntryPage
        title="Welcome back"
        description="Finish your single sign-on."
        footnote={
          <Button variant="ghost" size="sm" onClick={() => setExchange('')}>
            Return to sign in
          </Button>
        }
      >
        <form
          method="post"
          className={entry.form}
          noValidate
          aria-busy={busy || undefined}
          onSubmit={complete}
        >
          <Field
            label="Authenticator or recovery code"
            help="Leave empty if you have not enabled two-factor authentication."
          >
            <Input
              size="lg"
              autoComplete="one-time-code"
              disabled={busy}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          {problem}
          <Button type="submit" variant="primary" size="lg" className={entry.wide} loading={busy}>
            Complete SSO sign-in
          </Button>
          <p className={entry.note}>
            This sign-in link is valid for one minute and one attempt. Restart SSO if it expires.
          </p>
        </form>
      </EntryPage>
    );

  if (step !== 'password') {
    const recovery = step === 'recovery';
    return (
      <EntryPage
        key={step}
        arriving
        className={styles.card}
        icon={<ShieldCheck size={18} />}
        title={recovery ? 'Use a recovery code' : 'Enter your code'}
        description={
          recovery
            ? 'Each code you saved when you set up two-factor authentication works once.'
            : `Open your authenticator app and find the code for ${getValues('email')}.`
        }
        footnote={
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            leading={<ChevronLeft aria-hidden="true" />}
            onClick={() => {
              resetField('password');
              go('password');
            }}
          >
            Use another email
          </Button>
        }
      >
        <form
          method="post"
          className={entry.form}
          noValidate
          aria-busy={busy || undefined}
          onSubmit={(event) => {
            event.preventDefault();
            if (code.trim()) void confirm(code);
          }}
        >
          <Field
            label={recovery ? 'Recovery code' : 'Six-digit code'}
            error={refused ? 'That code was not accepted. Try another one.' : undefined}
          >
            {recovery ? (
              <Input
                size="lg"
                mono
                autoFocus
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                readOnly={busy}
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            ) : (
              <OtpInput
                className={entry.code}
                autoFocus
                value={code}
                onValueChange={setCode}
                onComplete={(value) => void confirm(value)}
              />
            )}
          </Field>
          {problem}
          <Button
            type="submit"
            variant="primary"
            size="lg"
            className={entry.wide}
            loading={busy}
            disabled={recovery ? !code.trim() : code.length < 6}
          >
            Continue
          </Button>
          <TextLink
            variant="quiet"
            className={entry.center}
            disabled={busy}
            onClick={() => go(recovery ? 'code' : 'recovery')}
          >
            {recovery ? 'Use your authenticator app' : 'Use a recovery code'}
          </TextLink>
        </form>
      </EntryPage>
    );
  }

  return (
    <EntryPage
      key={step}
      arriving={moved}
      className={styles.card}
      title="Welcome back"
      description="Sign in to your workspace."
      footnote={<span>New here? Your workspace owner can invite you.</span>}
    >
      <form
        method="post"
        className={entry.form}
        noValidate
        aria-busy={busy || undefined}
        onSubmit={(event) => void signIn(event)}
      >
        {reason === 'session-expired' && (
          <Banner tone="amber">
            Your session has ended. Sign in again to return to your workspace.
          </Banner>
        )}
        {reason === 'password-changed' && (
          <Banner tone="sage">Password changed. Sign in with your new password.</Banner>
        )}
        <Field label="Work email" error={errors.email ? 'Enter a valid email address.' : undefined}>
          <Input
            type="email"
            size="lg"
            leading={<Mail size={16} aria-hidden="true" />}
            autoComplete="username"
            placeholder="you@company.com"
            readOnly={busy}
            {...register('email')}
          />
        </Field>
        <div className={entry.beside}>
          <Field label="Password" error={errors.password ? 'Enter your password.' : undefined}>
            <PasswordInput size="lg" readOnly={busy} {...register('password')} />
          </Field>
          <TextLink variant="quiet" href="/reset">
            Forgot password?
          </TextLink>
        </div>
        {problem}
        <div className={entry.submit}>
          <Magnetic disabled={busy}>
            <Button
              type="submit"
              variant="primary"
              size="lg"
              className={entry.wide}
              loading={busy}
              trailing={<ArrowRight aria-hidden="true" />}
            >
              <span data-magnetic-label>Sign in</span>
            </Button>
          </Magnetic>
        </div>
        {config.data?.oidc_url && (
          <a {...buttonLook('outline', 'lg', entry.wide)} href={config.data.oidc_url}>
            Continue with SSO
          </a>
        )}
        {config.error && (
          <Banner
            action={
              <Button
                variant="outline"
                size="xs"
                loading={config.isFetching}
                onClick={() => void config.refetch()}
              >
                Retry sign-in options
              </Button>
            }
          >
            Single sign-on options could not be loaded. You can retry or use your password.
          </Banner>
        )}
      </form>
    </EntryPage>
  );
}
