'use client';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { useReload, Waiting } from './content-parts';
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
import { Skeleton } from './ds/skeleton';
import { Field, Input } from './ds/text-field';
import { words } from './save-dock';
import styles from './template-list.module.css';

const StarterPicker = dynamic(() => import('./email-builder/starter-picker'), {
  ssr: false,
  loading: () => (
    <Waiting>
      <Skeleton width="100%" height={420} />
    </Waiting>
  ),
});

const htmlStarter = {
  subject: 'Hello {{first_name}}',
  html: '<h1>Hello {{first_name}}</h1><p>Your update goes here.</p><a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Manage preferences</a>',
};
export const identifierFrom = (name: string) =>
  name
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '')
    .slice(0, 100);

export const identifierProblem = (identifier: string) =>
  /^[a-z][a-z0-9_-]{1,99}$/.test(identifier)
    ? undefined
    : 'Use small letters, numbers, - and _, starting with a letter.';

export function CreateTemplate({ visual, onClose }: { visual: boolean; onClose: () => void }) {
  const reload = useReload('templates');
  const router = useRouter();
  const [name, setName] = useState('');
  const [typed, setTyped] = useState<string>();
  const [start, setStart] = useState(visual ? 'announcement' : 'html');
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const identifier = typed ?? identifierFrom(name);
  const nameError = name.trim() ? undefined : 'Give the template a name.';
  const identifierError = identifierProblem(identifier);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setChecked(true);
    if (nameError || identifierError) {
      event.currentTarget
        .querySelector<HTMLInputElement>(`[name="${nameError ? 'name' : 'identifier'}"]`)
        ?.focus();
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      const created =
        start === 'html'
          ? await api<{ id: string }>('platform/templates', 'POST', {
              name,
              alias: identifier,
              ...htmlStarter,
            })
          : await import('./email-builder/prepare').then(({ startFrom }) => {
              const { design, ...content } = startFrom(start);
              return api<{ id: string }>('templates', 'POST', {
                name,
                identifier,
                content,
                design,
              });
            });
      await reload('none');
      router.push(`/templates/${created.id}`);
    } catch (problem) {
      setError(problem);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent
        size={visual ? 'wide' : 'default'}
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader
          title="Create email template"
          description={
            visual
              ? 'Pick a starting point. You can change everything afterwards.'
              : 'It starts as a draft in HTML. The visual editor works in Development.'
          }
          closeDisabled={busy}
        />
        <form noValidate className={styles.form} onSubmit={(event) => void submit(event)}>
          <DialogBody>
            <div className={styles.stack}>
              {visual && <StarterPicker value={start} onChange={setStart} html />}
              <div className={styles.pair}>
                <Field label="Template name" error={checked ? nameError : undefined}>
                  <Input
                    name="name"
                    maxLength={120}
                    value={name}
                    placeholder="Monthly update"
                    onChange={(event) => setName(event.target.value)}
                  />
                </Field>
                <Field
                  label="Template identifier"
                  help="Filled in for you. Developers use it to find this template."
                  error={checked && !nameError ? identifierError : undefined}
                >
                  <Input
                    mono
                    name="identifier"
                    maxLength={100}
                    spellCheck={false}
                    autoCapitalize="none"
                    value={identifier}
                    placeholder="monthly-update"
                    onChange={(event) => setTyped(event.target.value)}
                  />
                </Field>
              </div>
              {Boolean(error) && <Banner tone="red">{words(error)}</Banner>}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={busy}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={busy}>
              Create template
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
