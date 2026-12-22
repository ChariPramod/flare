'use client';

import { X } from 'lucide-react';
import { useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import styles from './tag-input.module.css';
import { addTags, emailProblem, splitTags } from './tags';
import { FieldBox, useField, type FieldTone } from './text-field';
import field from './text-field.module.css';

export function TagInput({
  values,
  onValuesChange,
  validate = emailProblem,
  max,
  id,
  label = 'Email addresses',
  placeholder = 'name@company.com',
  tone = 'well',
  invalid,
  disabled = false,
  readOnly = false,
  className = '',
}: {
  values: string[];
  onValuesChange: (values: string[]) => void;
  validate?: (value: string) => string | null;
  max?: number;
  id?: string;
  label?: string;
  placeholder?: string;
  tone?: FieldTone;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  className?: string;
}) {
  const control = useField({ id, invalid });
  const hintId = useId();
  const box = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState('');
  const [news, setNews] = useState('');
  const locked = disabled || readOnly;
  const closed = !draft && (readOnly || (max !== undefined && values.length >= max));

  const commit = (text: string) => {
    const result = addTags(values, splitTags(text), max);
    const added = result.tags.slice(values.length);
    if (added.length) onValuesChange(result.tags);
    setDraft(result.rest.join(', '));
    const problems = added.flatMap((tag) => {
      const problem = validate(tag);
      return problem ? [`${tag} is not valid. ${problem}`] : [];
    });
    setNews(
      [
        added.length ? `${added.join(', ')} added.` : '',
        ...problems,
        result.rest.length ? `${max} is the limit. ${result.rest.length} left out.` : '',
      ].join(' '),
    );
  };
  const removeButtons = () => [
    ...box.current!.querySelectorAll<HTMLButtonElement>('[data-slot="tag-remove"]'),
  ];
  const remove = (index: number, stay = false) => {
    onValuesChange(values.filter((_, item) => item !== index));
    setNews(`${values[index]} removed.`);
    if (stay && values.length > 1) {
      removeButtons()[index === values.length - 1 ? index - 1 : index + 1]?.focus();
    } else input.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const { selectionStart, selectionEnd } = event.currentTarget;
    const atStart = selectionStart === 0 && selectionEnd === 0;
    if (event.key === 'Enter' && draft.trim()) {
      event.preventDefault();
      commit(draft);
    } else if (event.key === 'Backspace' && !draft && values.length && !locked) {
      event.preventDefault();
      if (!event.repeat) remove(values.length - 1);
    } else if (event.key === 'ArrowLeft' && atStart && values.length && !locked) {
      event.preventDefault();
      removeButtons().at(-1)?.focus();
    }
  };
  const onTagKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === 'ArrowLeft') removeButtons()[index - 1]?.focus();
    else if (event.key === 'ArrowRight') (removeButtons()[index + 1] ?? input.current)?.focus();
    else if (event.key === 'Backspace' || event.key === 'Delete') remove(index, true);
    else return;
    event.preventDefault();
  };
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData('text');
    if (!/[,;\n\t]/.test(text) && !text.includes('@')) return;
    event.preventDefault();
    const { selectionStart, selectionEnd, value } = event.currentTarget;
    commit(value.slice(0, selectionStart ?? 0) + text + value.slice(selectionEnd ?? 0));
  };

  return (
    <FieldBox
      data-slot="tag-input"
      tone={tone}
      invalid={control.invalid}
      disabled={disabled}
      readOnly={readOnly}
      className={`${styles.box} ${className}`}
    >
      <span ref={box} className={styles.tags}>
        <span role="list" aria-label={`${label} added`} className={styles.list}>
          {values.map((value, index) => {
            const problem = validate(value);
            return (
              <span
                key={value}
                role="listitem"
                data-slot="tag"
                data-invalid={problem ? '' : undefined}
                className={styles.tag}
              >
                <span className={styles.text}>{value}</span>
                {problem && <span className="visually-hidden">, not valid. {problem}</span>}
                {!readOnly && (
                  <button
                    type="button"
                    tabIndex={-1}
                    data-slot="tag-remove"
                    aria-label={`Remove ${value}`}
                    disabled={disabled}
                    className={styles.remove}
                    onClick={() => remove(index)}
                    onKeyDown={(event) => onTagKeyDown(event, index)}
                  >
                    <X size={14} aria-hidden="true" />
                  </button>
                )}
              </span>
            );
          })}
        </span>
        <input
          ref={input}
          id={control.id}
          type="text"
          inputMode="email"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-label={control.labelId ? undefined : label}
          aria-invalid={control.invalid || undefined}
          aria-describedby={[control.describedBy, hintId].filter(Boolean).join(' ')}
          placeholder={values.length ? undefined : placeholder}
          disabled={disabled}
          readOnly={readOnly}
          value={draft}
          data-closed={(closed && values.length > 0) || undefined}
          className={`${field.control} ${styles.input}`}
          onChange={(event) => {
            const text = event.target.value;
            if (/[,;]/.test(text)) commit(text);
            else setDraft(text);
          }}
          onPaste={onPaste}
          onKeyDown={onKeyDown}
          onBlur={() => draft.trim() && commit(draft)}
        />
      </span>
      {max !== undefined && (
        <span
          className={styles.count}
          data-full={values.length >= max || undefined}
          aria-hidden="true"
        >
          {values.length} / {max}
        </span>
      )}
      <span id={hintId} className="visually-hidden">
        {values.length} added{max === undefined ? '' : ` of ${max}`}. Press Enter or comma to add.
      </span>
      <span role="status" className="visually-hidden">
        {news}
      </span>
    </FieldBox>
  );
}
