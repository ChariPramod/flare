'use client';

import { Plus } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Button } from './button';
import { AppliedFilter } from './filter-chip';
import { newFilter, operatorsOf, valueText, type Filter, type FilterField } from './filter-logic';
import styles from './filters.module.css';
import { Kbd } from './kbd';
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from './menu';
import { usePageKey } from './page-keys';
import { Input } from './text-field';

export type { Filter, FilterField } from './filter-logic';

function ValueForm({
  field,
  value,
  onApply,
}: {
  field: FilterField;
  value: string;
  onApply: (value: string) => void;
}) {
  return (
    <form
      className={styles.form}
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onApply(String(new FormData(event.currentTarget).get('value')).trim());
      }}
    >
      <Input
        size="sm"
        name="value"
        autoComplete="off"
        inputMode={field.inputMode}
        aria-label={field.label}
        defaultValue={value}
        trailing={field.unit}
      />
      <Button type="submit" size="sm" variant="primary">
        Apply
      </Button>
    </form>
  );
}

export function Filters({
  fields,
  value,
  onValueChange,
  shortcut = 'F',
}: {
  fields: FilterField[];
  value: Filter[];
  onValueChange: (filters: Filter[]) => void;
  shortcut?: string | null;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const [first] = useState(() => new Set(value.map((filter) => filter.id)));
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Filter | null>(null);
  const keepFocus = useRef(false);
  usePageKey(shortcut ?? undefined, () => {
    add.current?.focus();
    setAdding(true);
  });

  const shown =
    draft && !value.some((filter) => filter.id === draft.id) ? [...value, draft] : value;
  const change = (next: Filter) => {
    if (value.some((filter) => filter.id === next.id)) {
      onValueChange(value.map((filter) => (filter.id === next.id ? next : filter)));
    } else if (next.values.length) onValueChange([...value, next]);
    setDraft(next);
  };
  const focusAfter = (index: number) => {
    requestAnimationFrame(() => {
      const crosses = root.current?.querySelectorAll<HTMLElement>('[data-slot="filter-remove"]');
      (crosses?.[Math.min(index, crosses.length - 1)] ?? add.current)?.focus();
    });
  };
  const remove = (filter: Filter) => {
    const index = shown.indexOf(filter);
    setDraft(null);
    onValueChange(value.filter((item) => item.id !== filter.id));
    focusAfter(index);
  };
  const leaveFocus = (event: Event) => {
    if (keepFocus.current) event.preventDefault();
    keepFocus.current = false;
  };
  const pickField = (field: FilterField) => {
    const next = newFilter(field, value);
    keepFocus.current = true;
    setDraft(next);
    setEditing(next.id);
  };
  const editValue = (filter: Filter, open: boolean) => {
    setEditing(open ? filter.id : null);
    if (open || filter.values.length) return;
    remove(filter);
  };

  return (
    <div ref={root} role="group" aria-label="Filters" data-slot="filters" className={styles.root}>
      {shown.map((filter) => {
        const field = fields.find((item) => item.id === filter.field)!;
        const operators = operatorsOf(field);
        const operator = operators.find((item) => item.value === filter.operator)!.label;
        const text = valueText(field, filter.values);
        const open = editing === filter.id;
        const onOpenChange = (next: boolean) => editValue(filter, next);
        return (
          <AppliedFilter
            key={filter.id}
            id={`${id}-${filter.id}`}
            name={field.label}
            icon={field.icon}
            operator={operator}
            arrived={!first.has(filter.id)}
            onRemove={() => remove(filter)}
            editors={{
              field: {
                label: `Filter by ${field.label}. Change`,
                onCloseAutoFocus: leaveFocus,
                menu: (
                  <MenuRadioGroup
                    value={field.id}
                    onValueChange={(next) => {
                      const other = fields.find((item) => item.id === next)!;
                      if (other.id === field.id) return;
                      keepFocus.current = true;
                      change({ ...newFilter(other, []), id: filter.id });
                      setEditing(filter.id);
                    }}
                  >
                    {fields.map((item) => (
                      <MenuRadioItem key={item.id} value={item.id} icon={item.icon}>
                        {item.label}
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                ),
              },
              operator: {
                label: `${field.label} ${operator}. Change`,
                menu: (
                  <MenuRadioGroup
                    value={filter.operator}
                    onValueChange={(next) => change({ ...filter, operator: next })}
                  >
                    {operators.map((item) => (
                      <MenuRadioItem key={item.value} value={item.value}>
                        {item.label}
                      </MenuRadioItem>
                    ))}
                  </MenuRadioGroup>
                ),
              },
              value: field.options
                ? {
                    label: `${field.label} ${operator} ${text}. Change`,
                    open,
                    onOpenChange,
                    menu: field.options.map((option) => (
                      <MenuCheckboxItem
                        key={option.value}
                        checked={filter.values.includes(option.value)}
                        onCheckedChange={(checked) =>
                          change({
                            ...filter,
                            values: checked
                              ? [...filter.values, option.value]
                              : filter.values.filter((item) => item !== option.value),
                          })
                        }
                      >
                        {option.label}
                      </MenuCheckboxItem>
                    )),
                  }
                : {
                    label: `${field.label} ${operator} ${text}. Change`,
                    open,
                    onOpenChange,
                    form: (
                      <ValueForm
                        field={field}
                        value={filter.values[0] ?? ''}
                        onApply={(next) => {
                          if (!next) return editValue({ ...filter, values: [] }, false);
                          change({ ...filter, values: [next] });
                          setEditing(null);
                        }}
                      />
                    ),
                  },
            }}
          >
            {text}
          </AppliedFilter>
        );
      })}
      <Menu open={adding} onOpenChange={setAdding}>
        <MenuTrigger asChild>
          <Button
            ref={add}
            variant="dashed"
            size="sm"
            aria-keyshortcuts={shortcut ?? undefined}
            leading={<Plus size={16} aria-hidden="true" />}
            trailing={
              shortcut && !shown.length ? (
                <Kbd aria-hidden="true" className={styles.key}>
                  {shortcut}
                </Kbd>
              ) : undefined
            }
          >
            Add filter
          </Button>
        </MenuTrigger>
        <MenuContent onCloseAutoFocus={leaveFocus}>
          {fields.map((field) => (
            <MenuItem key={field.id} icon={field.icon} onSelect={() => pickField(field)}>
              {field.label}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
      {value.length > 0 && (
        <Button
          variant="ghost"
          size="sm"
          className={styles.clear}
          onClick={() => {
            setDraft(null);
            onValueChange([]);
            focusAfter(0);
          }}
        >
          Clear
        </Button>
      )}
    </div>
  );
}
