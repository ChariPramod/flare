'use client';

import {
  Braces,
  Calendar,
  Hash,
  Mail,
  Plus,
  ToggleLeft,
  UserRound,
  UserRoundCheck,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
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
import { messageOf, RetryBanner } from './audience-parts';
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
import { AppliedFilter } from './ds/filter-chip';
import { Menu, MenuContent, MenuItem, MenuRadioGroup, MenuRadioItem, MenuTrigger } from './ds/menu';
import { AnimatedNumber } from './ds/motion';
import { Segment, Segmented } from './ds/segmented';
import { SkeletonSwap, SkeletonText } from './ds/skeleton';
import { Field, Input } from './ds/text-field';
import styles from './segment-builder.module.css';

export type SavedSegment = { id: string; name: string; definition: SegmentDefinition };
type SegmentPreview = {
  total: number;
  subscribed: number;
  sample: { id: string; email: string }[];
};
type Entry = { key: number; rule: Rule };

const kindIcons: Record<string, LucideIcon> = {
  string: Braces,
  number: Hash,
  boolean: ToggleLeft,
  date: Calendar,
  subscription: UserRoundCheck,
};
const fieldIcons: Record<string, LucideIcon> = {
  email: Mail,
  first_name: UserRound,
  last_name: UserRound,
};
function FieldIcon({ field }: { field: SegmentField }) {
  const Icon = fieldIcons[field.id] ?? kindIcons[field.kind] ?? Braces;
  return <Icon size={14} aria-hidden="true" />;
}

const isSwitch = ({ kind }: SegmentField) => kind === 'boolean' || kind === 'subscription';
const answersOf = ({ kind }: SegmentField) =>
  kind === 'subscription' ? ['Unsubscribed', 'Subscribed'] : ['Yes', 'No'];
const calendarDay = /^(\d{4}-\d{2}-\d{2})?$/;

function valueWords(rule: Rule, field: SegmentField) {
  if (isSwitch(field)) {
    const [yes, no] = answersOf(field);
    return rule.value === true ? yes : no;
  }
  return String(rule.value ?? '').trim() || 'Choose';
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
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && close()}>
      <DialogContent size="wide">
        <DialogHeader
          title={segment ? 'Edit segment' : 'Create a segment'}
          description="A segment fills itself: everyone who matches your conditions when a campaign goes out."
          closeDisabled={busy}
        />
        {custom.data ? (
          <SegmentForm
            segment={segment}
            custom={custom.data}
            saved={saved}
            busy={busy}
            setBusy={setBusy}
          />
        ) : (
          <DialogBody>
            {custom.isPending ? (
              <SkeletonSwap loading skeleton={<SkeletonText lines={4} />}>
                {null}
              </SkeletonSwap>
            ) : (
              <RetryBanner error={custom.error} retry={() => void custom.refetch()}>
                Your fields did not load
              </RetryBanner>
            )}
          </DialogBody>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ValueForm({
  rule,
  field,
  label,
  onChange,
  onDone,
}: {
  rule: Rule;
  field: SegmentField;
  label: string;
  onChange: (value: string) => void;
  onDone: () => void;
}) {
  const text = String(rule.value ?? '');
  const calendar = field.kind === 'date' && calendarDay.test(text);
  return (
    <form
      className={styles.valueForm}
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDone();
      }}
    >
      <Input
        size="sm"
        aria-label={label}
        type={calendar ? 'date' : 'text'}
        inputMode={field.kind === 'number' ? 'decimal' : undefined}
        maxLength={field.kind === 'string' ? 4000 : undefined}
        autoComplete="off"
        placeholder={field.id === 'email' ? '@company.com' : undefined}
        value={text}
        onChange={(event) => onChange(event.target.value)}
      />
      <Button type="submit" size="sm" variant="primary">
        Done
      </Button>
    </form>
  );
}

function RuleChip({
  rule,
  position,
  fields,
  open,
  onOpenChange,
  onChange,
  onRemove,
}: {
  rule: Rule;
  position: number;
  fields: SegmentField[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (rule: Rule) => void;
  onRemove: () => void;
}) {
  const field = fieldOf(fields, rule.field);
  const operators = operatorsOf(field, rule.op);
  const operator = operators.find(({ id }) => id === rule.op)!.label;
  const words = valueWords(rule, field);
  const label = `Value of condition ${position}`;
  const value = isSwitch(field)
    ? {
        label: `${label}: ${words}. Change`,
        open,
        onOpenChange,
        menu: (
          <MenuRadioGroup
            value={String(rule.value)}
            onValueChange={(next) => onChange({ ...rule, value: next === 'true' })}
          >
            {answersOf(field).map((answer, index) => (
              <MenuRadioItem key={answer} value={String(!index)}>
                {answer}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        ),
      }
    : {
        label: `${label}: ${words}. Change`,
        open,
        onOpenChange,
        form: (
          <ValueForm
            rule={rule}
            field={field}
            label={label}
            onChange={(next) => onChange({ ...rule, value: next })}
            onDone={() => onOpenChange(false)}
          />
        ),
      };
  return (
    <AppliedFilter
      aria-label={`Condition ${position}`}
      name={field.label}
      icon={<FieldIcon field={field} />}
      operator={operator}
      onRemove={onRemove}
      data-missing={words === 'Choose' || undefined}
      className={styles.chip}
      editors={{
        field: {
          label: `Field of condition ${position}: ${field.label}. Change`,
          menu: (
            <MenuRadioGroup
              value={field.id}
              onValueChange={(next) => {
                if (next !== field.id) onChange(newRule(fieldOf(fields, next)));
              }}
            >
              {fields.map((item) => (
                <MenuRadioItem key={item.id} value={item.id} icon={<FieldIcon field={item} />}>
                  {item.label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          ),
        },
        operator: {
          label: `Comparison of condition ${position}: ${operator}. Change`,
          menu: (
            <MenuRadioGroup
              value={rule.op}
              onValueChange={(next) => onChange(withOperator(rule, next as RuleOperator, field))}
            >
              {operators.map((item) => (
                <MenuRadioItem key={item.id} value={item.id}>
                  {item.label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          ),
        },
        value: rule.op === 'exists' ? undefined : value,
      }}
    >
      {rule.op === 'exists' ? 'any value' : words}
    </AppliedFilter>
  );
}

function SegmentForm({
  segment,
  custom,
  saved,
  busy,
  setBusy,
}: {
  segment: SavedSegment | null;
  custom: CustomField[];
  saved: () => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const fields = useMemo(() => segmentFields(custom), [custom]);
  const [name, setName] = useState(segment?.name ?? '');
  const [mode, setMode] = useState<SegmentDefinition['mode']>(segment?.definition.mode ?? 'all');
  const [entries, setEntries] = useState<Entry[]>(() =>
    (segment?.definition.rules ?? []).map((rule, key) => ({ key, rule })),
  );
  const [editing, setEditing] = useState<number | null>(null);
  const [checked, setChecked] = useState(false);
  const [preview, setPreview] = useState<{ body: string; result: SegmentPreview }>();
  const [previewFailed, setPreviewFailed] = useState(false);
  const [problem, setProblem] = useState('');
  const definition = cleanSegment({ mode, rules: entries.map(({ rule }) => rule) }, fields);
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
          setPreviewFailed(false);
          setPreview({ body, result });
        },
        () => {
          if (!request.signal.aborted) setPreviewFailed(true);
        },
      );
    }, 350);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [body]);
  const current = preview?.body === body;
  const count = definition ? preview?.result : undefined;
  const add = (field: SegmentField) => {
    const key = Math.max(-1, ...entries.map((entry) => entry.key)) + 1;
    setEntries([...entries, { key, rule: newRule(field) }]);
    if (!isSwitch(field)) setEditing(key);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    setChecked(true);
    if (!definition || !name.trim()) return;
    setBusy(true);
    setProblem('');
    try {
      await api(
        segment ? `audience-segments/${segment.id}` : 'audience-segments',
        segment ? 'PATCH' : 'POST',
        { name: name.trim(), definition },
      );
      saved();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form noValidate className={styles.form} onSubmit={(event) => void save(event)}>
      <DialogBody>
        <div className={styles.fields}>
          <Field
            label="Segment name"
            error={checked && !name.trim() ? 'Give the segment a name.' : ''}
          >
            <Input
              maxLength={120}
              autoComplete="off"
              value={name}
              placeholder="Customers in Abidjan"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <div role="group" aria-label="Conditions" className={styles.rules}>
            <div className={styles.match}>
              <span>Include people who match</span>
              <Segmented
                size="sm"
                label="Match all or any condition"
                value={mode}
                onValueChange={(next) => setMode(next as SegmentDefinition['mode'])}
              >
                <Segment value="all">all</Segment>
                <Segment value="any">any</Segment>
              </Segmented>
              <span>of these conditions</span>
            </div>
            {entries.length > 0 && (
              <ol className={styles.list}>
                {entries.map(({ key, rule }, index) => (
                  <li key={key}>
                    <span className={styles.joiner}>
                      {index ? (mode === 'any' ? 'or' : 'and') : 'who'}
                    </span>
                    <RuleChip
                      rule={rule}
                      position={index + 1}
                      fields={fields}
                      open={editing === key}
                      onOpenChange={(open) => setEditing(open ? key : null)}
                      onChange={(next) =>
                        setEntries((now) =>
                          now.map((entry) => (entry.key === key ? { key, rule: next } : entry)),
                        )
                      }
                      onRemove={() => setEntries((now) => now.filter((entry) => entry.key !== key))}
                    />
                  </li>
                ))}
              </ol>
            )}
            <Menu>
              <MenuTrigger asChild>
                <Button
                  variant="dashed"
                  size="sm"
                  className={styles.add}
                  leading={<Plus aria-hidden="true" />}
                  disabled={entries.length >= maxRules}
                >
                  Add condition
                </Button>
              </MenuTrigger>
              <MenuContent
                className={styles.longMenu}
                onCloseAutoFocus={(event) => {
                  if (editing !== null) event.preventDefault();
                }}
              >
                {fields.map((field) => (
                  <MenuItem
                    key={field.id}
                    icon={<FieldIcon field={field} />}
                    onSelect={() => add(field)}
                  >
                    {field.label}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
            {entries.length >= maxRules && (
              <p className={styles.quiet}>A segment holds up to {maxRules} conditions.</p>
            )}
          </div>
          <div
            role="status"
            aria-label="Matching contacts"
            data-stale={(definition && !current) || undefined}
            className={styles.count}
          >
            {!definition ? (
              <p className={checked ? styles.missing : undefined}>
                {entries.length
                  ? 'Complete every condition to see who matches.'
                  : 'Add a condition to see who matches.'}
              </p>
            ) : previewFailed && !current ? (
              <p>The count is not available right now. You can still save.</p>
            ) : !count ? (
              <p>Counting…</p>
            ) : (
              <>
                <p className={styles.total}>
                  <strong>
                    <AnimatedNumber value={count.total} motion="change" />{' '}
                    {count.total === 1 ? 'contact matches' : 'contacts match'}
                  </strong>
                  <span>{count.subscribed.toLocaleString('en')} can receive campaigns</span>
                </p>
                {count.sample.length > 0 && (
                  <p>For example {count.sample.map(({ email }) => email).join(', ')}</p>
                )}
              </>
            )}
          </div>
          <p className={styles.quiet}>
            Names and custom fields are compared exactly, capital letters included. Unsubscribed and
            blocked contacts never receive a campaign, even when they match.
          </p>
          {problem && <Banner tone="red">{problem}</Banner>}
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={busy}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={busy}>
          Save segment
        </Button>
      </DialogFooter>
    </form>
  );
}
