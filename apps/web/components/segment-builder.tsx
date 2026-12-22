'use client';
import { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api, useApi } from '../lib/api';
import {
  cleanSegment,
  fieldOf,
  maxRules,
  newRule,
  operatorsOf,
  segmentFields,
  withOperator,
  type CustomField,
  type Rule,
  type RuleOperator,
  type SegmentDefinition,
  type SegmentField,
} from '../lib/segment-rules';
import { Button, ErrorBox, Field, Loading, Modal } from './ui';
import styles from './contacts.module.css';

export type SavedSegment = { id: string; name: string; definition: SegmentDefinition };
type SegmentPreview = {
  total: number;
  subscribed: number;
  sample: { id: string; email: string }[];
};

function RuleValue({
  rule,
  field,
  label,
  onChange,
}: {
  rule: Rule;
  field: SegmentField;
  label: string;
  onChange: (value: Rule['value']) => void;
}) {
  if (rule.op === 'exists') return null;
  if (field.kind === 'boolean' || field.kind === 'subscription') {
    const [yes, no] =
      field.kind === 'subscription' ? ['Unsubscribed', 'Subscribed'] : ['Yes', 'No'];
    return (
      <select
        aria-label={label}
        value={String(rule.value)}
        onChange={(event) => onChange(event.target.value === 'true')}
      >
        <option value="true">{yes}</option>
        <option value="false">{no}</option>
      </select>
    );
  }
  const text = String(rule.value ?? '');
  const calendar = field.kind === 'date' && /^(\d{4}-\d{2}-\d{2})?$/.test(text);
  return (
    <input
      aria-label={label}
      type={calendar ? 'date' : field.kind === 'number' ? 'number' : 'text'}
      step={field.kind === 'number' ? 'any' : undefined}
      maxLength={field.kind === 'string' ? 4000 : undefined}
      value={text}
      placeholder={field.id === 'email' ? '@company.com' : undefined}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export function SegmentBuilder({
  segment,
  close,
  saved,
}: {
  segment: SavedSegment | null;
  close: () => void;
  saved: () => void;
}) {
  const custom = useApi<CustomField[]>('contact-properties');
  return (
    <Modal
      open
      onOpenChange={(open) => !open && close()}
      title={segment ? 'Edit segment' : 'Create a segment'}
      description="A segment fills itself: everyone who matches your conditions when a campaign goes out."
      wide
    >
      {custom.data ? (
        <SegmentForm segment={segment} custom={custom.data} saved={saved} />
      ) : custom.isPending ? (
        <Loading />
      ) : (
        <>
          <ErrorBox error={custom.error} />
          <Button onClick={() => void custom.refetch()}>Try again</Button>
        </>
      )}
    </Modal>
  );
}

function SegmentForm({
  segment,
  custom,
  saved,
}: {
  segment: SavedSegment | null;
  custom: CustomField[];
  saved: () => void;
}) {
  const fields = useMemo(() => segmentFields(custom), [custom]);
  const [name, setName] = useState(segment?.name ?? '');
  const [draft, setDraft] = useState<SegmentDefinition>(
    segment?.definition ?? { mode: 'all', rules: [newRule(fields[0]!)] },
  );
  const [preview, setPreview] = useState<{ body: string; result: SegmentPreview }>();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const definition = cleanSegment(draft, fields);
  const body = definition ? JSON.stringify({ definition }) : '';
  useEffect(() => {
    if (!body) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      void api<SegmentPreview>(
        'audience-segments/preview',
        'POST',
        JSON.parse(body),
        undefined,
        request.signal,
      ).then(
        (result) => {
          setError(undefined);
          setPreview({ body, result });
        },
        (error) => {
          if (!request.signal.aborted) setError(error);
        },
      );
    }, 350);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [body]);
  const count = preview?.body === body ? preview.result : undefined;
  const update = (index: number, rule: Rule) =>
    setDraft({
      ...draft,
      rules: draft.rules.map((current, position) => (position === index ? rule : current)),
    });
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!definition || busy) return;
        setBusy(true);
        setError(undefined);
        void api(
          segment ? `audience-segments/${segment.id}` : 'audience-segments',
          segment ? 'PATCH' : 'POST',
          { name: name.trim(), definition },
        )
          .then(saved, setError)
          .finally(() => setBusy(false));
      }}
    >
      <Field label="Segment name">
        <input
          required
          maxLength={120}
          value={name}
          placeholder="Customers in Abidjan"
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <fieldset className={styles.rules} disabled={busy}>
        <legend>
          Include contacts who match{' '}
          <select
            aria-label="Match all or any condition"
            value={draft.mode}
            onChange={(event) =>
              setDraft({ ...draft, mode: event.target.value as SegmentDefinition['mode'] })
            }
          >
            <option value="all">all of these conditions</option>
            <option value="any">any of these conditions</option>
          </select>
        </legend>
        {draft.rules.map((rule, index) => {
          const field = fieldOf(fields, rule.field);
          const known = fields.includes(field);
          const position = index + 1;
          return (
            <div className={styles.rule} key={index}>
              <select
                aria-label={`Field of condition ${position}`}
                value={rule.field}
                onChange={(event) => update(index, newRule(fieldOf(fields, event.target.value)))}
              >
                {!known && <option value={field.id}>{field.label}</option>}
                {fields.map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                aria-label={`Comparison of condition ${position}`}
                value={rule.op}
                onChange={(event) =>
                  update(index, withOperator(rule, event.target.value as RuleOperator, field))
                }
              >
                {operatorsOf(field, rule.op).map(({ id, label }) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
              <RuleValue
                rule={rule}
                field={field}
                label={`Value of condition ${position}`}
                onChange={(value) => update(index, { ...rule, value })}
              />
              <button
                type="button"
                className="icon-button"
                aria-label={`Remove condition ${position}`}
                disabled={draft.rules.length === 1}
                onClick={() =>
                  setDraft({
                    ...draft,
                    rules: draft.rules.filter((_, position) => position !== index),
                  })
                }
              >
                <Trash2 size={16} />
              </button>
            </div>
          );
        })}
        <Button
          type="button"
          className="compact"
          disabled={draft.rules.length >= maxRules}
          onClick={() => setDraft({ ...draft, rules: [...draft.rules, newRule(fields[0]!)] })}
        >
          <Plus size={14} aria-hidden="true" />
          Add condition
        </Button>
      </fieldset>
      <p className="small muted">
        Names and custom fields are compared exactly, capital letters included. Unsubscribed and
        blocked contacts never receive a campaign, even when they match.
      </p>
      <div className={styles.count} role="status" aria-label="Matching contacts">
        {!definition ? (
          'Complete every condition to see who matches.'
        ) : !count ? (
          error ? (
            'The count is not available right now.'
          ) : (
            'Counting…'
          )
        ) : (
          <>
            <strong>
              {count.total.toLocaleString()}{' '}
              {count.total === 1 ? 'contact matches' : 'contacts match'}
            </strong>{' '}
            · {count.subscribed.toLocaleString()} can receive campaigns
            {count.sample.length > 0 && (
              <small>For example {count.sample.map((contact) => contact.email).join(', ')}</small>
            )}
          </>
        )}
      </div>
      <ErrorBox error={error} />
      <div className="dialog-actions">
        <Button className="primary" disabled={busy || !definition || !name.trim()}>
          {busy ? 'Saving…' : 'Save segment'}
        </Button>
      </div>
    </form>
  );
}
