'use client';

import type { KeyboardEvent } from 'react';
import { Segment, Segmented } from '../ds/segmented';
import type { WorkspaceView } from '../navigation';

const views = [
  ['campaigns', 'Campaigns'],
  ['developer', 'Developer'],
] as const;

function enterChooses(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  event.currentTarget.click();
}

export function ViewSwitch({
  view,
  onSwitch,
}: {
  view: WorkspaceView;
  onSwitch: (view: WorkspaceView) => void;
}) {
  return (
    <Segmented
      role="group"
      tabIndex={-1}
      label="Dashboard view"
      block
      value={view}
      onValueChange={(next) => onSwitch(next as WorkspaceView)}
    >
      {views.map(([value, label]) => (
        <Segment
          key={value}
          value={value}
          role="button"
          tabIndex={0}
          aria-checked={undefined}
          aria-pressed={view === value}
          onKeyDownCapture={enterChooses}
        >
          {label}
        </Segment>
      ))}
    </Segmented>
  );
}
