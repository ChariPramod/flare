'use client';

import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { buttonLook, type ButtonLook } from './button';
import { Menu, MenuContent, MenuRadioGroup, MenuRadioItem, MenuTrigger } from './menu';
import { LabelSwap, useWidthGlide } from './swap';
import styles from './split-button.module.css';

export type SplitOption = {
  value: string;
  label: string;
  description?: string;
  icon?: ReactNode;
};

export type SplitButtonProps = ButtonLook & {
  options: [SplitOption, ...SplitOption[]];
  defaultValue?: string;
  menuLabel: string;
  onAction: (value: string) => void;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  className?: string;
};

export function SplitButton({
  options,
  defaultValue,
  menuLabel,
  onAction,
  onValueChange,
  variant = 'primary',
  size = 'md',
  disabled = false,
  className = '',
}: SplitButtonProps) {
  const [value, setValue] = useState(defaultValue);
  const chosen = options.find((option) => option.value === value) ?? options[0];
  const { ref, holdWidth } = useWidthGlide();
  const choose = (next: string) => {
    holdWidth();
    setValue(next);
    onValueChange?.(next);
  };
  return (
    <div
      role="group"
      aria-label={chosen.label}
      data-slot="split-button"
      data-static=""
      data-disabled={disabled || undefined}
      {...buttonLook(variant, size, `${styles.root} ${className}`)}
    >
      <button
        ref={ref}
        type="button"
        disabled={disabled}
        data-slot="split-button-main"
        data-leading={chosen.icon ? '' : undefined}
        className={`${styles.part} ${styles.main}`}
        onClick={() => onAction(chosen.value)}
      >
        {chosen.icon && <span className={styles.icon}>{chosen.icon}</span>}
        <LabelSwap text={chosen.label} kind="choice" />
      </button>
      <span className={styles.line} aria-hidden="true" />
      <Menu>
        <MenuTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            aria-label={menuLabel}
            data-slot="split-button-toggle"
            className={`${styles.part} ${styles.toggle}`}
          >
            <ChevronDown aria-hidden="true" />
          </button>
        </MenuTrigger>
        <MenuContent align="end" className={styles.menu}>
          <MenuRadioGroup value={chosen.value} onValueChange={choose}>
            {options.map((option) => (
              <MenuRadioItem key={option.value} value={option.value} icon={option.icon}>
                <span className={styles.name}>{option.label}</span>
                {option.description && <span className={styles.note}>{option.description}</span>}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
    </div>
  );
}
