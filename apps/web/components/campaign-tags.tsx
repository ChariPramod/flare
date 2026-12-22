'use client';

import { useId, useState } from 'react';
import {
  cleanUtm,
  firstLink,
  longestTag,
  slug,
  tagLink,
  utmFields,
  type Utm,
} from '../lib/campaign-links';
import styles from './campaign-composer.module.css';
import { Button } from './ds/button';
import { FieldRow } from './ds/form-layout';
import { Switch } from './ds/switch';
import { Field, Input } from './ds/text-field';

const always = ['source', 'medium', 'campaign'];
const exampleLink = 'https://example.com/pricing';

export function LinkTags({
  id,
  value,
  name,
  html,
  error,
  onChange,
}: {
  id: string;
  value?: Utm;
  name: string;
  html: string;
  error?: string;
  onChange: (utm: Utm | undefined) => void;
}) {
  const heading = useId();
  const [more, setMore] = useState(Boolean(value?.term || value?.content));
  const own = firstLink(html);
  const shown = utmFields.filter(({ key }) => more || always.includes(key));
  return (
    <div className={styles.part}>
      <Switch
        label="Tag the links for your visitor statistics"
        description="Tools like Google Analytics then show which visits came from this email. Unsubscribe links are never tagged."
        checked={Boolean(value)}
        onCheckedChange={(on) =>
          onChange(
            on
              ? {
                  source: 'newsletter',
                  medium: 'email',
                  ...(slug(name) && { campaign: slug(name) }),
                }
              : undefined,
          )
        }
      />
      {value && (
        <>
          <FieldRow>
            {shown.map(({ key, label, help, example }, index) => (
              <Field
                key={key}
                id={index === 0 ? id : undefined}
                label={label}
                help={help}
                error={index === 0 ? error : undefined}
              >
                <Input
                  maxLength={longestTag}
                  autoComplete="off"
                  placeholder={example}
                  value={value[key] ?? ''}
                  onChange={(event) => onChange({ ...value, [key]: event.target.value })}
                />
              </Field>
            ))}
          </FieldRow>
          {!more && (
            <div>
              <Button variant="ghost" size="sm" onClick={() => setMore(true)}>
                Add term and content
              </Button>
            </div>
          )}
          <section aria-labelledby={heading} className={styles.tagged}>
            <h4 id={heading}>
              {own ? 'The first link of your email becomes' : 'A link like this one becomes'}
            </h4>
            <p>{tagLink(own ?? exampleLink, cleanUtm(value))}</p>
          </section>
        </>
      )}
    </div>
  );
}
