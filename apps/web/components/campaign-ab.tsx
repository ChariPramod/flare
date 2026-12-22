'use client';

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api, isMissing, useApi } from '../lib/api';
import {
  newAbTest,
  versionNames,
  waitSeconds,
  type AbDraft,
  type AbVersion,
  type WaitUnit,
} from '../lib/campaign-report';
import styles from './campaign-ab.module.css';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import type { FormError } from './ds/form-error-summary';
import { FieldRow } from './ds/form-layout';
import { NumberField } from './ds/number-field';
import { Select, SelectItem } from './ds/select';
import { Switch } from './ds/switch';
import { Field, Input } from './ds/text-field';

type Content = {
  html: string;
  text_body?: string | null;
  variables: Record<string, unknown>;
  design?: Record<string, unknown> | null;
};

export function useAbTests() {
  const query = useApi('platform/broadcasts?limit=1');
  return query.isSuccess ? true : isMissing(query.error) ? false : undefined;
}

const abSubjectId = (index: number) => `ab-version-${index}`;
const abPercentId = 'ab-percent';
const abWaitId = 'ab-wait';
const percentProblem = (test: AbDraft) =>
  test.even || (test.percent >= 1 && test.percent <= 99) ? undefined : 'Choose 1 to 99 percent.';
function waitProblem(test: AbDraft) {
  const seconds = waitSeconds(test);
  return test.even || (seconds >= 60 && seconds <= 2_592_000)
    ? undefined
    : 'Choose between 1 minute and 30 days.';
}

export function abTestErrors(test: AbDraft | undefined): FormError[] {
  if (!test) return [];
  const names = versionNames(test);
  const problems = [
    ...test.others.map((item, index) => ({
      id: abSubjectId(index),
      message: item.subject.trim() ? undefined : `Write a subject for version ${names[index + 1]}.`,
    })),
    { id: abPercentId, message: percentProblem(test) },
    { id: abWaitId, message: waitProblem(test) },
  ];
  return problems.flatMap(({ id, message }) => (message ? [{ id, message }] : []));
}

export function AbTestFields({
  value,
  onChange,
  templates,
  mainSubject,
  showErrors = false,
}: {
  value: AbDraft | undefined;
  onChange: (value: AbDraft | undefined) => void;
  templates: { id: string; name: string; current_version: number }[] | undefined;
  mainSubject: string | undefined;
  showErrors?: boolean;
}) {
  const available = useAbTests();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(false);
  if (!value && !available) return null;
  const change = (part: Partial<AbDraft>) => value && onChange({ ...value, ...part });
  const version = (index: number, next: AbVersion) =>
    change({ others: value!.others.map((item, at) => (at === index ? next : item)) });
  const names = value ? versionNames(value) : [];
  const weights = [value?.first, ...(value?.others ?? [])].map((item) => item?.weight ?? 1);
  const weighted = new Set(weights).size > 1;
  async function useTemplate(index: number, id: string) {
    const { name, weight, subject } = value!.others[index]!;
    const kept = { ...(name ? { name } : {}), ...(weight ? { weight } : {}), subject };
    setError(undefined);
    if (!id) return version(index, kept);
    const template = templates?.find((item) => item.id === id);
    setLoading(true);
    try {
      const content = await api<Content>(
        `templates/${id}?version=${template?.current_version ?? 1}`,
      );
      version(index, {
        ...kept,
        template_id: id,
        html: content.html,
        ...(content.text_body ? { text: content.text_body } : {}),
        variables: content.variables ?? {},
        design: content.design ?? null,
      });
    } catch (error) {
      setError(error);
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className={styles.root}>
      <Switch
        checked={Boolean(value)}
        onCheckedChange={(on) => onChange(on ? newAbTest : undefined)}
        label="Test different subjects and send the best one"
        description={
          value?.even
            ? 'Your whole audience is shared between the versions. No winner is chosen.'
            : 'A small part of your audience gets the versions first. After the wait, the version that did best goes to everyone else.'
        }
      />
      {value && (
        <fieldset className={styles.test} disabled={loading}>
          <legend className="visually-hidden">A/B test</legend>
          <div className={styles.version}>
            <span className={styles.letter} aria-hidden="true">
              {names[0]!.slice(0, 1)}
            </span>
            <div className={styles.fields}>
              <p className={styles.name}>Version {names[0]}</p>
              <p className={styles.quiet}>{mainSubject || 'Uses the subject and email above.'}</p>
            </div>
          </div>
          {value.others.map((item, index) => {
            const name = names[index + 1]!;
            return (
              <div className={styles.version} key={index}>
                <span className={styles.letter} aria-hidden="true">
                  {name.slice(0, 1)}
                </span>
                <div className={styles.fields}>
                  <Field
                    id={abSubjectId(index)}
                    label={`Version ${name} subject`}
                    help={`Make it clearly different from version ${names[0]}.`}
                    error={
                      showErrors && !item.subject.trim() && `Write a subject for version ${name}.`
                    }
                  >
                    <Input
                      maxLength={998}
                      autoComplete="off"
                      value={item.subject}
                      onChange={(event) => version(index, { ...item, subject: event.target.value })}
                    />
                  </Field>
                  {templates && (
                    <Field label={`Version ${name} email`}>
                      <Select
                        value={item.template_id ?? (item.html ? 'saved' : 'same')}
                        disabled={loading}
                        onValueChange={(id) => void useTemplate(index, id === 'same' ? '' : id)}
                      >
                        <SelectItem value="same">Same email as version {names[0]}</SelectItem>
                        {item.html && !item.template_id && (
                          <SelectItem value="saved">Its own saved email</SelectItem>
                        )}
                        {templates.map((template) => (
                          <SelectItem key={template.id} value={template.id}>
                            {template.name}
                          </SelectItem>
                        ))}
                      </Select>
                    </Field>
                  )}
                  {value.others.length > 1 && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className={styles.remove}
                      leading={<Trash2 size={16} aria-hidden="true" />}
                      onClick={() =>
                        change({ others: value.others.filter((_, at) => at !== index) })
                      }
                    >
                      Remove version {name}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
          {value.others.length < 4 && (
            <div>
              <Button
                variant="dashed"
                size="sm"
                leading={<Plus size={16} aria-hidden="true" />}
                onClick={() => change({ others: [...value.others, { subject: '' }] })}
              >
                Add a version
              </Button>
            </div>
          )}
          {!value.even && (
            <>
              <FieldRow>
                <Field
                  id={abPercentId}
                  label="Test group"
                  help={
                    weighted
                      ? 'Shared between the versions by the weights they were saved with.'
                      : 'Shared equally between the versions.'
                  }
                  error={percentProblem(value)}
                >
                  <NumberField
                    min={1}
                    max={99}
                    unit="% of audience"
                    value={value.percent || null}
                    onValueChange={(percent) => change({ percent: percent ?? 0 })}
                  />
                </Field>
                <Field label="Winner has the most">
                  <Select
                    value={value.metric}
                    onValueChange={(metric) => change({ metric: metric as AbDraft['metric'] })}
                  >
                    <SelectItem value="open">Opens</SelectItem>
                    <SelectItem value="click" hint="more reliable">
                      Clicks
                    </SelectItem>
                  </Select>
                </Field>
              </FieldRow>
              <FieldRow>
                <Field
                  id={abWaitId}
                  label="Wait before choosing"
                  help="The winner goes out after this."
                  error={waitProblem(value)}
                >
                  <NumberField
                    min={1}
                    max={43200}
                    step={Number.isInteger(value.wait) ? 1 : 0.01}
                    value={value.wait || null}
                    onValueChange={(wait) => change({ wait: wait ?? 0 })}
                  />
                </Field>
                <Field label="Unit of the wait">
                  <Select
                    value={value.unit}
                    onValueChange={(unit) => change({ unit: unit as WaitUnit })}
                  >
                    <SelectItem value="minutes">Minutes</SelectItem>
                    <SelectItem value="hours">Hours</SelectItem>
                    <SelectItem value="days">Days</SelectItem>
                  </Select>
                </Field>
              </FieldRow>
            </>
          )}
        </fieldset>
      )}
      {Boolean(error) && (
        <Banner tone="red">{error instanceof Error ? error.message : String(error)}</Banner>
      )}
    </div>
  );
}
