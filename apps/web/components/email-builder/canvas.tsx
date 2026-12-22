'use client';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Copy,
  GripVertical,
  ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Trash2,
} from 'lucide-react';
import {
  blockNames,
  blocksAt,
  fonts,
  type Block,
  type Design,
  type Place,
  type Position,
} from './design';
import { FieldMenu } from './field-menu';
import {
  buttonPadding,
  cardPadding,
  columnGap,
  cornerRadius,
  headingSizes,
  palette,
  safeImage,
  smallSize,
  textSize,
} from './render';
import RichText, { type TextTools } from './rich-text';
import styles from './email-builder.module.css';

export type CanvasActions = {
  select: (id: string | null) => void;
  update: (id: string, change: Partial<Block>, tag?: string) => boolean;
  refuse: (reason: string) => void;
  move: (id: string, step: -1 | 1) => void;
  side: (id: string, side: 0 | 1) => void;
  duplicate: (id: string) => void;
  remove: (id: string) => void;
  dragStart: (id: string) => void;
  dragOver: (position: Position) => boolean;
  dragEnd: () => void;
  drop: () => void;
};
type Shared = {
  design: Design;
  selected: string | null;
  focus: { id: string; edit: boolean; at: number } | null;
  dropAt: Position | null;
  fields: string[];
  disabled: boolean;
  actions: CanvasActions;
  settings: React.ReactNode;
};

const samePlace = (first: Place, second: Place) =>
  first.parent === second.parent &&
  (first.parent === null || (second.parent !== null && first.side === second.side));

export function BlockList({ place, shared }: { place: Place; shared: Shared }) {
  const { design, dropAt, actions, disabled } = shared;
  const list = useRef<HTMLDivElement>(null);
  const blocks = blocksAt(design, place);
  const at = dropAt && samePlace(dropAt, place) ? dropAt.index : -1;
  return (
    <div
      ref={list}
      className={`${styles.list} ${place.parent === null ? '' : styles.column}`}
      onDragOver={(event) => {
        if (disabled) return;
        const children = [...list.current!.children].filter((child) =>
          child.hasAttribute('data-block'),
        );
        let index = children.findIndex((child) => {
          const box = child.getBoundingClientRect();
          return event.clientY < box.top + box.height / 2;
        });
        if (index < 0) index = children.length;
        if (!actions.dragOver({ ...place, index })) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        actions.drop();
      }}
    >
      {!blocks.length && (
        <p className={`${styles.emptyList} ${at === 0 ? styles.emptyDrop : ''}`}>
          {place.parent === null
            ? 'Add your first block from the list.'
            : 'Empty column. Drag a block here.'}
        </p>
      )}
      {blocks.map((block, index) => (
        <CanvasBlock
          key={block.id}
          block={block}
          index={index}
          count={blocks.length}
          place={place}
          shared={shared}
          drop={at === index ? 'before' : at === index + 1 && at === blocks.length ? 'after' : ''}
        />
      ))}
    </div>
  );
}

function CanvasBlock({
  block,
  index,
  count,
  place,
  shared,
  drop,
}: {
  block: Block;
  index: number;
  count: number;
  place: Place;
  shared: Shared;
  drop: string;
}) {
  const { design, selected, actions, disabled, fields } = shared;
  const root = useRef<HTMLDivElement>(null);
  const tools = useRef<TextTools>(null);
  const active = selected === block.id && !disabled;
  const focus = shared.focus?.id === block.id ? shared.focus : null;
  useEffect(() => {
    if (!focus) return;
    if (focus.edit && tools.current) tools.current.focus(true);
    else root.current?.focus();
    root.current?.scrollIntoView({ block: 'nearest' });
  }, [focus]);
  const nested = place.parent !== null;
  const space = block.type === 'spacer' || block.type === 'columns' ? 0 : 10;
  return (
    <>
      <div
        ref={root}
        data-block={block.type}
        data-drop={drop || undefined}
        role="group"
        aria-label={`${blockNames[block.type]} block, ${index + 1} of ${count}`}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Delete Control+D"
        aria-current={active || undefined}
        tabIndex={disabled ? undefined : 0}
        className={`${styles.block} ${active ? styles.active : ''}`}
        style={{ padding: `${space}px ${nested ? 0 : cardPadding}px` }}
        onFocus={(event) => {
          event.stopPropagation();
          if (!disabled) actions.select(block.id);
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (!disabled) actions.select(block.id);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          const own = event.target === event.currentTarget;
          if (event.key === 'Escape' && !own && !event.defaultPrevented) {
            event.preventDefault();
            event.stopPropagation();
            root.current?.focus();
            return;
          }
          const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
          if (event.altKey && step) {
            event.preventDefault();
            event.stopPropagation();
            actions.move(block.id, step as -1 | 1);
            return;
          }
          if (!own) return;
          if (event.altKey && nested && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
            event.preventDefault();
            event.stopPropagation();
            actions.side(block.id, event.key === 'ArrowLeft' ? 0 : 1);
          } else if (step) {
            event.preventDefault();
            event.stopPropagation();
            const all = [
              ...root
                .current!.closest('[data-canvas]')!
                .querySelectorAll<HTMLElement>('[data-block]'),
            ];
            all[all.indexOf(root.current!) + step]?.focus();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            event.stopPropagation();
            tools.current?.focus();
          } else if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault();
            event.stopPropagation();
            actions.remove(block.id);
          } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'd') {
            event.preventDefault();
            event.stopPropagation();
            actions.duplicate(block.id);
          }
        }}
      >
        {active && (
          <BlockBar
            block={block}
            tools={tools}
            root={root}
            fields={fields}
            actions={actions}
            right={place.parent !== null && place.side === 1}
          />
        )}
        <BlockContent block={block} design={design} shared={shared} tools={tools} />
      </div>
      {active && shared.settings}
    </>
  );
}

function BlockBar({
  block,
  tools,
  root,
  fields,
  actions,
  right,
}: {
  block: Block;
  tools: React.RefObject<TextTools | null>;
  root: React.RefObject<HTMLDivElement | null>;
  fields: string[];
  actions: CanvasActions;
  right: boolean;
}) {
  const [link, setLink] = useState<string>();
  const [linked, setLinked] = useState(false);
  const name = blockNames[block.type].toLowerCase();
  const personal = ['heading', 'text', 'button'].includes(block.type);
  const apply = (address: string) => {
    tools.current?.setLink(address.trim());
    setLink(undefined);
  };
  const tool = (label: string, icon: React.ReactNode, action: () => void, disabled = false) => (
    <button
      type="button"
      className="icon-button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={action}
    >
      {icon}
    </button>
  );
  return (
    <div
      className={`${styles.bar} ${right ? styles.barRight : ''}`}
      role="toolbar"
      aria-label={`${blockNames[block.type]} tools`}
      onClick={(event) => event.stopPropagation()}
      onFocus={(event) => event.stopPropagation()}
    >
      <span
        className={styles.handle}
        draggable
        title="Drag to move"
        aria-hidden="true"
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', '');
          event.dataTransfer.setDragImage(root.current!, 12, 12);
          actions.dragStart(block.id);
        }}
        onDragEnd={actions.dragEnd}
      >
        <GripVertical size={16} />
      </span>
      {block.type === 'text' && (
        <>
          {tool('Bold', <Bold size={15} />, () => tools.current?.format('bold'))}
          {tool('Italic', <Italic size={15} />, () => tools.current?.format('italic'))}
          {tool('Link', <Link2 size={15} />, () => {
            const current = tools.current!.currentLink();
            setLinked(Boolean(current.address));
            setLink(link === undefined ? current.address : undefined);
          })}
          {tool('Bulleted list', <List size={15} />, () =>
            tools.current?.format('insertUnorderedList'),
          )}
          {tool('Numbered list', <ListOrdered size={15} />, () =>
            tools.current?.format('insertOrderedList'),
          )}
        </>
      )}
      {personal && (
        <FieldMenu
          fields={fields}
          text=""
          className={`icon-button ${styles.wideTool}`}
          onPick={(field) => tools.current?.insertField(field)}
        />
      )}
      <i aria-hidden="true" />
      {tool(`Move ${name} up`, <ArrowUp size={15} />, () => actions.move(block.id, -1))}
      {tool(`Move ${name} down`, <ArrowDown size={15} />, () => actions.move(block.id, 1))}
      {block.type !== 'footer' &&
        tool(`Duplicate ${name}`, <Copy size={15} />, () => actions.duplicate(block.id))}
      {tool(`Delete ${name}`, <Trash2 size={15} />, () => actions.remove(block.id))}
      {link !== undefined && (
        <div className={styles.linkBox}>
          <input
            autoFocus
            aria-label="Link address"
            placeholder="https://yourdomain.com"
            value={link}
            maxLength={2000}
            onChange={(event) => setLink(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') {
                event.preventDefault();
                apply(link);
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                setLink(undefined);
                tools.current?.focus();
              }
            }}
          />
          <button
            type="button"
            className="button compact"
            disabled={!link.trim()}
            onClick={() => apply(link)}
          >
            Apply
          </button>
          {linked && (
            <button type="button" className="button compact" onClick={() => apply('')}>
              Remove
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const pixels = (size: { size: number; line: number }): CSSProperties => ({
  fontSize: size.size,
  lineHeight: size.line,
});

function BlockContent({
  block,
  design,
  shared,
  tools,
}: {
  block: Block;
  design: Design;
  shared: Shared;
  tools: React.RefObject<TextTools | null>;
}) {
  const { actions, disabled } = shared;
  const colours = palette(design.style);
  switch (block.type) {
    case 'heading':
      return (
        <RichText
          rich={false}
          tools={tools}
          label="Heading text"
          placeholder="Heading"
          disabled={disabled}
          active={shared.selected === block.id}
          value={block.text}
          onLimit={actions.refuse}
          onChange={(text) => actions.update(block.id, { text }, 'text')}
          style={{
            ...pixels(headingSizes[block.level]),
            fontWeight: 'bold',
            textAlign: block.align,
          }}
        />
      );
    case 'text':
      return (
        <RichText
          rich
          tools={tools}
          label="Text"
          placeholder="Write your message"
          disabled={disabled}
          active={shared.selected === block.id}
          className={styles.rich}
          value={block.content}
          onLimit={actions.refuse}
          onChange={(content) => actions.update(block.id, { content }, 'text')}
          style={{ ...pixels(textSize), textAlign: block.align }}
        />
      );
    case 'image':
      return (
        <div style={{ textAlign: block.align }}>
          <CanvasImage
            key={block.src}
            src={safeImage(block.src)}
            alt={block.alt}
            width={block.width}
          />
        </div>
      );
    case 'button':
      return (
        <div style={{ textAlign: block.align }}>
          <RichText
            rich={false}
            tools={tools}
            label="Button text"
            placeholder="Button"
            disabled={disabled}
            active={shared.selected === block.id}
            value={block.label}
            onLimit={actions.refuse}
            onChange={(label) => actions.update(block.id, { label }, 'label')}
            style={{
              display: block.full ? 'block' : 'inline-block',
              padding: `${buttonPadding.y}px ${buttonPadding.x}px`,
              background: design.style.brand,
              color: colours.button,
              borderRadius: cornerRadius,
              fontSize: 16,
              lineHeight: 1.25,
              fontWeight: 'bold',
              textAlign: 'center',
              maxWidth: '100%',
            }}
          />
        </div>
      );
    case 'divider':
      return <div style={{ borderTop: `1px solid ${colours.line}` }} />;
    case 'spacer':
      return <div className={styles.spacer} style={{ height: block.height }} />;
    case 'columns':
      return (
        <div className={styles.columns} style={{ gap: columnGap }}>
          <BlockList place={{ parent: block.id, side: 0 }} shared={shared} />
          <BlockList place={{ parent: block.id, side: 1 }} shared={shared} />
        </div>
      );
    case 'footer':
      return (
        <div style={{ ...pixels(smallSize), color: colours.muted, textAlign: 'center' }}>
          {block.company.trim() && <div>{block.company}</div>}
          <div style={{ whiteSpace: 'pre-line' }}>
            {block.address.trim() || (
              <em className={styles.missing}>Add your postal address in the settings</em>
            )}
          </div>
          <div style={{ textDecoration: 'underline' }}>
            {block.unsubscribe.trim() || 'Unsubscribe'}
          </div>
        </div>
      );
  }
}

function CanvasImage({ src, alt, width }: { src: string; alt: string; width: number }) {
  const [failed, setFailed] = useState(false);
  if (!src || failed)
    return (
      <div className={styles.imageGap}>
        <ImageIcon size={22} aria-hidden="true" />
        {failed ? 'This image could not be loaded' : 'Add an image address in the settings'}
      </div>
    );
  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setFailed(true)}
      style={{ display: 'inline-block', width: `${width}%`, height: 'auto' }}
    />
  );
}

export function canvasStyle(design: Design): CSSProperties {
  return {
    maxWidth: design.style.width,
    background: design.style.surface,
    color: design.style.text,
    fontFamily: fonts[design.style.font].stack,
    ['--email-brand' as string]: design.style.brand,
  };
}
