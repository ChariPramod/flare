'use client';

import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useCallback, useState, type FormEvent, type ReactNode } from 'react';
import { people } from '../lib/contacts';
import styles from './audience-parts.module.css';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { SlidingHighlight } from './ds/motion';
import { PageHeader, type PageHeaderProps } from './ds/page-header';

const sections = [
  ['contacts', 'Contacts'],
  ['lists', 'Lists'],
  ['segments', 'Segments'],
  ['topics', 'Topics'],
  ['properties', 'Custom fields'],
] as const;
export type AudienceSection = (typeof sections)[number][0];

export function AudienceHeader({
  section,
  ...rest
}: Omit<PageHeaderProps, 'title' | 'tabs'> & { section: AudienceSection }) {
  return (
    <PageHeader
      {...rest}
      title="Contacts"
      tabs={
        <nav aria-label="Contacts sections" className={styles.tabs} data-tour="audience-sections">
          {sections.map(([key, label]) => (
            <Link
              key={key}
              href={`/audience/${key}`}
              aria-current={section === key ? 'page' : undefined}
              className={styles.tab}
            >
              {section === key && <SlidingHighlight group="audience" className={styles.line} />}
              <span className={styles.tabLabel}>{label}</span>
            </Link>
          ))}
        </nav>
      }
    />
  );
}

export { people };

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : 'That did not work. Try again.';

export function day(value: string) {
  const when = new Date(value);
  const sameYear = when.getFullYear() === new Date().getFullYear();
  return when.toLocaleDateString('en', {
    month: 'short',
    day: 'numeric',
    year: sameYear ? undefined : 'numeric',
  });
}

const audiencePaths = ['contact', 'audience-', 'platform/contacts', 'platform/segments'];
export function useAudienceReload() {
  const client = useQueryClient();
  return useCallback(
    () =>
      client.invalidateQueries({
        predicate: ({ queryKey: [kind, path] }) =>
          kind === 'api' &&
          typeof path === 'string' &&
          audiencePaths.some((start) => path.startsWith(start)),
      }),
    [client],
  );
}

export function useOpen<T>(initial: T) {
  const [state, setState] = useState({ open: false, item: initial });
  return {
    ...state,
    show: (item: T) => setState({ open: true, item }),
    hide: () => setState((now) => ({ ...now, open: false })),
  };
}

export function RetryBanner({
  error,
  children,
  retry,
}: {
  error: unknown;
  children: ReactNode;
  retry: () => void;
}) {
  return (
    <Banner
      tone="red"
      title={children}
      action={
        <Button variant="outline" size="sm" onClick={retry}>
          Try again
        </Button>
      }
    >
      {messageOf(error)}
    </Banner>
  );
}

export function FormDialog({
  open,
  onClose,
  title,
  description,
  submitLabel,
  submit,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: ReactNode;
  submitLabel: string;
  submit: (form: FormData) => Promise<void> | undefined;
  children: ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<unknown>();
  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    const form = event.currentTarget;
    const work = submit(new FormData(form));
    if (!work) {
      requestAnimationFrame(() =>
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    setBusy(true);
    setProblem(undefined);
    try {
      await work;
      onClose();
    } catch (error) {
      setProblem(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || busy) return;
        setProblem(undefined);
        onClose();
      }}
    >
      <DialogContent>
        <DialogHeader title={title} description={description} />
        <form noValidate className={styles.form} onSubmit={(event) => void onSubmit(event)}>
          <DialogBody>
            <div className={styles.fields}>
              {children}
              {problem !== undefined && <Banner tone="red">{messageOf(problem)}</Banner>}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={busy}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
