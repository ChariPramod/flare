'use client';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { useId, useMemo, type ReactNode } from 'react';
import { Check, Code2 } from 'lucide-react';
import { EmailThumb } from './email-thumb';
import { fillFields, renderHtml } from './render';
import { starters } from './starters';
import styles from './starter-picker.module.css';

function Starter({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  const name = useId();
  return (
    <RadioGroup.Item
      value={id}
      aria-labelledby={`${name}-title`}
      aria-describedby={`${name}-text`}
      className={styles.starter}
    >
      <span className={styles.thumb} aria-hidden="true" inert>
        {children}
      </span>
      <span className={styles.words}>
        <span id={`${name}-title`} className={styles.title}>
          {title}
        </span>
        <span id={`${name}-text`} className={styles.text}>
          {description}
        </span>
      </span>
      <span className={styles.mark} aria-hidden="true">
        <Check size={12} />
      </span>
    </RadioGroup.Item>
  );
}

export default function StarterPicker({
  value,
  onChange,
  html = false,
}: {
  value: string;
  onChange: (id: string) => void;
  html?: boolean;
}) {
  const heading = useId();
  const previews = useMemo(
    () =>
      starters.map((starter) =>
        fillFields(renderHtml(starter.create()), { first_name: 'Alex' }, true),
      ),
    [],
  );
  return (
    <div className={styles.root}>
      <p id={heading} className={styles.heading}>
        Start from
      </p>
      <RadioGroup.Root
        aria-labelledby={heading}
        value={value}
        onValueChange={onChange}
        className={styles.starters}
      >
        {starters.map((starter, index) => (
          <Starter
            key={starter.id}
            id={starter.id}
            title={starter.name}
            description={starter.description}
          >
            <EmailThumb title={`${starter.name} design`} html={previews[index]!} />
          </Starter>
        ))}
        {html && (
          <Starter id="html" title="HTML code" description="For people who write their own code.">
            <span className={styles.code}>
              <Code2 size={24} />
            </span>
          </Starter>
        )}
      </RadioGroup.Root>
    </div>
  );
}
