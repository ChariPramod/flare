'use client';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, Tag, Tags } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../lib/api';
import { IconButton } from '../ds/button';
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
} from '../ds/menu';
import { toast } from '../ds/toast';
import { Tooltip } from '../ds/tooltip';
import { message } from '../sending-parts';
import { threadPath } from './data';
import { LabelDot } from './label-chip';
import type { AppliedLabel } from './labels';
import styles from './conversation.module.css';

export function useLabelling(inbox: string, thread: string) {
  const client = useQueryClient();
  return async (label: AppliedLabel, on: boolean) => {
    const path = `${threadPath(inbox, thread)}/labels`;
    try {
      if (on) await api(path, 'POST', { labels: [label.id] });
      else await api(`${path}/${label.id}`, 'DELETE');
      await client.invalidateQueries({ queryKey: ['api'] });
    } catch (error) {
      toast.error('The label was not changed', { description: message(error) });
    }
  };
}

export function LabelMenu({
  inbox,
  thread,
  labels,
  applied,
  open,
  onOpenChange,
  onManage,
}: {
  inbox: string;
  thread: string;
  labels: AppliedLabel[];
  applied: AppliedLabel[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onManage: () => void;
}) {
  const change = useLabelling(inbox, thread);
  const [wanted, setWanted] = useState<{ from: AppliedLabel[]; on: Record<string, boolean> }>({
    from: applied,
    on: {},
  });
  const on = wanted.from === applied ? wanted.on : {};
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <Tooltip label="Label" shortcut="L">
        <MenuTrigger asChild>
          <IconButton label="Label" size="sm" shortcut="L">
            <Tag size={16} aria-hidden="true" />
          </IconButton>
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="end" className={styles.labelMenu}>
        <MenuLabel>Labels</MenuLabel>
        {labels.map((label) => (
          <MenuCheckboxItem
            key={label.id}
            icon={<LabelDot color={label.color} />}
            checked={on[label.id] ?? applied.some(({ id }) => id === label.id)}
            onCheckedChange={(next) => {
              setWanted({ from: applied, on: { ...on, [label.id]: next } });
              void change(label, next);
            }}
          >
            {label.name}
          </MenuCheckboxItem>
        ))}
        {labels.length > 0 && <MenuSeparator />}
        <MenuItem
          icon={labels.length ? <Tags size={16} /> : <Plus size={16} />}
          onSelect={onManage}
        >
          {labels.length ? 'Manage labels' : 'Create a label'}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
