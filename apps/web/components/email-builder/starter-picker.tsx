'use client';
import { useId, useMemo } from 'react';
import { Code2 } from 'lucide-react';
import { fillFields, renderHtml } from './render';
import { SafeEmailPreview } from './safe-email-preview';
import { starters } from './starters';
import styles from './email-builder.module.css';

export default function StarterPicker({
  value,
  onChange,
  html = false,
}: {
  value: string;
  onChange: (id: string) => void;
  html?: boolean;
}) {
  const name = useId();
  const previews = useMemo(
    () =>
      starters.map((starter) =>
        fillFields(renderHtml(starter.create()), { first_name: 'Alex' }, true),
      ),
    [],
  );
  const option = (id: string, title: string, description: string, picture: React.ReactNode) => (
    <label key={id} className={styles.starter}>
      <span className={styles.thumb} aria-hidden="true" inert>
        {picture}
      </span>
      <span>
        <input
          type="radio"
          className="sr-only"
          name={name}
          value={id}
          checked={value === id}
          onChange={() => onChange(id)}
        />
        <strong>{title}</strong>
      </span>
      <small>{description}</small>
    </label>
  );
  return (
    <fieldset className={styles.starters}>
      <legend className="field-label">Start from</legend>
      {starters.map((starter, index) =>
        option(
          starter.id,
          starter.name,
          starter.description,
          <SafeEmailPreview
            title={`${starter.name} design`}
            html={previews[index]!}
            scheme="light"
          />,
        ),
      )}
      {html &&
        option(
          'html',
          'HTML code',
          'For people who write their own code.',
          <span className={styles.thumbCode}>
            <Code2 size={28} />
          </span>,
        )}
    </fieldset>
  );
}
