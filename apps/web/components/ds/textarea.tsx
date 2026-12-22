'use client';

import { useLayoutEffect, useRef, type ComponentProps } from 'react';
import { FieldBox, useField, type FieldTone } from './text-field';
import styles from './textarea.module.css';

function grow(element: HTMLTextAreaElement) {
  if (CSS.supports('field-sizing', 'content')) return;
  element.style.height = 'auto';
  element.style.height = `${element.scrollHeight}px`;
}

export function Textarea({
  tone = 'well',
  invalid,
  maxHeight = 240,
  className = '',
  id,
  disabled,
  readOnly,
  onInput,
  'aria-describedby': describedBy,
  ...rest
}: Omit<ComponentProps<'textarea'>, 'ref'> & {
  tone?: FieldTone;
  invalid?: boolean;
  maxHeight?: number;
}) {
  const field = useField({ id, invalid, describedBy });
  const control = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (control.current) grow(control.current);
  }, [rest.value]);
  return (
    <FieldBox
      data-slot="textarea"
      tone={tone}
      invalid={field.invalid}
      disabled={disabled}
      readOnly={readOnly}
      className={`${styles.box} ${className}`}
    >
      <textarea
        {...rest}
        ref={control}
        id={field.id}
        disabled={disabled}
        readOnly={readOnly}
        aria-invalid={field.invalid || undefined}
        aria-describedby={field.describedBy}
        onInput={(event) => {
          grow(event.currentTarget);
          onInput?.(event);
        }}
        className={styles.control}
        style={{ maxHeight, ...rest.style }}
      />
    </FieldBox>
  );
}
