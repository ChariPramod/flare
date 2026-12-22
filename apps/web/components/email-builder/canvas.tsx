'use client';
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react';
import { ImageIcon } from 'lucide-react';
import { BlockBar } from './block-bar';
import {
  blockNames,
  blocksAt,
  fonts,
  type Block,
  type Design,
  type Place,
  type Position,
} from './design';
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
import type { DragSource } from './use-block-drag';
import styles from './canvas.module.css';

export type CanvasActions = {
  select: (id: string | null) => void;
  update: (id: string, change: Partial<Block>, tag?: string) => boolean;
  refuse: (reason: string) => void;
  move: (id: string, step: -1 | 1) => void;
  side: (id: string, side: 0 | 1) => void;
  duplicate: (id: string) => void;
  remove: (id: string) => void;
  grab: (event: PointerEvent<HTMLElement>, source: DragSource) => void;
  tools: (id: string) => TextTools | undefined;
  keepTools: (id: string, tools: TextTools | null) => void;
};
type Shared = {
  design: Design;
  selected: string | null;
  focus: { id: string; edit: boolean; at: number } | null;
  dragged: string | null;
  dropAt: Position | null;
  fields: string[];
  disabled: boolean;
  narrow: boolean;
  actions: CanvasActions;
};

const samePlace = (first: Place, second: Place) =>
  first.parent === second.parent &&
  (first.parent === null || (second.parent !== null && first.side === second.side));

export function BlockList({ place, shared }: { place: Place; shared: Shared }) {
  const { design, dropAt } = shared;
  const blocks = blocksAt(design, place);
  const at = dropAt && samePlace(dropAt, place) ? dropAt.index : -1;
  return (
    <div
      data-list
      data-parent={place.parent ?? undefined}
      data-side={place.parent === null ? undefined : place.side}
      className={`${styles.list} ${place.parent === null ? '' : styles.column}`}
    >
      {!blocks.length && (
        <p className={styles.emptyList} data-drop={at === 0 || undefined}>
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
  const { design, selected, actions, disabled, fields, narrow } = shared;
  const root = useRef<HTMLDivElement>(null);
  const active = selected === block.id && !disabled;
  const focus = shared.focus?.id === block.id ? shared.focus : null;
  const reach = useEffectEvent((edit: boolean) => {
    const text = actions.tools(block.id);
    if (edit && text) text.focus(true);
    else root.current?.focus();
    root.current?.scrollIntoView({ block: 'nearest' });
  });
  useEffect(() => {
    if (focus) reach(focus.edit);
  }, [focus]);
  const nested = place.parent !== null;
  const space = block.type === 'spacer' || block.type === 'columns' ? 0 : 10;
  return (
    <div
      ref={root}
      data-block={block.type}
      data-id={block.id}
      data-drop={drop || undefined}
      data-dragged={shared.dragged === block.id || undefined}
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
          actions.tools(block.id)?.focus();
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
      {active && !narrow && (
        <div
          className={styles.rail}
          data-end={(place.parent !== null && place.side === 1) || undefined}
        >
          <BlockBar block={block} fields={fields} actions={actions} />
        </div>
      )}
      <BlockContent block={block} design={design} shared={shared} />
    </div>
  );
}

const pixels = (size: { size: number; line: number }): CSSProperties => ({
  fontSize: size.size,
  lineHeight: size.line,
});

function BlockContent({ block, design, shared }: { block: Block; design: Design; shared: Shared }) {
  const { actions, disabled } = shared;
  const tools = (value: TextTools | null) => actions.keepTools(block.id, value);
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
