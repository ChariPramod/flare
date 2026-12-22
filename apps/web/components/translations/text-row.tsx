'use client';

import { Trash2 } from 'lucide-react';
import { base, localeName } from '../content-names';
import styles from '../content-translations.module.css';
import { Badge } from '../ds/badge';
import { IconButton } from '../ds/button';
import { TextLink } from '../ds/text-link';
import { Textarea } from '../ds/textarea';
import type { Place } from './gaps';

export function TextRow({
  name,
  locale,
  english,
  value,
  missing,
  places,
  editable,
  pending,
  onChange,
  onRemove,
}: {
  name: string;
  locale: string;
  english?: string;
  value: string;
  missing: boolean;
  places?: Place[];
  editable: boolean;
  pending: boolean;
  onChange: (value: string) => void;
  onRemove: () => void;
}) {
  const isBase = locale === base;
  return (
    <tr data-missing={missing || undefined}>
      <th scope="row">
        <span className={styles.key}>
          <code title={name}>{name}</code>
          {!isBase && english === undefined && <Badge tone="amber">Not in English</Badge>}
          {isBase && editable && (
            <IconButton label={`Remove ${name}`} size="xs" disabled={pending} onClick={onRemove}>
              <Trash2 size={14} aria-hidden="true" />
            </IconButton>
          )}
        </span>
        {places && (
          <span className={styles.places}>
            {places.length
              ? places.map(({ label, href }) => (
                  <TextLink key={href} variant="quiet" href={href}>
                    {label}
                  </TextLink>
                ))
              : 'Not used'}
          </span>
        )}
      </th>
      {!isBase && <td className={styles.source}>{english ?? '–'}</td>}
      <td>
        <Textarea
          rows={1}
          maxHeight={240}
          maxLength={10_000}
          aria-label={`${name} in ${localeName(locale)}`}
          placeholder={isBase || !english ? 'Write the text' : 'Missing, English is sent'}
          className={styles.entry}
          value={value}
          readOnly={!editable}
          disabled={pending}
          onChange={(event) => onChange(event.target.value)}
        />
      </td>
    </tr>
  );
}
