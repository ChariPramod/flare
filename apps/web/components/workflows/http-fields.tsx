'use client';

import { useState } from 'react';
import { useApi } from '../../lib/api';
import { CodeSamples } from '../code-samples';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '../ds/accordion';
import { Button } from '../ds/button';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { Select, SelectItem } from '../ds/select';
import { Switch } from '../ds/switch';
import { Field } from '../ds/text-field';
import { ProblemBanner } from '../sending-parts';
import { signingCode } from './signing-code';
import { put, text, TextControl, type StepProps } from './step-controls';
import styles from './step-form.module.css';

function Secret() {
  const query = useApi<{ secret: string }>('platform/workflows/signing-secret');
  if (query.error) return <ProblemBanner title="The secret did not load" error={query.error} />;
  return (
    <KeyValueList>
      <KeyValue label="Signing secret" mono copy={query.data?.secret}>
        {query.data?.secret ?? 'Loading'}
      </KeyValue>
    </KeyValueList>
  );
}

function Signature() {
  const [shown, setShown] = useState(false);
  return (
    <Accordion type="single" collapsible>
      <AccordionItem value="signature">
        <AccordionTrigger description="Flare signs every request with one secret for this environment.">
          Check that a request is from Flare
        </AccordionTrigger>
        <AccordionContent>
          <div className={styles.fields}>
            {shown ? (
              <Secret />
            ) : (
              <Button
                size="sm"
                variant="outline"
                className={styles.preview}
                onClick={() => setShown(true)}
              >
                Show the signing secret
              </Button>
            )}
            <CodeSamples samples={signingCode} />
            <p className={styles.note}>
              Pass the body exactly as it came in, before you parse it. A request that Flare sends
              again keeps its <code>idempotency-key</code>.
            </p>
          </div>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}

export function HttpFields(props: StepProps) {
  const { step, disabled, onChange } = props;
  const values = step.controlValues;
  return (
    <>
      <Field label="Method">
        <Select
          value={text(values.method) || 'POST'}
          disabled={disabled}
          onValueChange={(method) => onChange({ ...values, method })}
        >
          {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => (
            <SelectItem key={method} value={method}>
              {method}
            </SelectItem>
          ))}
        </Select>
      </Field>
      <TextControl
        {...props}
        name="url"
        label="Address"
        placeholder="https://api.company.com/orders"
        mono
        help={`Later steps can use the answer as steps.${step.stepId}.`}
      />
      <Switch
        label="Go on when it fails"
        description="Without this, a failed request stops the rest of the workflow."
        checked={values.continueOnFailure === true}
        disabled={disabled}
        onCheckedChange={(on) => onChange(put(values, 'continueOnFailure', on || null))}
      />
      <Signature />
    </>
  );
}
