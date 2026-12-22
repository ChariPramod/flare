'use client';

import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  Copy,
  Ellipsis,
  Split,
  Trash2,
} from 'lucide-react';
import type { KeyboardEvent, ReactNode } from 'react';
import { IconButton } from '../ds/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ds/menu';
import styles from './step-card.module.css';
import { StepIcon } from './step-icon';
import { kindName, stepCondition, stepSummary, type Step } from './steps';

export type StepActions = {
  select: (index: number) => void;
  focus: (index: number) => void;
  add: (index: number) => void;
  move: (from: number, to: number) => void;
  copy: (index: number) => void;
  remove: (index: number) => void;
};

export type StepCardProps = {
  step: Step;
  index: number;
  count: number;
  selected: boolean;
  editable: boolean;
  full: boolean;
  actions: StepActions;
};

export function StepMenu({
  step,
  index,
  count,
  editable,
  full,
  actions,
}: Omit<StepCardProps, 'selected'>) {
  if (!editable) return null;
  return (
    <Menu>
      <MenuTrigger asChild>
        <IconButton label={`Actions for ${step.name || 'this step'}`} size="sm">
          <Ellipsis size={16} aria-hidden="true" />
        </IconButton>
      </MenuTrigger>
      <MenuContent align="end" className={styles.menu}>
        <MenuItem
          icon={<ArrowUp size={16} />}
          shortcut="⌥↑"
          disabled={index === 0}
          onSelect={() => actions.move(index, index - 1)}
        >
          Move up
        </MenuItem>
        <MenuItem
          icon={<ArrowDown size={16} />}
          shortcut="⌥↓"
          disabled={index === count - 1}
          onSelect={() => actions.move(index, index + 1)}
        >
          Move down
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<ChevronUp size={16} />}
          disabled={full}
          onSelect={() => actions.add(index)}
        >
          Add a step before
        </MenuItem>
        <MenuItem
          icon={<ChevronDown size={16} />}
          disabled={full}
          onSelect={() => actions.add(index + 1)}
        >
          Add a step after
        </MenuItem>
        <MenuItem
          icon={<Copy size={16} />}
          shortcut="⌘D"
          disabled={full}
          onSelect={() => actions.copy(index)}
        >
          Duplicate
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<Trash2 size={16} />}
          shortcut="⌫"
          tone="danger"
          onSelect={() => actions.remove(index)}
        >
          Remove step
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

export function CardFace({
  id,
  type,
  kind,
  name,
  summary,
  note,
  noteTone,
  selected,
  shortcuts,
  onOpen,
  onKeyDown,
  children,
}: {
  id: string | number;
  type: string;
  kind: string;
  name: string;
  summary: string;
  note?: ReactNode;
  noteTone?: 'amber';
  selected: boolean;
  shortcuts?: string;
  onOpen: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
  children?: ReactNode;
}) {
  return (
    <div className={styles.card} data-selected={selected || undefined}>
      <button
        type="button"
        data-step={id}
        aria-current={selected ? 'step' : undefined}
        aria-keyshortcuts={shortcuts}
        className={styles.open}
        onClick={onOpen}
        onKeyDown={onKeyDown}
      >
        <StepIcon type={type} />
        <span className={styles.words}>
          <span className={styles.kind}>{kind}</span>
          <span className={styles.name}>{name}</span>
          <span className={styles.summary}>{summary}</span>
          {note && (
            <span className={styles.note} data-tone={noteTone}>
              {note}
            </span>
          )}
        </span>
      </button>
      {children && <span className={`nodrag ${styles.more}`}>{children}</span>}
    </div>
  );
}

export function StepCard(props: StepCardProps) {
  const { step, index, count, selected, editable, full, actions } = props;
  const condition = stepCondition(step);
  const onKeyDown = (event: KeyboardEvent) => {
    const by = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
    const to = index + by;
    if (by && !event.altKey && to >= 0 && to < count) actions.focus(to);
    else if (by && event.altKey && editable && to >= 0 && to < count) actions.move(index, to);
    else if (event.key.toLowerCase() === 'd' && (event.metaKey || event.ctrlKey) && editable) {
      if (!full) actions.copy(index);
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && editable)
      actions.remove(index);
    else return;
    event.preventDefault();
  };
  return (
    <CardFace
      id={index}
      type={step.type}
      kind={`Step ${index + 1} · ${kindName(step.type)}`}
      name={step.name || 'No name yet'}
      summary={stepSummary(step)}
      note={
        condition && (
          <>
            <Split size={12} aria-hidden="true" />
            <span>{condition}</span>
          </>
        )
      }
      selected={selected}
      shortcuts={editable ? 'Alt+ArrowUp Alt+ArrowDown Meta+D Control+D Delete' : undefined}
      onOpen={() => actions.select(index)}
      onKeyDown={onKeyDown}
    >
      <StepMenu {...props} />
    </CardFace>
  );
}
