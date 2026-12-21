'use client';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { ChevronDown, UserRound } from 'lucide-react';
import { useApi } from '../../lib/api';
import { fieldLabel } from './field-label';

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
  className = 'button compact',
  disabled = false,
  text = 'Insert contact detail',
}: {
  fields: string[];
  onPick: (name: string) => void;
  className?: string;
  disabled?: boolean;
  text?: string;
}) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <button
          type="button"
          className={className}
          disabled={disabled}
          aria-label="Insert contact detail"
          title="Insert contact detail"
        >
          <UserRound size={14} aria-hidden="true" />
          {text}
          <ChevronDown size={12} aria-hidden="true" />
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="menu"
          align="start"
          sideOffset={6}
          style={{ maxHeight: 320, overflow: 'auto' }}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {fields.map((name) => (
            <Menu.Item
              key={name}
              className="menu-item"
              onSelect={() => requestAnimationFrame(() => onPick(name))}
            >
              {fieldLabel(name)}
            </Menu.Item>
          ))}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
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
