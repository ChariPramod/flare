'use client';
import { useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Copy,
  GripVertical,
  Italic,
  Link2,
  List,
  ListOrdered,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { Button, IconButton } from '../ds/button';
import { Popover, PopoverAnchor, PopoverContent } from '../ds/popover';
import { Input } from '../ds/text-field';
import { Tooltip } from '../ds/tooltip';
import type { CanvasActions } from './canvas';
import { blockNames, type Block } from './design';
import { FieldMenu } from './field-menu';
import styles from './block-bar.module.css';

const icon = { size: 16, 'aria-hidden': true } as const;

function LinkBox({
  address,
  linked,
  onApply,
}: {
  address: string;
  linked: boolean;
  onApply: (address: string) => void;
}) {
  const [link, setLink] = useState(address);
  return (
    <div className={styles.link}>
      <Input
        aria-label="Link address"
        placeholder="https://yourdomain.com"
        inputMode="url"
        value={link}
        maxLength={2000}
        className={styles.address}
        onChange={(event) => setLink(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          onApply(link);
        }}
      />
      <Button variant="primary" disabled={!link.trim()} onClick={() => onApply(link)}>
        Apply
      </Button>
      {linked && <Button onClick={() => onApply('')}>Remove</Button>}
    </div>
  );
}

export function BlockBar({
  block,
  fields,
  actions,
  onSettings,
}: {
  block: Block;
  fields: string[];
  actions: CanvasActions;
  onSettings?: () => void;
}) {
  const [link, setLink] = useState<{ address: string; linked: boolean }>();
  const [linking, setLinking] = useState(false);
  const name = blockNames[block.type].toLowerCase();
  const text = () => actions.tools(block.id);
  const size = onSettings ? 'lg' : 'sm';
  const tool = (label: string, picture: ReactNode, act: () => void, shortcut?: string) => (
    <Tooltip label={label} shortcut={shortcut}>
      <IconButton
        label={label}
        size={size}
        onMouseDown={(event) => event.preventDefault()}
        onClick={act}
      >
        {picture}
      </IconButton>
    </Tooltip>
  );
  return (
    <div
      className={styles.bar}
      role="toolbar"
      aria-label={`${blockNames[block.type]} tools`}
      onClick={(event) => event.stopPropagation()}
      onFocus={(event) => event.stopPropagation()}
    >
      <span
        className={styles.handle}
        title="Drag to move"
        aria-hidden="true"
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => actions.grab(event, { id: block.id })}
      >
        <GripVertical size={16} />
      </span>
      {onSettings && tool('Block settings', <SlidersHorizontal {...icon} />, onSettings)}
      {block.type === 'text' && (
        <>
          {tool('Bold', <Bold {...icon} />, () => text()?.format('bold'), '⌘B')}
          {tool('Italic', <Italic {...icon} />, () => text()?.format('italic'), '⌘I')}
          <Popover open={linking} onOpenChange={setLinking}>
            <PopoverAnchor asChild>
              <span className={styles.anchor}>
                {tool('Link', <Link2 {...icon} />, () => {
                  const address = text()!.currentLink().address;
                  setLink({ address, linked: Boolean(address) });
                  setLinking(!linking);
                })}
              </span>
            </PopoverAnchor>
            <PopoverContent
              aria-label="Link"
              className={styles.popover}
              onKeyDown={(event) => event.stopPropagation()}
              onPointerDownOutside={(event) => {
                if ((event.target as Element).closest('[aria-label="Link"]'))
                  event.preventDefault();
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                if (document.activeElement === document.body) text()?.focus();
              }}
            >
              {link && (
                <LinkBox
                  {...link}
                  onApply={(address) => {
                    text()?.setLink(address.trim());
                    setLinking(false);
                  }}
                />
              )}
            </PopoverContent>
          </Popover>
          {tool('Bulleted list', <List {...icon} />, () => text()?.format('insertUnorderedList'))}
          {tool('Numbered list', <ListOrdered {...icon} />, () =>
            text()?.format('insertOrderedList'),
          )}
        </>
      )}
      {['heading', 'text', 'button'].includes(block.type) && (
        <FieldMenu fields={fields} size={size} onPick={(field) => text()?.insertField(field)} />
      )}
      <span className={styles.line} aria-hidden="true" />
      {tool(`Move ${name} up`, <ArrowUp {...icon} />, () => actions.move(block.id, -1), '⌥↑')}
      {tool(`Move ${name} down`, <ArrowDown {...icon} />, () => actions.move(block.id, 1), '⌥↓')}
      {block.type !== 'footer' &&
        tool(`Duplicate ${name}`, <Copy {...icon} />, () => actions.duplicate(block.id), '⌘D')}
      {tool(`Delete ${name}`, <Trash2 {...icon} />, () => actions.remove(block.id), '⌫')}
    </div>
  );
}
