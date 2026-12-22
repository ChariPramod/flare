'use client';
import { useRef, useState, type ReactNode } from 'react';
import {
  Code2,
  Ellipsis,
  Eye,
  Pencil,
  Plus,
  Redo2,
  SlidersHorizontal,
  TriangleAlert,
  Undo2,
} from 'lucide-react';
import { Button, IconButton } from '../ds/button';
import { ConfirmDialog } from '../ds/dialog';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ds/menu';
import { Popover, PopoverContent, PopoverTrigger } from '../ds/popover';
import { Segment, Segmented } from '../ds/segmented';
import { Tooltip } from '../ds/tooltip';
import { blockNames, type BlockType } from './design';
import { palette } from './palette';
import styles from './top-bar.module.css';

type Issue = { id: string | null; message: string };

const icon = { size: 16, 'aria-hidden': true } as const;

function Checks({
  issues,
  phone,
  onShow,
}: {
  issues: Issue[];
  phone: boolean;
  onShow: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const shown = useRef(false);
  const words = `${issues.length === 1 ? '1 thing' : `${issues.length} things`} to check before sending`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {phone ? (
          <IconButton label={words} count={issues.length} size="sm">
            <TriangleAlert {...icon} />
          </IconButton>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className={styles.checks}
            leading={<TriangleAlert {...icon} />}
          >
            {words}
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className={styles.popover}
        title="Before you send"
        description="These are only reminders. You can still save."
        onOpenAutoFocus={() => {
          shown.current = false;
        }}
        onCloseAutoFocus={(event) => {
          if (shown.current) event.preventDefault();
        }}
      >
        <ul className={styles.issues}>
          {issues.map((issue) => (
            <li key={`${issue.id}:${issue.message}`}>
              <span>{issue.message}</span>
              {issue.id && (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    shown.current = true;
                    setOpen(false);
                    onShow(issue.id!);
                  }}
                >
                  Show
                </Button>
              )}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function TopBar({
  mode,
  onModeChange,
  phone,
  narrow,
  disabled,
  steps,
  onUndo,
  onRedo,
  issues,
  onShow,
  footerTaken,
  onAdd,
  onEmailSettings,
  onUseHtml,
  children,
}: {
  mode: string;
  onModeChange: (mode: string) => void;
  phone: boolean;
  narrow: boolean;
  disabled: boolean;
  steps: { undo: boolean; redo: boolean };
  onUndo: () => void;
  onRedo: () => void;
  issues: Issue[];
  onShow: (id: string) => void;
  footerTaken: boolean;
  onAdd: (type: BlockType) => void;
  onEmailSettings: () => void;
  onUseHtml?: () => void;
  children: ReactNode;
}) {
  const [leaving, setLeaving] = useState(false);
  const designing = mode === 'design' && !disabled;
  return (
    <div className={styles.top}>
      <div className={styles.row}>
        <Segmented label="Editor view" value={mode} onValueChange={onModeChange}>
          <Segment
            value="design"
            label="Design"
            icon={<Pencil {...icon} />}
            children={phone ? undefined : 'Design'}
          />
          <Segment
            value="preview"
            label="Preview"
            icon={<Eye {...icon} />}
            children={phone ? undefined : 'Preview'}
          />
        </Segmented>
        {!disabled && (
          <div className={styles.steps}>
            <Tooltip label="Undo" shortcut="⌘Z">
              <IconButton label="Undo" size="sm" disabled={!steps.undo} onClick={onUndo}>
                <Undo2 {...icon} />
              </IconButton>
            </Tooltip>
            <Tooltip label="Redo" shortcut="⇧⌘Z">
              <IconButton label="Redo" size="sm" disabled={!steps.redo} onClick={onRedo}>
                <Redo2 {...icon} />
              </IconButton>
            </Tooltip>
          </div>
        )}
        <div className={styles.end}>
          {issues.length > 0 && <Checks issues={issues} phone={phone} onShow={onShow} />}
          {designing && narrow && (
            <Menu>
              <MenuTrigger asChild>
                <Button size="sm" variant="outline" leading={<Plus {...icon} />}>
                  Add
                </Button>
              </MenuTrigger>
              <MenuContent align="end" onCloseAutoFocus={(event) => event.preventDefault()}>
                {palette.map(({ type, icon: Icon }) => (
                  <MenuItem
                    key={type}
                    icon={<Icon />}
                    disabled={type === 'footer' && footerTaken}
                    onSelect={() => requestAnimationFrame(() => onAdd(type))}
                  >
                    {blockNames[type]}
                  </MenuItem>
                ))}
              </MenuContent>
            </Menu>
          )}
          {!disabled && narrow && (
            <Menu>
              <MenuTrigger asChild>
                <IconButton label="More for this email" size="sm">
                  <Ellipsis {...icon} />
                </IconButton>
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem icon={<SlidersHorizontal />} onSelect={onEmailSettings}>
                  Email settings
                </MenuItem>
                {onUseHtml && (
                  <MenuItem icon={<Code2 />} onSelect={() => setLeaving(true)}>
                    Edit as HTML
                  </MenuItem>
                )}
              </MenuContent>
            </Menu>
          )}
          {!disabled && !narrow && onUseHtml && (
            <Button
              variant="ghost"
              size="sm"
              leading={<Code2 {...icon} />}
              onClick={() => setLeaving(true)}
            >
              Edit as HTML
            </Button>
          )}
        </div>
      </div>
      {children}
      {onUseHtml && (
        <ConfirmDialog
          open={leaving}
          onOpenChange={setLeaving}
          title="Switch to HTML?"
          description="You will edit the code of this email directly. This is one-way: you cannot come back to the visual editor with this content."
          icon={<Code2 size={18} aria-hidden="true" />}
          confirmLabel="Switch to HTML"
          confirmVariant="primary"
          cancelLabel="Keep the design"
          onConfirm={onUseHtml}
        />
      )}
    </div>
  );
}
