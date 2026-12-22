'use client';

import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Ellipsis,
  Trash2,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import type { KeyboardEvent } from 'react';
import { IconButton } from '../ds/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ds/menu';
import { CardFace } from '../workflows/step-card';
import card from '../workflows/step-card.module.css';
import canvas from '../workflows/workflow-canvas.module.css';
import { kindName } from '../workflows/steps';
import {
  branchesOf,
  branchName,
  canCopy,
  placesTo,
  stepAbove,
  stepBelow,
  stepSummary,
  triggerId,
  type Definition,
  type Place,
  type SequenceStep,
} from './sequence';
import styles from './sequence-canvas.module.css';

export type SequenceActions = {
  select: (id: string) => void;
  focus: (id: string) => void;
  add: (place: Place) => void;
  up: (id: string) => void;
  down: (id: string) => void;
  copy: (id: string) => void;
  remove: (id: string) => void;
};
export type SequenceView = {
  definition: Definition;
  problems: Map<string, string>;
  templates: Map<string, string>;
  selected: string | null;
  editable: boolean;
  canAdd: boolean;
};
type Props = { id: string; view: SequenceView; actions: SequenceActions };

const allowed = ({ definition, editable, canAdd }: SequenceView, step: SequenceStep) => ({
  up: editable && Boolean(stepAbove(definition, step.id)),
  down: editable && Boolean(stepBelow(definition, step.id)),
  copy: canAdd && canCopy(step),
  remove: editable && definition.steps.length > 1,
});

export function SequenceMenu({ id, view, actions }: Props) {
  const step = view.definition.steps.find((item) => item.id === id);
  if (!step || !view.editable) return null;
  const can = allowed(view, step);
  return (
    <Menu>
      <MenuTrigger asChild>
        <IconButton label={`Actions for ${step.name || 'this step'}`} size="sm">
          <Ellipsis size={16} aria-hidden="true" />
        </IconButton>
      </MenuTrigger>
      <MenuContent align="end" className={card.menu}>
        <MenuItem
          icon={<ArrowUp size={16} />}
          shortcut="⌥↑"
          disabled={!can.up}
          onSelect={() => actions.up(id)}
        >
          Move up
        </MenuItem>
        <MenuItem
          icon={<ArrowDown size={16} />}
          shortcut="⌥↓"
          disabled={!can.down}
          onSelect={() => actions.down(id)}
        >
          Move down
        </MenuItem>
        <MenuSeparator />
        {branchesOf(step).map((branch) => {
          const name = branchName(step, branch);
          return (
            <MenuItem
              key={branch}
              icon={<ChevronDown size={16} />}
              disabled={!view.canAdd}
              onSelect={() => actions.add({ from: id, branch })}
            >
              {name ? `Add a step under “${name}”` : 'Add a step after'}
            </MenuItem>
          );
        })}
        <MenuItem
          icon={<Copy size={16} />}
          shortcut="⌘D"
          disabled={!can.copy}
          onSelect={() => actions.copy(id)}
        >
          Duplicate
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<Trash2 size={16} />}
          shortcut="⌫"
          tone="danger"
          disabled={!can.remove}
          onSelect={() => actions.remove(id)}
        >
          Remove step
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function neighbour({ definition }: SequenceView, id: string, key: string) {
  const step = definition.steps.find((item) => item.id === id);
  const targets = step ? branchesOf(step).map((branch) => step[branch]) : [definition.entry];
  if (key === 'ArrowDown') return targets.find(Boolean);
  const [place] = placesTo(definition, id);
  if (!place) return undefined;
  if (key === 'ArrowUp') return place.from ?? triggerId;
  const parent = definition.steps.find((item) => item.id === place.from);
  if (!parent) return undefined;
  const side = branchesOf(parent)[key === 'ArrowLeft' ? 0 : 1];
  return side && side !== place.branch ? parent[side] : undefined;
}

export function SequenceCard({ id, view, actions }: Props) {
  const { definition, problems, templates, selected, editable } = view;
  const step = definition.steps.find((item) => item.id === id);
  if (!step) return null;
  const can = allowed(view, step);
  const problem = problems.get(id);
  const onKeyDown = (event: KeyboardEvent) => {
    const { key } = event;
    if (event.altKey && key === 'ArrowUp' && can.up) actions.up(id);
    else if (event.altKey && key === 'ArrowDown' && can.down) actions.down(id);
    else if (key.startsWith('Arrow') && !event.altKey) {
      const to = neighbour(view, id, key);
      if (!to) return;
      actions.focus(to);
    } else if (key.toLowerCase() === 'd' && (event.metaKey || event.ctrlKey) && editable) {
      if (can.copy) actions.copy(id);
    } else if ((key === 'Delete' || key === 'Backspace') && can.remove) actions.remove(id);
    else return;
    event.preventDefault();
  };
  return (
    <CardFace
      id={id}
      type={step.type}
      kind={kindName(step.type)}
      name={step.name || 'No name yet'}
      summary={stepSummary(step, templates)}
      note={
        problem && (
          <>
            <TriangleAlert size={12} aria-hidden="true" />
            <span>{problem}</span>
          </>
        )
      }
      noteTone="amber"
      selected={selected === id}
      shortcuts={editable ? 'Alt+ArrowUp Alt+ArrowDown Meta+D Control+D Delete' : undefined}
      onOpen={() => actions.select(id)}
      onKeyDown={onKeyDown}
    >
      <SequenceMenu id={id} view={view} actions={actions} />
    </CardFace>
  );
}

export function TriggerCard({ view, actions }: Omit<Props, 'id'>) {
  const { definition, problems, selected } = view;
  return (
    <button
      type="button"
      data-step={triggerId}
      data-selected={selected === triggerId || undefined}
      data-problem={problems.has(triggerId) || undefined}
      aria-current={selected === triggerId ? 'step' : undefined}
      className={`${canvas.trigger} ${styles.trigger}`}
      onClick={() => actions.select(triggerId)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' || !definition.entry) return;
        event.preventDefault();
        actions.focus(definition.entry);
      }}
    >
      <Zap size={16} aria-hidden="true" />
      <span className={canvas.triggerWords}>
        <span>Starts when a contact has</span>
        <code>{definition.trigger || 'no event yet'}</code>
      </span>
    </button>
  );
}
