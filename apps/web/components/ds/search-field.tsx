'use client';

import { Search } from 'lucide-react';
import { useRef, type ComponentProps } from 'react';
import { focusSource } from './input-source';
import { Kbd } from './kbd';
import { IconSwap } from './motion';
import { Spinner } from './spinner';
import { ClearButton, FieldBox, setNativeValue, useField, type FieldTone } from './text-field';
import field from './text-field.module.css';
import styles from './search-field.module.css';
import { useDelayed } from './delayed';

type Shared = {
  label?: string;
  placeholder?: string;
  tone?: FieldTone;
  className?: string;
};
type SearchButtonProps = Shared & {
  onOpen: () => void;
  shortcut?: string;
};
type SearchInputProps = Shared &
  Omit<ComponentProps<'input'>, 'size' | 'type' | 'ref'> & {
    onOpen?: undefined;
    loading?: boolean;
  };

export function SearchField(props: SearchButtonProps | SearchInputProps) {
  return props.onOpen ? <SearchButton {...props} /> : <SearchInput {...props} />;
}

function SearchButton({
  label = 'Search',
  placeholder = 'Search',
  tone = 'well',
  shortcut = '⌘K',
  className = '',
  onOpen,
}: SearchButtonProps) {
  return (
    <button
      type="button"
      {...focusSource}
      data-slot="search-field"
      data-tone={tone}
      aria-label={label}
      aria-haspopup="dialog"
      aria-keyshortcuts={shortcut.replace('⌘', 'Meta+')}
      className={`${field.box} ${styles.box} ${styles.button} ${className}`}
      onClick={onOpen}
    >
      <Search size={16} aria-hidden="true" />
      <span className={styles.text}>{placeholder}</span>
      <Kbd variant="boxed" className={styles.shortcut}>
        {shortcut}
      </Kbd>
    </button>
  );
}

function SearchInput({
  label = 'Search',
  placeholder = 'Search',
  tone = 'well',
  loading = false,
  className = '',
  id,
  disabled,
  onKeyDown,
  onOpen: _onOpen,
  ...rest
}: SearchInputProps) {
  const control = useRef<HTMLInputElement>(null);
  const { id: controlId, labelId, describedBy } = useField({ id });
  const waiting = useDelayed(loading);
  const clear = () => {
    setNativeValue(control.current!, '');
    control.current!.focus();
  };
  return (
    <FieldBox
      data-slot="search-field"
      tone={tone}
      disabled={disabled}
      className={`${styles.box} ${className}`}
    >
      <span className={styles.icon}>
        <IconSwap
          active={waiting}
          icon={<Search size={16} aria-hidden="true" />}
          activeIcon={waiting && <Spinner size={16} label={null} />}
        />
      </span>
      <input
        autoComplete="off"
        spellCheck={false}
        data-1p-ignore=""
        {...rest}
        ref={control}
        id={controlId}
        type="search"
        aria-label={labelId ? undefined : label}
        aria-describedby={describedBy}
        aria-busy={waiting || undefined}
        placeholder={placeholder}
        disabled={disabled}
        className={field.control}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.key === 'Escape' && event.currentTarget.value) {
            event.preventDefault();
            event.stopPropagation();
            clear();
          }
        }}
      />
      {!disabled && <ClearButton label="Clear search" onClear={clear} />}
    </FieldBox>
  );
}
