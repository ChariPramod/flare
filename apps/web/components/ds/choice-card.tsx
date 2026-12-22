'use client';

import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import * as RadioPrimitive from '@radix-ui/react-radio-group';
import { Check } from 'lucide-react';
import { createContext, useContext, useId, type ComponentProps, type ReactNode } from 'react';
import { Badge } from './badge';
import styles from './choice-card.module.css';
import { useChosen } from './use-chosen';

type Face = {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  badge?: ReactNode;
  value?: ReactNode;
};

const Context = createContext('');

function CardFace({
  id,
  chosen,
  mark,
  title,
  description,
  icon,
  badge,
  value,
}: Face & { id: string; chosen: boolean; mark?: boolean }) {
  return (
    <>
      {(icon || badge !== undefined || mark) && (
        <span className={styles.top}>
          {icon && <span className={styles.icon}>{icon}</span>}
          {badge !== undefined && (
            <span id={`${id}-badge`} className={styles.badge}>
              <Badge tone={chosen ? 'sage' : 'neutral'} variant={chosen ? 'solid' : 'soft'}>
                {badge}
              </Badge>
            </span>
          )}
          {mark && (
            <span className={styles.mark}>
              <Check size={12} aria-hidden="true" />
            </span>
          )}
        </span>
      )}
      <span id={`${id}-title`} className={styles.title}>
        {title}
      </span>
      {value !== undefined && (
        <span id={`${id}-detail`} className={styles.value}>
          {value}
        </span>
      )}
      {description !== undefined && (
        <span id={`${id}-description`} className={styles.description}>
          {description}
        </span>
      )}
    </>
  );
}

const names = (id: string, parts: Record<'detail' | 'description' | 'badge', ReactNode>) => ({
  'aria-labelledby': `${id}-title`,
  'aria-describedby':
    (['detail', 'description', 'badge'] as const)
      .filter((part) => parts[part] !== undefined)
      .map((part) => `${id}-${part}`)
      .join(' ') || undefined,
});

export function ChoiceCards({
  label,
  value,
  defaultValue = '',
  onValueChange,
  className = '',
  children,
  ...rest
}: Omit<ComponentProps<typeof RadioPrimitive.Root>, 'asChild' | 'value' | 'defaultValue'> & {
  label: string;
  value?: string;
  defaultValue?: string;
}) {
  const [chosen, choose] = useChosen(value, defaultValue, onValueChange);
  return (
    <RadioPrimitive.Root
      data-slot="choice-cards"
      aria-label={label}
      {...rest}
      value={chosen}
      onValueChange={choose}
      className={`${styles.cards} ${className}`}
    >
      <Context value={chosen}>{children}</Context>
    </RadioPrimitive.Root>
  );
}

export function ChoiceCard({
  title,
  description,
  icon,
  badge,
  detail,
  value,
  className = '',
  ...rest
}: Omit<ComponentProps<typeof RadioPrimitive.Item>, 'asChild' | 'children' | 'title'> &
  Omit<Face, 'value'> & { detail?: ReactNode }) {
  const id = useId();
  const chosen = useContext(Context) === value;
  return (
    <RadioPrimitive.Item
      data-slot="choice-card"
      {...names(id, { detail, description, badge })}
      {...rest}
      value={value}
      className={`${styles.card} ${className}`}
    >
      <CardFace
        id={id}
        chosen={chosen}
        title={title}
        description={description}
        icon={icon}
        badge={badge}
        value={detail}
      />
    </RadioPrimitive.Item>
  );
}

export function ChoiceCardCheckbox({
  title,
  description,
  icon,
  badge,
  detail,
  checked,
  defaultChecked = false,
  onCheckedChange,
  className = '',
  ...rest
}: Omit<
  ComponentProps<typeof CheckboxPrimitive.Root>,
  'asChild' | 'children' | 'title' | 'checked' | 'defaultChecked' | 'onCheckedChange'
> &
  Omit<Face, 'value'> & {
    detail?: ReactNode;
    checked?: boolean;
    defaultChecked?: boolean;
    onCheckedChange?: (checked: boolean) => void;
  }) {
  const id = useId();
  const [chosen, choose] = useChosen(checked, defaultChecked, onCheckedChange);
  return (
    <CheckboxPrimitive.Root
      data-slot="choice-card"
      {...names(id, { detail, description, badge })}
      {...rest}
      checked={chosen}
      onCheckedChange={(next) => choose(next === true)}
      className={`${styles.card} ${className}`}
    >
      <CardFace
        id={id}
        chosen={chosen}
        mark
        title={title}
        description={description}
        icon={icon}
        badge={badge}
        value={detail}
      />
    </CheckboxPrimitive.Root>
  );
}
