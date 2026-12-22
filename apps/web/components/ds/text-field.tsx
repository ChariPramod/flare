'use client';

import { CircleAlert, Eye, EyeOff, X } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { IconButton } from './button';
import { useDelayed } from './delayed';
import { focusSource } from './input-source';
import { IconSwap } from './motion';
import { Spinner } from './spinner';
import styles from './text-field.module.css';

export type FieldSize = 'sm' | 'md' | 'lg';
export type FieldTone = 'surface' | 'well';

type FieldState = { id: string; labelId: string; messageId: string; invalid: boolean };
const FieldContext = createContext<FieldState | null>(null);

export function useField({
  id,
  invalid,
  describedBy,
}: {
  id?: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  const field = useContext(FieldContext);
  const own = useId();
  return {
    id: id ?? field?.id ?? own,
    labelId: field?.labelId,
    invalid: invalid ?? field?.invalid ?? false,
    describedBy: [field?.messageId, describedBy].filter(Boolean).join(' ') || undefined,
  };
}

export function FieldBox({
  size = 'md',
  tone = 'well',
  invalid = false,
  disabled = false,
  readOnly = false,
  className = '',
  children,
  ...rest
}: HTMLAttributes<HTMLSpanElement> & {
  size?: FieldSize;
  tone?: FieldTone;
  invalid?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  const focusControl = (event: PointerEvent<HTMLElement>) => {
    if ((event.target as Element).closest('input, textarea, button, a')) return;
    event.preventDefault();
    event.currentTarget
      .querySelector<HTMLElement>('input:not(:disabled), textarea:not(:disabled)')
      ?.focus();
  };
  return (
    <span
      onPointerDown={focusControl}
      {...rest}
      {...focusSource}
      data-size={size}
      data-tone={tone}
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
      data-readonly={readOnly || undefined}
      className={`${styles.box} ${className}`}
    >
      {children}
    </span>
  );
}

export function setNativeValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

export function ClearButton({ label = 'Clear', onClear }: { label?: string; onClear: () => void }) {
  return (
    <span className={styles.clear} data-slot="clear">
      <IconButton label={label} size="xs" onClick={onClear}>
        <X size={16} aria-hidden="true" />
      </IconButton>
    </span>
  );
}

export type InputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'prefix'> &
  Pick<ComponentProps<'input'>, 'ref'> & {
    size?: FieldSize;
    tone?: FieldTone;
    invalid?: boolean;
    leading?: ReactNode;
    trailing?: ReactNode;
    clearable?: boolean;
    prefix?: ReactNode;
    suffix?: ReactNode;
    loading?: boolean;
    mono?: boolean;
  };

export function Input({
  size = 'md',
  tone = 'well',
  invalid,
  leading,
  trailing,
  clearable = false,
  prefix,
  suffix,
  loading = false,
  mono = false,
  className = '',
  id,
  disabled,
  readOnly,
  placeholder,
  'aria-describedby': describedBy,
  ...rest
}: InputProps) {
  const own = useId();
  const field = useField({ id, invalid, describedBy });
  const waiting = useDelayed(loading);
  const around = [field.describedBy, prefix && `${own}-prefix`, suffix && `${own}-suffix`];
  return (
    <FieldBox
      data-slot="input"
      data-mono={mono || undefined}
      size={size}
      tone={tone}
      invalid={field.invalid}
      disabled={disabled}
      readOnly={readOnly}
      className={className}
    >
      {prefix && (
        <span id={`${own}-prefix`} data-slot="input-prefix" className={styles.segment}>
          {prefix}
        </span>
      )}
      {leading && (
        <span data-slot="input-leading" className={styles.leading}>
          {leading}
        </span>
      )}
      <input
        {...rest}
        id={field.id}
        disabled={disabled}
        readOnly={readOnly}
        placeholder={placeholder ?? (clearable ? ' ' : undefined)}
        aria-invalid={field.invalid || undefined}
        aria-describedby={around.filter(Boolean).join(' ') || undefined}
        aria-busy={waiting || undefined}
        className={styles.control}
      />
      {clearable && !disabled && !readOnly && (
        <ClearButton
          onClear={() => {
            const input = document.getElementById(field.id) as HTMLInputElement;
            setNativeValue(input, '');
            input.focus();
          }}
        />
      )}
      {waiting ? (
        <span data-slot="input-loading" className={styles.trailing}>
          <Spinner size={16} label={null} />
        </span>
      ) : (
        trailing && (
          <span data-slot="input-trailing" className={styles.trailing}>
            {trailing}
          </span>
        )
      )}
      {suffix && (
        <span id={`${own}-suffix`} data-slot="input-suffix" className={styles.segment}>
          {suffix}
        </span>
      )}
    </FieldBox>
  );
}

export function PasswordInput({
  autoComplete = 'current-password',
  ...props
}: Omit<InputProps, 'type' | 'trailing' | 'clearable' | 'mono'>) {
  const [shown, setShown] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const form = button.current?.form;
    const hide = () => setShown(false);
    form?.addEventListener('submit', hide);
    return () => form?.removeEventListener('submit', hide);
  }, []);
  return (
    <Input
      {...props}
      type={shown ? 'text' : 'password'}
      mono={shown}
      autoComplete={autoComplete}
      spellCheck={false}
      autoCapitalize="none"
      trailing={
        <IconButton
          ref={button}
          label="Show password"
          size="xs"
          aria-pressed={shown}
          disabled={props.disabled}
          onClick={() => setShown(!shown)}
        >
          <IconSwap active={shown} icon={<Eye size={16} />} activeIcon={<EyeOff size={16} />} />
        </IconButton>
      }
    />
  );
}

export function Field({
  label,
  help,
  error,
  optional = false,
  count,
  id,
  className = '',
  children,
}: {
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  optional?: boolean;
  count?: { value: number; max: number };
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  const own = useId();
  const controlId = id ?? own;
  const invalid = Boolean(error);
  const state = {
    id: controlId,
    labelId: `${controlId}-label`,
    messageId: `${controlId}-message`,
    invalid,
  };
  return (
    <div
      data-slot="field"
      data-invalid={invalid || undefined}
      className={`${styles.field} ${className}`}
    >
      <div className={styles.labelRow}>
        <label
          id={state.labelId}
          htmlFor={controlId}
          data-slot="field-label"
          className={styles.label}
        >
          {label}
        </label>
        {optional && <span className={styles.optional}>Optional</span>}
      </div>
      <FieldContext value={state}>{children}</FieldContext>
      <div id={state.messageId} data-slot="field-message" className={styles.messageRow}>
        <span aria-live="polite" className={styles.message}>
          {invalid && <CircleAlert size={14} aria-hidden="true" />}
          <span>{error || help}</span>
        </span>
        {count && (
          <span className={styles.count} data-over={count.value > count.max || undefined}>
            {count.value} / {count.max}
            <span className="visually-hidden"> characters</span>
          </span>
        )}
      </div>
    </div>
  );
}
