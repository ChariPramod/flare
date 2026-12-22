'use client';
import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { createPortal } from 'react-dom';
import {
  afterBlock,
  blockNames,
  canPlace,
  createBlock,
  duplicateBlock,
  findBlock,
  insertBlock,
  locate,
  moveBlock,
  nudgeBlock,
  parseDesign,
  removeBlock,
  switchColumn,
  updateBlock,
  type Block,
  type BlockType,
  type Design,
  type Position,
  type SavedDesign,
} from './design';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from '../ds/drawer';
import { Kbd } from '../ds/kbd';
import { Segment, Segmented } from '../ds/segmented';
import { BlockBar } from './block-bar';
import { BlockList, canvasStyle, type CanvasActions } from './canvas';
import { useContactFields } from './field-menu';
import { palette } from './palette';
import { emptyHistory, record, redo, undo, type History } from './history';
import { BlockSettings, EmailSettings } from './inspector';
import { DesignPreview } from './preview';
import { limitProblem, shortenDesign } from './limits';
import { designIssues, renderDesign } from './render';
import type { TextTools } from './rich-text';
import { TopBar } from './top-bar';
import { useBlockDrag, type DragSource } from './use-block-drag';
import { useGlide } from './use-glide';
import canvasStyles from './canvas.module.css';
import styles from './email-builder.module.css';

const typed: BlockType[] = ['heading', 'text', 'button'];
const threeColumns = 820;
const phone = 600;

export type RenderedEmail = { html: string; text: string; variables: Record<string, string> };

export default function EmailBuilder({
  value,
  onChange,
  onUseHtml,
  subject = '',
  disabled = false,
}: {
  value: SavedDesign;
  onChange: (design: SavedDesign, rendered: RenderedEmail) => void;
  onUseHtml?: (rendered?: RenderedEmail) => void;
  subject?: string;
  disabled?: boolean;
}) {
  const design = useMemo(() => parseDesign(value), [value]);
  if (!design) {
    const problem = limitProblem(value);
    const shorter = disabled || !problem ? null : shortenDesign(value);
    return (
      <Banner
        tone="red"
        action={
          !disabled && (
            <span className={styles.ways}>
              {onUseHtml && (
                <Button variant="outline" size="sm" onClick={() => onUseHtml()}>
                  Edit as HTML
                </Button>
              )}
              {shorter && (
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => onChange(shorter, renderDesign(shorter, subject))}
                >
                  Shorten it to fit
                </Button>
              )}
            </span>
          )
        }
      >
        {problem
          ? `This design is too long to open here. ${problem} Nothing was changed.`
          : 'This design cannot be opened here. It may come from a newer version. Nothing was changed.'}
        {shorter && ' You can cut the part that is too long, or keep everything as HTML.'}
      </Banner>
    );
  }
  return (
    <Builder
      value={value}
      design={design}
      onChange={onChange}
      onUseHtml={onUseHtml}
      subject={subject}
      disabled={disabled}
    />
  );
}

function Builder({
  value,
  design,
  onChange,
  onUseHtml,
  subject,
  disabled,
}: {
  value: SavedDesign;
  design: Design;
  onChange: (design: SavedDesign, rendered: RenderedEmail) => void;
  onUseHtml?: (rendered?: RenderedEmail) => void;
  subject: string;
  disabled: boolean;
}) {
  const { names: fields, known } = useContactFields();
  const knownFields = fields.join(' ');
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const texts = useRef(new Map<string, TextTools>());
  const history = useRef<History<SavedDesign>>(emptyHistory());
  const latest = useRef(value);
  const [mode, setMode] = useState('design');
  const [panel, setPanel] = useState('email');
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; edit: boolean; at: number } | null>(null);
  const [message, setMessage] = useState('');
  const [refused, setRefused] = useState('');
  const [width, setWidth] = useState(Infinity);
  const [sheet, setSheet] = useState({ open: false, kind: 'email' });
  const [steps, setSteps] = useState({ undo: false, redo: false });
  const issues = useMemo(
    () => designIssues(design, subject, known ? knownFields.split(' ') : undefined),
    [design, subject, known, knownFields],
  );
  const block = findBlock(design, selected);
  const narrow = width < threeColumns;
  const holdPlaces = useGlide(canvas, design);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (value === latest.current) return;
    const same = JSON.stringify(parseDesign(latest.current)) === JSON.stringify(design);
    latest.current = value;
    if (same) return;
    history.current = emptyHistory();
    setSteps({ undo: false, redo: false });
  }, [value, design]);

  const publish = (next: SavedDesign, parsed: Design) => {
    latest.current = next;
    setSteps({
      undo: history.current.past.length > 0,
      redo: history.current.future.length > 0,
    });
    onChange(next, renderDesign(parsed, subject));
  };
  const change = (edit: (design: Design) => Design, tag = '') => {
    if (disabled) return false;
    const next = edit(design);
    if (next === design) return true;
    if (!parseDesign(next)) {
      setRefused(limitProblem(next) ?? 'That change does not work here, so nothing was changed.');
      return false;
    }
    setRefused('');
    history.current = record(history.current, latest.current, tag, Date.now());
    if (!tag) holdPlaces();
    publish(next, next);
    return true;
  };
  const travel = (direction: typeof undo | typeof redo, said: string) => {
    const result = direction(history.current, latest.current);
    if (!result || disabled) return;
    history.current = result.history;
    setRefused('');
    holdPlaces();
    publish(result.value, parseDesign(result.value)!);
    setMessage(said);
  };
  const select = (id: string | null) => {
    setSelected(id);
    setPanel(id ? 'block' : 'email');
  };
  const goTo = (id: string, edit = false) => {
    select(id);
    setFocus({ id, edit, at: Date.now() });
  };
  const add = (type: BlockType, position = afterBlock(design, type, selected)) => {
    const created = createBlock(type);
    if (!canPlace(design, created, position)) return;
    if (!change((current) => insertBlock(current, created, position))) return;
    goTo(created.id, typed.includes(type));
    setMessage(`${blockNames[type]} added.`);
  };
  const place = (id: string, next: Design) => {
    if (next === design || !change(() => next)) return;
    goTo(id);
    const at = locate(next, id)!;
    setMessage(`Moved to position ${at.index + 1}.`);
  };
  const drag = useBlockDrag({
    canvas,
    fits: (source, position) => {
      const item = 'id' in source ? findBlock(design, source.id) : ({ type: source.type } as Block);
      return (
        Boolean(item) &&
        !('id' in source && position.parent === source.id) &&
        canPlace(design, item!, position)
      );
    },
    drop: (source, position) => {
      if ('id' in source) place(source.id, moveBlock(design, source.id, position));
      else add(source.type, position);
    },
  });
  const stays = (source: DragSource, position: Position) =>
    'id' in source && moveBlock(design, source.id, position) === design;
  const actions: CanvasActions = {
    select,
    refuse: setRefused,
    update: (id, next, tag) =>
      change((current) => updateBlock(current, id, next), tag && `${id}:${tag}`),
    move: (id, step) => place(id, nudgeBlock(design, id, step)),
    side: (id, side) => place(id, switchColumn(design, id, side)),
    duplicate: (id) => {
      const result = duplicateBlock(design, id);
      if (!result || !change(() => result.design)) return;
      goTo(result.id);
      setMessage('Block duplicated.');
    },
    remove: (id) => {
      const at = locate(design, id);
      const next = removeBlock(design, id);
      change(() => next);
      const near = at?.parent ? at.parent : (next.blocks[at?.index ?? 0] ?? next.blocks.at(-1))?.id;
      if (near) goTo(near);
      else select(null);
      setMessage('Block deleted. Use undo to bring it back.');
    },
    grab: drag.grab,
    tools: (id) => texts.current.get(id),
    keepTools: (id, tools) => {
      if (tools) texts.current.set(id, tools);
      else texts.current.delete(id);
    },
  };
  const blockSettings = block && (
    <BlockSettings
      key={block.id}
      block={block}
      design={design}
      change={change}
      update={(next, tag) => actions.update(block.id, next, tag)}
      fields={fields}
    />
  );
  const emailSettings = (
    <EmailSettings design={design} change={change} fields={fields} subject={subject} />
  );
  const { dragging } = drag;
  const dropAt =
    dragging && drag.dropAt && !stays(dragging.source, drag.dropAt) ? drag.dropAt : null;
  const held =
    dragging && ('id' in dragging.source ? findBlock(design, dragging.source.id) : dragging.source);
  const HeldIcon = palette.find(({ type }) => type === held?.type)?.icon;
  const blockSheet = sheet.kind === 'block' && block;
  const footerTaken = design.blocks.some((item) => item.type === 'footer');

  return (
    <div
      ref={root}
      className={styles.builder}
      data-narrow={narrow || undefined}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement)
          event.preventDefault();
        if (!(event.metaKey || event.ctrlKey) || disabled) return;
        const key = event.key.toLowerCase();
        if (key !== 'z' && key !== 'y') return;
        event.preventDefault();
        if (key === 'y' || event.shiftKey) travel(redo, 'Change restored.');
        else travel(undo, 'Change undone.');
      }}
    >
      <div className={styles.frame}>
        <TopBar
          mode={mode}
          onModeChange={(next) => {
            setFocus(null);
            setMode(next);
          }}
          phone={width < phone}
          narrow={narrow}
          disabled={disabled}
          steps={steps}
          onUndo={() => travel(undo, 'Change undone.')}
          onRedo={() => travel(redo, 'Change restored.')}
          issues={disabled ? [] : issues}
          onShow={(id) => {
            setMode('design');
            goTo(id);
          }}
          footerTaken={footerTaken}
          onAdd={add}
          onEmailSettings={() => setSheet({ open: true, kind: 'email' })}
          onUseHtml={onUseHtml && (() => onUseHtml(renderDesign(design, subject)))}
        >
          {refused && (
            <div className={styles.refused}>
              <Banner tone="red" onDismiss={() => setRefused('')}>
                {refused}
              </Banner>
            </div>
          )}
          {narrow && mode === 'design' && block && !disabled && (
            <div className={styles.tools}>
              <BlockBar
                key={block.id}
                block={block}
                fields={fields}
                actions={actions}
                onSettings={() => setSheet({ open: true, kind: 'block' })}
              />
            </div>
          )}
        </TopBar>
        <p className="visually-hidden" role="status" aria-live="polite">
          {message}
        </p>
        {mode === 'preview' ? (
          <DesignPreview design={design} subject={subject} />
        ) : (
          <div className={styles.workspace} data-read-only={disabled || undefined}>
            {!disabled && !narrow && (
              <div className={styles.palette} role="group" aria-label="Add a block">
                {palette.map(({ type, icon: Icon }) => (
                  <button
                    type="button"
                    key={type}
                    aria-label={`Add ${blockNames[type].toLowerCase()}`}
                    disabled={type === 'footer' && footerTaken}
                    data-dragged={
                      (dragging && 'type' in dragging.source && dragging.source.type === type) ||
                      undefined
                    }
                    className={`pressable ${styles.tile}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onPointerDown={(event) => drag.grab(event, { type })}
                    onClick={() => !drag.wasDragged() && add(type)}
                  >
                    <Icon size={18} aria-hidden="true" />
                    {blockNames[type]}
                  </button>
                ))}
              </div>
            )}
            <div
              ref={canvas}
              className={canvasStyles.desk}
              data-canvas
              data-narrow={narrow || undefined}
              data-dragging={dragging ? true : undefined}
              style={{ background: design.style.background }}
              onClick={() => select(null)}
            >
              <div className={canvasStyles.card} style={canvasStyle(design)}>
                <BlockList
                  place={{ parent: null }}
                  shared={{
                    design,
                    selected,
                    focus,
                    dragged: dragging && 'id' in dragging.source ? dragging.source.id : null,
                    dropAt,
                    fields,
                    disabled,
                    narrow,
                    actions,
                  }}
                />
              </div>
            </div>
            {!disabled && !narrow && (
              <aside className={styles.inspector} aria-label="Settings">
                <Segmented
                  block
                  label="Settings for"
                  value={block ? panel : 'email'}
                  onValueChange={setPanel}
                >
                  <Segment value="block" disabled={!block}>
                    {block ? blockNames[block.type] : 'Block'}
                  </Segment>
                  <Segment value="email">Whole email</Segment>
                </Segmented>
                <div
                  key={panel === 'block' && block ? block.id : 'email'}
                  className={styles.settings}
                >
                  {panel === 'block' && blockSettings ? blockSettings : emailSettings}
                </div>
              </aside>
            )}
          </div>
        )}
      </div>
      {!disabled && mode === 'design' && !narrow && (
        <p className={styles.hint}>
          Drag a block by its handle, or select it and press <Kbd>⌥↑</Kbd> <Kbd>⌥↓</Kbd> to move it.{' '}
          <Kbd>Enter</Kbd> starts typing and <Kbd>Esc</Kbd> leaves the text.
        </p>
      )}
      {narrow && !disabled && (
        <Drawer open={sheet.open} onOpenChange={(open) => setSheet({ ...sheet, open })}>
          <DrawerContent
            side={width < phone ? 'bottom' : 'right'}
            className={styles.sheet}
            aria-describedby={undefined}
          >
            <DrawerHeader
              title={blockSheet ? `${blockNames[blockSheet.type]} settings` : 'Email settings'}
            />
            <DrawerBody>{blockSheet ? blockSettings : emailSettings}</DrawerBody>
          </DrawerContent>
        </Drawer>
      )}
      {dragging && held && HeldIcon && (
        <Ghost
          ref={drag.ghost}
          x={dragging.x}
          y={dragging.y}
          icon={<HeldIcon size={16} aria-hidden="true" />}
        >
          {blockNames[held.type]}
        </Ghost>
      )}
    </div>
  );
}

function Ghost({
  ref,
  x,
  y,
  icon,
  children,
}: {
  ref: Ref<HTMLDivElement>;
  x: number;
  y: number;
  icon: ReactNode;
  children: ReactNode;
}) {
  return createPortal(
    <div
      ref={ref}
      aria-hidden="true"
      className={styles.ghost}
      style={{ translate: `${x}px ${y}px` }}
    >
      <span className={styles.chip}>
        {icon}
        {children}
      </span>
    </div>,
    document.body,
  );
}
