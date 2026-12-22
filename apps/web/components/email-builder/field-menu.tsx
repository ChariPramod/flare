'use client';
import { Braces } from 'lucide-react';
import { useApi } from '../../lib/api';
import { IconButton, type ButtonSize } from '../ds/button';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ds/menu';
import { Tooltip } from '../ds/tooltip';
import { fieldLabel } from './field-label';
import styles from './email-builder.module.css';

const standard = ['first_name', 'last_name', 'email'];

export function useContactFields() {
  const properties = useApi<{ name: string }[]>('contact-properties');
  return {
    names: [...new Set([...standard, ...(properties.data ?? []).map((item) => item.name)])],
    known: Boolean(properties.data),
  };
}

export function FieldMenu({
  fields,
  onPick,
  size = 'xs',
}: {
  fields: string[];
  onPick: (name: string) => void;
  size?: ButtonSize;
}) {
  return (
    <Menu modal={false}>
      <Tooltip label="Insert contact detail">
        <MenuTrigger asChild>
          <IconButton label="Insert contact detail" size={size}>
            <Braces size={16} aria-hidden="true" />
          </IconButton>
        </MenuTrigger>
      </Tooltip>
      <MenuContent
        align="end"
        className={styles.fields}
        onPointerDown={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        {fields.map((name) => (
          <MenuItem key={name} onSelect={() => requestAnimationFrame(() => onPick(name))}>
            {fieldLabel(name)}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

export const noRoom = (max: number) =>
  `There is no room for this contact detail. Shorten the text first: it can have at most ${max.toLocaleString('en')} characters.`;

export function insertAtCursor(element: HTMLInputElement | HTMLTextAreaElement, name: string) {
  const token = `{{${name}}}`;
  const start = element.selectionStart ?? element.value.length;
  const end = element.selectionEnd ?? start;
  const value = element.value.slice(0, start) + token + element.value.slice(end);
  if (element.maxLength >= 0 && value.length > element.maxLength) return null;
  requestAnimationFrame(() => {
    element.focus();
    element.setSelectionRange(start + token.length, start + token.length);
  });
  return value;
}
