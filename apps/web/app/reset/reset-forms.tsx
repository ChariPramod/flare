'use client';
import { zodResolver } from '@hookform/resolvers/zod';
import { ChevronLeft, KeyRound, LinkIcon, Mail, MailCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { Banner } from '../../components/ds/banner';
import { Button } from '../../components/ds/button';
import { Field, Input, PasswordInput } from '../../components/ds/text-field';
import { EntryPage } from '../../components/public-entry';
import entry from '../../components/public-entry.module.css';
import { api, ApiError } from '../../lib/api';

const requestSchema = z.object({ email: z.string().email() });
const passwordSchema = z
  .object({ password: z.string().min(12).max(256), confirmation: z.string() })
  .refine((values) => values.password === values.confirmation, { path: ['confirmation'] });

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

const signIn = (
  <Button variant="ghost" size="sm" href="/login" leading={<ChevronLeft aria-hidden="true" />}>
    Return to sign in
  </Button>
);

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
    } catch (problem) {
      setError(problem);
    }
  });
  return (
    <EntryPage
      icon={sent ? <MailCheck size={18} /> : <KeyRound size={18} />}
      title={sent ? 'Check your email' : 'Forgot your password?'}
      description={
        <span role="status">
          {sent
            ? 'If an account uses this address, we sent a link. It works once, for one hour. If nothing arrives, check your spam folder.'
            : 'Enter the email address you sign in with. We will send you a link to choose a new password.'}
        </span>
      }
      footnote={signIn}
    >
      {!sent && (
        <form
          method="post"
          className={entry.form}
          onSubmit={(event) => void submit(event)}
          noValidate
          aria-busy={isSubmitting || undefined}
        >
          <Field
            label="Work email"
            error={errors.email ? 'Enter a valid email address.' : undefined}
          >
            <Input
              type="email"
              size="lg"
              leading={<Mail size={16} aria-hidden="true" />}
              autoComplete="username"
              placeholder="you@company.com"
              readOnly={isSubmitting}
              {...register('email')}
            />
          </Field>
          {Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
          <Button
            type="submit"
            variant="primary"
            size="lg"
            className={entry.wide}
            loading={isSubmitting}
          >
            Send reset link
          </Button>
        </form>
      )}
    </EntryPage>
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
    } catch (problem) {
      setError(problem);
    }
  });
  if (error instanceof ApiError && error.status === 400)
    return (
      <EntryPage
        icon={<LinkIcon size={18} />}
        title={<span role="alert">This link no longer works</span>}
        description="A reset link works once, for one hour, and only the latest one you asked for is valid."
        footnote={signIn}
      >
        <div className={entry.form}>
          <Button variant="primary" size="lg" className={entry.wide} href="/reset">
            Request a new link
          </Button>
        </div>
      </EntryPage>
    );
  return (
    <EntryPage
      icon={<KeyRound size={18} />}
      title="Choose a new password"
      description="You will be signed out everywhere, then you can sign in with the new password."
      footnote={signIn}
    >
      <form
        method="post"
        className={entry.form}
        onSubmit={(event) => void submit(event)}
        noValidate
        aria-busy={isSubmitting || undefined}
      >
        <Field
          label="New password"
          help="At least 12 characters."
          error={errors.password ? 'Use between 12 and 256 characters.' : undefined}
        >
          <PasswordInput
            size="lg"
            autoComplete="new-password"
            readOnly={isSubmitting}
            {...register('password')}
          />
        </Field>
        <Field
          label="Confirm new password"
          error={errors.confirmation ? 'The two passwords do not match.' : undefined}
        >
          <PasswordInput
            size="lg"
            autoComplete="new-password"
            readOnly={isSubmitting}
            {...register('confirmation')}
          />
        </Field>
        {Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
        <Button
          type="submit"
          variant="primary"
          size="lg"
          className={entry.wide}
          loading={isSubmitting}
        >
          Change password
        </Button>
      </form>
    </EntryPage>
  );
}
