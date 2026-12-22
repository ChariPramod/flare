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
import { Button, ErrorBox, Field } from './ui';
import form from './campaign-import.module.css';
import styles from './campaign-report.module.css';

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

export function AbTestFields({
  value,
  onChange,
  templates,
  mainSubject,
}: {
  value: AbDraft | undefined;
  onChange: (value: AbDraft | undefined) => void;
  templates: { id: string; name: string; current_version: number }[] | undefined;
  mainSubject: string | undefined;
}) {
  const available = useAbTests();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(false);
  if (!value && !available) return null;
  const change = (part: Partial<AbDraft>) => value && onChange({ ...value, ...part });
  const version = (index: number, next: AbVersion) =>
    change({ others: value!.others.map((item, at) => (at === index ? next : item)) });
  const seconds = value ? waitSeconds(value) : 0;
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
    <section>
      <h3 className={form.stepTitle}>
        <span>4</span> A/B test (optional)
      </h3>
      <label className={styles.check}>
        <input
          type="checkbox"
          checked={Boolean(value)}
          onChange={(event) => onChange(event.target.checked ? newAbTest : undefined)}
        />
        Test different subjects and send the best one
      </label>
      {value && (
        <fieldset className={styles.test} disabled={loading}>
          <p className="small muted">
            {value.even
              ? 'Your whole audience is shared between the versions. No winner is chosen.'
              : 'A small part of your audience gets the versions first. After the wait, the version that did best goes to everyone else.'}
          </p>
          <div className={styles.version}>
            <strong>Version {names[0]}</strong>
            <span className="muted">{mainSubject || 'Uses the subject and email above.'}</span>
          </div>
          {value.others.map((item, index) => {
            const name = names[index + 1];
            return (
              <div className={styles.version} key={index}>
                <Field label={`Version ${name} subject`}>
                  <input
                    required
                    maxLength={998}
                    value={item.subject}
                    onChange={(event) => version(index, { ...item, subject: event.target.value })}
                  />
                </Field>
                {templates && (
                  <Field label={`Version ${name} email`}>
                    <select
                      value={item.template_id ?? (item.html ? 'saved' : '')}
                      onChange={(event) => void useTemplate(index, event.target.value)}
                    >
                      <option value="">Same email as version A</option>
                      {item.html && !item.template_id && (
                        <option value="saved">Its own saved email</option>
                      )}
                      {templates.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                {value.others.length > 1 && (
                  <div>
                    <Button
                      type="button"
                      className="compact"
                      onClick={() =>
                        change({ others: value.others.filter((_, at) => at !== index) })
                      }
                    >
                      <Trash2 size={14} aria-hidden="true" /> Remove version {name}
                    </Button>
                  </div>
                )}
              </div>
            );
          })}
          {value.others.length < 4 && (
            <div>
              <Button
                type="button"
                className="compact"
                onClick={() => change({ others: [...value.others, { subject: '' }] })}
              >
                <Plus size={14} aria-hidden="true" /> Add a version
              </Button>
            </div>
          )}
          {!value.even && (
            <div className={form.columns}>
              <Field
                label="Test group (% of audience)"
                hint={
                  weighted
                    ? 'Shared between the versions by the weights they were saved with.'
                    : 'Shared equally between the versions.'
                }
              >
                <input
                  type="number"
                  required
                  min={1}
                  max={99}
                  value={value.percent || ''}
                  onChange={(event) => change({ percent: Number(event.target.value) })}
                />
              </Field>
              <Field label="Winner has the most">
                <select
                  value={value.metric}
                  onChange={(event) => change({ metric: event.target.value as AbDraft['metric'] })}
                >
                  <option value="open">Opens</option>
                  <option value="click">Clicks (more reliable)</option>
                </select>
              </Field>
              <Field
                label="Wait before choosing"
                error={
                  seconds < 60 || seconds > 2_592_000
                    ? 'Choose between 1 minute and 30 days.'
                    : undefined
                }
              >
                <input
                  type="number"
                  required
                  min={1}
                  max={43200}
                  step="any"
                  value={value.wait || ''}
                  onChange={(event) => change({ wait: Number(event.target.value) })}
                />
              </Field>
              <Field label="Unit of the wait">
                <select
                  value={value.unit}
                  onChange={(event) => change({ unit: event.target.value as WaitUnit })}
                >
                  <option value="minutes">Minutes</option>
                  <option value="hours">Hours</option>
                  <option value="days">Days</option>
                </select>
              </Field>
            </div>
          )}
        </fieldset>
      )}
      <ErrorBox error={error} />
    </section>
  );
}
