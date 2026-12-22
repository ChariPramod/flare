'use client';

import { useId, useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { Tag, TagRuler } from './tag';
import styles from './tag-input.module.css';
import { addTags, emailProblem, splitTags } from './tags';
import { FieldBox, useField, type FieldTone } from './text-field';
import field from './text-field.module.css';
import { useFit } from './use-fit';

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
  overflow = 'wrap',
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
  overflow?: 'wrap' | 'count';
  className?: string;
}) {
  const control = useField({ id, invalid });
  const hintId = useId();
  const box = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const stay = useRef(false);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(false);
  const [fresh, setFresh] = useState<string[]>([]);
  const [draft, setDraft] = useState('');
  const [news, setNews] = useState('');
  const locked = disabled || readOnly;
  const oneLine = overflow === 'count';
  const measured = useFit(box, ruler, {
    total: values.length,
    keep: readOnly ? 0 : 40,
    more: 44,
    active: oneLine,
  });
  const fits = values.length ? Math.max(measured, 1) : 0;
  const hidden = values.length - fits;
  if (open && !hidden) setOpen(false);
  const closed = !draft && (readOnly || (max !== undefined && values.length >= max));

  const commit = (text: string) => {
    const result = addTags(values, splitTags(text), max);
    const added = result.tags.slice(values.length);
    if (added.length) onValuesChange(result.tags);
    setPicked(false);
    setFresh(added);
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
  const removeButtons = (list: Element | null) => [
    ...(list?.querySelectorAll<HTMLButtonElement>('[data-slot="tag-remove"]') ?? []),
  ];
  const remove = (index: number, from?: HTMLElement) => {
    const buttons = removeButtons(from?.closest('[role="list"]') ?? null);
    const place = buttons.indexOf(from as HTMLButtonElement);
    onValuesChange(values.filter((_, item) => item !== index));
    setPicked(false);
    setNews(`${values[index]} removed.`);
    (buttons[place + 1] ?? buttons[place - 1] ?? input.current)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const { selectionStart, selectionEnd } = event.currentTarget;
    const atStart = selectionStart === 0 && selectionEnd === 0;
    if (event.key === 'Backspace' && !draft && values.length && !locked) {
      event.preventDefault();
      if (event.repeat) return;
      if (picked) return remove(values.length - 1);
      setPicked(true);
      setNews(`${values.at(-1)} selected. Press Backspace again to remove it.`);
      if (hidden) {
        stay.current = true;
        setOpen(true);
      }
      return;
    }
    if (picked && event.key !== 'Shift') setPicked(false);
    if (event.key === 'Enter' && draft.trim()) {
      event.preventDefault();
      commit(draft);
    } else if (event.key === 'ArrowLeft' && atStart && values.length && !locked) {
      event.preventDefault();
      removeButtons(box.current).at(-1)?.focus();
    }
  };
  const onTagKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const from = event.currentTarget;
    const buttons = removeButtons(from.closest('[role="list"]'));
    const place = buttons.indexOf(from);
    if (event.key === 'ArrowLeft') buttons[place - 1]?.focus();
    else if (event.key === 'ArrowRight') {
      (buttons[place + 1] ?? (box.current?.contains(from) ? input.current : null))?.focus();
    } else if (['Backspace', 'Delete', 'Enter', ' '].includes(event.key)) remove(index, from);
    else return;
    event.preventDefault();
  };
  const tag = (value: string, index: number) => (
    <Tag
      key={value}
      value={value}
      problem={validate(value)}
      picked={picked && index === values.length - 1}
      fresh={fresh.includes(value)}
      disabled={disabled}
      onRemove={readOnly ? undefined : () => remove(index)}
      onRemoveKeyDown={(event) => onTagKeyDown(event, index)}
    />
  );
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
      data-overflow={overflow}
      className={`${styles.box} ${className}`}
    >
      <span ref={box} className={styles.tags}>
        <span role="list" aria-label={`${label} added`} className={styles.list}>
          {values.slice(0, fits).map(tag)}
        </span>
        {hidden > 0 && (
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger
              data-slot="tag-more"
              data-invalid={values.slice(fits).some((value) => validate(value)) || undefined}
              aria-label={`${hidden} more. Show all ${values.length}`}
              disabled={disabled}
              className={styles.more}
            >
              +{hidden}
            </PopoverTrigger>
            <PopoverContent
              aria-label={`${label}, all ${values.length}`}
              className={styles.all}
              onPointerDown={(event) => event.stopPropagation()}
              onOpenAutoFocus={(event) => {
                if (!stay.current) return;
                stay.current = false;
                event.preventDefault();
              }}
              onInteractOutside={(event) => {
                if (event.target === input.current) event.preventDefault();
              }}
              onCloseAutoFocus={(event) => {
                if (document.activeElement === input.current) event.preventDefault();
              }}
            >
              <span role="list" aria-label={`${label} added`} className={styles.everyone}>
                {values.map(tag)}
              </span>
            </PopoverContent>
          </Popover>
        )}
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
            setPicked(false);
            if (/[,;]/.test(text)) commit(text);
            else setDraft(text);
          }}
          onPaste={onPaste}
          onKeyDown={onKeyDown}
          onBlur={() => {
            setPicked(false);
            if (draft.trim()) commit(draft);
          }}
        />
        {oneLine && <TagRuler ref={ruler} labels={values} removable={!readOnly} />}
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
