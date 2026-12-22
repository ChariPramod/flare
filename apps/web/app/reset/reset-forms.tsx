'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { api, ApiError } from '../../lib/api';
import { Button, ErrorBox, Field } from '../../components/ui';
import styles from '../../components/public-entry.module.css';

const requestSchema = z.object({ email: z.string().email() });
const passwordSchema = z
  .object({ password: z.string().min(12).max(256), confirmation: z.string() })
  .refine((values) => values.password === values.confirmation, { path: ['confirmation'] });

export function RequestLink() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof requestSchema>>({ resolver: zodResolver(requestSchema) });
  const submit = handleSubmit(async (values) => {
    setError(undefined);
    try {
      await api('auth/password-reset', 'POST', values);
      setSent(true);
    } catch (error) {
      setError(error);
    }
  });
  return (
    <>
      <h1>{sent ? 'Check your email' : 'Forgot your password?'}</h1>
      <div role="status">
        {sent && (
          <p className={styles.description}>
            If an account uses this address, we sent a link. It works once, for one hour. If nothing
            arrives, check your spam folder.
          </p>
        )}
      </div>
      {!sent && (
        <>
          <p className={styles.description}>
            Enter the email address you sign in with. We will send you a link to choose a new
            password.
          </p>
          <form onSubmit={submit} noValidate aria-busy={isSubmitting || undefined}>
            <Field
              label="Work email"
              error={errors.email ? 'Enter a valid email address.' : undefined}
            >
              <input
                type="email"
                autoComplete="username"
                placeholder="you@company.com"
                disabled={isSubmitting}
                {...register('email')}
              />
            </Field>
            <ErrorBox error={error} />
            <Button type="submit" className="primary full" disabled={isSubmitting}>
              {isSubmitting ? 'Sending…' : 'Send reset link'}
            </Button>
          </form>
        </>
      )}
    </>
  );
}

export function NewPassword({ token }: { token: string }) {
  const router = useRouter();
  const [error, setError] = useState<unknown>();
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof passwordSchema>>({ resolver: zodResolver(passwordSchema) });
  const submit = handleSubmit(async ({ password }) => {
    setError(undefined);
    try {
      await api('auth/password-reset/confirm', 'POST', { token, password });
      router.replace('/login?reason=password-changed');
    } catch (error) {
      setError(error);
    }
  });
  if (error instanceof ApiError && error.status === 400)
    return (
      <div role="alert">
        <h1>This link no longer works</h1>
        <p className={styles.description}>
          A reset link works once, for one hour, and only the latest one you asked for is valid.
        </p>
        <Link className="button primary full" href="/reset">
          Request a new link
        </Link>
      </div>
    );
  return (
    <>
      <h1>Choose a new password</h1>
      <p className={styles.description}>
        You will be signed out everywhere, then you can sign in with the new password.
      </p>
      <form onSubmit={submit} noValidate aria-busy={isSubmitting || undefined}>
        <Field
          label="New password"
          hint="At least 12 characters."
          error={errors.password ? 'Use between 12 and 256 characters.' : undefined}
        >
          <input
            type="password"
            autoComplete="new-password"
            disabled={isSubmitting}
            {...register('password')}
          />
        </Field>
        <Field
          label="Confirm new password"
          error={errors.confirmation ? 'The two passwords do not match.' : undefined}
        >
          <input
            type="password"
            autoComplete="new-password"
            disabled={isSubmitting}
            {...register('confirmation')}
          />
        </Field>
        <ErrorBox error={error} />
        <Button type="submit" className="primary full" disabled={isSubmitting}>
          {isSubmitting ? 'Saving…' : 'Change password'}
        </Button>
      </form>
    </>
  );
}
