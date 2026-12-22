'use client';
import { useState } from 'react';
import { useAction } from '../../lib/api';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { Checkbox } from '../ds/checkbox';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from '../ds/dialog';
import { FieldRow } from '../ds/form-layout';
import { NumberField } from '../ds/number-field';
import { Select, SelectItem } from '../ds/select';
import { TagInput } from '../ds/tag-input';
import { emailProblem } from '../ds/tags';
import { Field, Input } from '../ds/text-field';
import { measures, units, type Rule } from './alerts';
import { withCode } from './parts';
import styles from './rule-dialog.module.css';
import { RuleTest, useSettled } from './rule-test';

const most = 10;
const starting = (metric: string, rule?: Rule) => ({
  threshold: rule?.threshold ?? measures[metric]!.threshold,
  window: rule?.window_minutes ?? measures[metric]!.window ?? null,
  minimum: rule?.minimum_sent ?? 100,
});

export function RuleDialog({
  rule,
  start,
  onClose,
}: {
  rule?: Rule;
  start?: string | null;
  onClose: () => void;
}) {
  const [metric, setMetric] = useState(
    rule?.metric ?? (start && measures[start] ? start : 'bounce_rate'),
  );
  const [name, setName] = useState(rule?.name ?? '');
  const [numbers, setNumbers] = useState<{
    threshold: number | null;
    window: number | null;
    minimum: number | null;
  }>(starting(metric, rule));
  const [emails, setEmails] = useState(rule?.emails ?? []);
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [tried, setTried] = useState(false);
  const save = useAction(
    rule ? `platform/alerts/rules/${rule.id}` : 'platform/alerts/rules',
    rule ? 'PATCH' : 'POST',
    false,
    { successMessage: rule ? 'Alert rule saved' : 'Alert rule created' },
  );
  const measure = measures[metric]!;
  const unit = units[measure.unit].trim();
  const wrongEmail = emails.find((email) => emailProblem(email));
  const problems = {
    name: rule && !name.trim() ? 'Give the rule a name' : undefined,
    threshold: numbers.threshold === null ? 'Enter a number' : undefined,
    window: measure.window && numbers.window === null ? 'Enter 5 to 1,440 minutes' : undefined,
    minimum: measure.rate && numbers.minimum === null ? 'Enter a number' : undefined,
    emails: wrongEmail
      ? `${wrongEmail} is not an email address`
      : emails.length > most
        ? `Use ${most} addresses at most`
        : undefined,
  };
  const settings = {
    threshold: numbers.threshold,
    ...(measure.window && { window_minutes: numbers.window }),
    ...(measure.rate && { minimum_sent: numbers.minimum }),
  };
  const asked = useSettled(JSON.stringify({ metric, ...settings }));
  const complete = !problems.threshold && !problems.window && !problems.minimum;
  const shown: Partial<typeof problems> = tried ? problems : {};
  const submit = () => {
    setTried(true);
    if (Object.values(problems).some(Boolean)) return;
    save.mutate(
      {
        ...(!rule && { metric }),
        ...(name.trim() && { name: name.trim() }),
        ...settings,
        emails,
        enabled,
      },
      { onSuccess: onClose },
    );
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <DialogContent>
        <DialogHeader
          title={rule ? 'Edit alert rule' : 'New alert rule'}
          description="Flare checks every rule about once a minute and tells you when its limit is reached."
        />
        <DialogBody>
          <form
            id="alert-rule"
            noValidate
            className={styles.form}
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            {save.error && <Banner tone="red">{withCode(save.error.message)}</Banner>}
            <Field label="Measure" help={measure.hint}>
              <Select
                value={metric}
                disabled={Boolean(rule)}
                onValueChange={(next) => {
                  setMetric(next);
                  setNumbers(starting(next));
                }}
              >
                {Object.entries(measures).map(([value, { label }]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </Select>
            </Field>
            <Field label="Name" optional={!rule} error={shown.name}>
              <Input
                maxLength={120}
                placeholder={measure.label}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <FieldRow>
              <Field label={unit ? `Alert at (${unit})` : 'Alert at'} error={shown.threshold}>
                <NumberField
                  min={0}
                  step={measure.unit === 'percent' ? 0.01 : 1}
                  value={numbers.threshold}
                  onValueChange={(threshold) => setNumbers({ ...numbers, threshold })}
                />
              </Field>
              {measure.window && (
                <Field label="Measured over (minutes)" error={shown.window}>
                  <NumberField
                    min={5}
                    max={1440}
                    value={numbers.window}
                    onValueChange={(window) => setNumbers({ ...numbers, window })}
                  />
                </Field>
              )}
            </FieldRow>
            {measure.rate && (
              <Field
                label="Only after this many emails"
                help="Avoids alerts from a few emails."
                error={shown.minimum}
              >
                <NumberField
                  min={0}
                  value={numbers.minimum}
                  onValueChange={(minimum) => setNumbers({ ...numbers, minimum })}
                />
              </Field>
            )}
            {complete && <RuleTest path="platform/alerts/rules/test" body={asked} />}
            <Field
              label="Email these people"
              optional
              help={`Up to ${most} addresses. Alerts always appear on this page.`}
              error={shown.emails}
            >
              <TagInput
                label="Email these people"
                values={emails}
                onValuesChange={setEmails}
                max={most}
                placeholder="ops@yourcompany.com"
              />
            </Field>
            <Checkbox
              label="Rule is on"
              checked={enabled}
              onCheckedChange={(checked) => setEnabled(checked === true)}
            />
          </form>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="alert-rule" variant="primary" loading={save.isPending}>
            {rule ? 'Save rule' : 'Create rule'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
