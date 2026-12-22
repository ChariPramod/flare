'use client';
import { useRef, useState, type FormEvent } from 'react';
import { api, pretty, useApi, type Session } from '../lib/api';
import { Failure, Waiting } from './content-parts';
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
import { SkeletonText } from './ds/skeleton';
import { TagInput } from './ds/tag-input';
import { emailProblem } from './ds/tags';
import { Field, Input } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { TextLink } from './ds/text-link';
import { words } from './save-dock';
import {
  missingWords,
  type MissingVariable,
  type VariableList,
  type VariableType,
} from './template-model';
import styles from './template-pages.module.css';

type Result = {
  data: { id: string; warnings?: string[] }[];
  missing_variables: MissingVariable[];
};
type Domain = { name: string; status: string };

const asText = (value: unknown) =>
  value === null || value === undefined
    ? ''
    : typeof value === 'object'
      ? pretty(value)
      : String(value);

function readValue(text: string, type: VariableType): unknown {
  if (type === 'string') return text;
  if (type === 'number') {
    const value = Number(text);
    if (!text.trim() || Number.isNaN(value)) throw new Error('Write a number.');
    return value;
  }
  const value: unknown = JSON.parse(text);
  if (type === 'boolean' && typeof value !== 'boolean') throw new Error('Write true or false.');
  if (type === 'list' && !Array.isArray(value)) throw new Error('Write a list, such as [1, 2].');
  if (type === 'object' && (typeof value !== 'object' || !value || Array.isArray(value)))
    throw new Error('Write an object, such as {"name": "Alex"}.');
  return value;
}

function problemOf(text: string, type: VariableType) {
  if (!text.trim()) return undefined;
  try {
    readValue(text, type);
    return undefined;
  } catch (problem) {
    return problem instanceof SyntaxError ? 'This is not valid JSON.' : words(problem);
  }
}

function senderProblem(text: string) {
  if (!text.trim()) return 'Enter the sender address.';
  const address = text.match(/<([^<>]+)>\s*$/)?.[1] ?? text.trim();
  return emailProblem(address) ?? undefined;
}

export function TestTemplate({
  id,
  version,
  from,
  open,
  onClose,
}: {
  id: string;
  version?: number;
  from: string | null;
  open: boolean;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent>
        <DialogHeader
          title="Send a test"
          description="A real email with [TEST] before the subject. It counts towards your sending limits."
          closeDisabled={busy}
        />
        <Loader id={id} version={version} from={from} busy={busy} onBusy={setBusy} />
      </DialogContent>
    </Dialog>
  );
}

type FormProps = {
  id: string;
  version?: number;
  from: string | null;
  busy: boolean;
  onBusy: (busy: boolean) => void;
};

function Loader(props: FormProps) {
  const { id, version, from } = props;
  const variables = useApi<VariableList>(
    `platform/templates/${id}/variables${version ? `?version=${version}` : ''}`,
  );
  const session = useApi<Session>('session');
  const domains = useApi<Domain[]>('domains');
  if (variables.error)
    return (
      <DialogBody>
        <Failure
          error={variables.error}
          what="The variables"
          onRetry={() => void variables.refetch()}
        />
      </DialogBody>
    );
  if (!variables.data || session.isPending || (!from && domains.isPending))
    return (
      <DialogBody>
        <Waiting>
          <SkeletonText lines={6} />
        </Waiting>
      </DialogBody>
    );
  const ready = domains.data?.find(({ status }) => status === 'verified');
  return (
    <TestForm
      {...props}
      list={variables.data}
      sender={from ?? (ready ? `hello@${ready.name}` : '')}
      self={session.data?.user.email}
    />
  );
}

function TestForm({
  id,
  version,
  busy,
  onBusy,
  list,
  sender,
  self,
}: FormProps & { list: VariableList; sender: string; self?: string }) {
  const [to, setTo] = useState(self ? [self] : []);
  const [from, setFrom] = useState(sender);
  const [values, setValues] = useState(() =>
    Object.fromEntries(list.data.map(({ key }) => [key, asText(list.example[key])])),
  );
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<Result>();
  const sent = useRef({ body: '', key: '' });
  const toProblem = !to.length
    ? 'Add at least one address.'
    : to.some((address) => emailProblem(address))
      ? 'Correct the marked address.'
      : undefined;
  const fromProblem = senderProblem(from);
  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    setChecked(true);
    const form = event.currentTarget;
    if (
      toProblem ||
      fromProblem ||
      list.data.some(({ key, type }) => problemOf(values[key]!, type))
    ) {
      requestAnimationFrame(() =>
        form.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
      );
      return;
    }
    const body = {
      to,
      from: from.trim(),
      ...(version && { version }),
      variables: Object.fromEntries(
        list.data.flatMap(({ key, type }) =>
          values[key]!.trim() ? [[key, readValue(values[key]!, type)]] : [],
        ),
      ),
    };
    const text = JSON.stringify(body);
    if (sent.current.body !== text) sent.current = { body: text, key: crypto.randomUUID() };
    onBusy(true);
    setError(undefined);
    try {
      setResult(await api<Result>(`platform/templates/${id}/test`, 'POST', body, sent.current.key));
      sent.current = { body: '', key: '' };
    } catch (problem) {
      setError(problem);
    } finally {
      onBusy(false);
    }
  };
  if (result) {
    const missing = missingWords(result.missing_variables);
    const warnings = result.data.flatMap(({ warnings = [] }) => warnings);
    return (
      <>
        <DialogBody>
          <div className={styles.stack}>
            <Banner tone="sage" title={`On its way to ${to.join(', ')}`}>
              {result.data.length === 1 ? (
                <TextLink href={`/emails/${result.data[0]!.id}`}>Follow this email</TextLink>
              ) : (
                <TextLink href="/emails">Follow these emails</TextLink>
              )}
            </Banner>
            {missing.length > 0 && (
              <Banner
                tone="amber"
                title={
                  missing.length === 1
                    ? 'One variable had no value'
                    : `${missing.length} variables had no value`
                }
              >
                <MissingList rows={missing} />
              </Banner>
            )}
            {warnings.map((warning) => (
              <Banner key={warning} tone="amber">
                {warning}
              </Banner>
            ))}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => setResult(undefined)}>
            Send another
          </Button>
          <DialogClose asChild>
            <Button variant="primary">Done</Button>
          </DialogClose>
        </DialogFooter>
      </>
    );
  }
  return (
    <form noValidate className={styles.form} onSubmit={(event) => void send(event)}>
      <DialogBody>
        <div className={styles.stack}>
          <Field label="Send to" help="Up to 3 addresses." error={checked ? toProblem : undefined}>
            <TagInput label="Send to" values={to} max={3} disabled={busy} onValuesChange={setTo} />
          </Field>
          <Field
            label="From"
            help="An address on a domain you verified."
            error={checked ? fromProblem : undefined}
          >
            <Input
              name="from"
              inputMode="email"
              value={from}
              placeholder="hello@yourdomain.com"
              onChange={(event) => setFrom(event.target.value)}
            />
          </Field>
          {list.data.map(({ key, type }) => {
            const wide = type === 'object' || type === 'list';
            const shared = {
              name: `variable-${key}`,
              value: values[key],
              spellCheck: false,
              onChange: (event: { target: { value: string } }) =>
                setValues({ ...values, [key]: event.target.value }),
            };
            return (
              <Field
                key={key}
                label={key}
                help={wide ? `${type === 'list' ? 'List' : 'Object'}, written as JSON.` : undefined}
                error={problemOf(values[key]!, type)}
              >
                {wide ? (
                  <Textarea {...shared} maxHeight={200} className={styles.code} />
                ) : (
                  <Input {...shared} placeholder="Leave empty to send without it" />
                )}
              </Field>
            );
          })}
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
          Send test
        </Button>
      </DialogFooter>
    </form>
  );
}

export function MissingList({ rows }: { rows: { name: string; where: string }[] }) {
  return (
    <ul className={styles.missing}>
      {rows.map(({ name, where }) => (
        <li key={name}>
          <code>{name}</code> in {where}
        </li>
      ))}
    </ul>
  );
}
