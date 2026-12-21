'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Columns2,
  Eye,
  Heading,
  ImageIcon,
  Minus,
  MousePointerClick,
  MoveVertical,
  PanelBottom,
  Pencil,
  Redo2,
  Type,
  Undo2,
} from 'lucide-react';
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
import { BlockList, canvasStyle, type CanvasActions } from './canvas';
import { useContactFields } from './field-menu';
import { emptyHistory, record, redo, undo, type History } from './history';
import { BlockSettings, EmailSettings } from './inspector';
import { DesignPreview } from './preview';
import { limitProblem, shortenDesign } from './limits';
import { designIssues, renderDesign } from './render';
import { Button, ConfirmButton, ErrorBox } from '../ui';
import styles from './email-builder.module.css';

const palette: { type: BlockType; icon: typeof Type }[] = [
  { type: 'heading', icon: Heading },
  { type: 'text', icon: Type },
  { type: 'image', icon: ImageIcon },
  { type: 'button', icon: MousePointerClick },
  { type: 'columns', icon: Columns2 },
  { type: 'divider', icon: Minus },
  { type: 'spacer', icon: MoveVertical },
  { type: 'footer', icon: PanelBottom },
];
const typed: BlockType[] = ['heading', 'text', 'button'];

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
      <div className="error-box" role="alert">
        <p>
          {problem
            ? `This design is too long to open here. ${problem} Nothing was changed.`
            : 'This design cannot be opened here. It may come from a newer version. Nothing was changed.'}
        </p>
        {shorter && <p>You can cut the part that is too long, or keep everything as HTML.</p>}
        {!disabled && (
          <div className="actions">
            {shorter && (
              <Button
                type="button"
                className="primary"
                onClick={() => onChange(shorter, renderDesign(shorter, subject))}
              >
                Shorten it to fit
              </Button>
            )}
            {onUseHtml && (
              <Button type="button" onClick={() => onUseHtml()}>
                Edit as HTML
              </Button>
            )}
          </div>
        )}
      </div>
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
  const history = useRef<History<SavedDesign>>(emptyHistory());
  const latest = useRef(value);
  const [mode, setMode] = useState<'design' | 'preview'>('design');
  const [panel, setPanel] = useState<'block' | 'email'>('email');
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; edit: boolean; at: number } | null>(null);
  const [drag, setDrag] = useState<{ id: string } | { type: BlockType } | null>(null);
  const [dropAt, setDropAt] = useState<Position | null>(null);
  const [message, setMessage] = useState('');
  const [refused, setRefused] = useState('');
  const [narrow, setNarrow] = useState(false);
  const [steps, setSteps] = useState({ undo: false, redo: false });
  const issues = useMemo(
    () => designIssues(design, subject, known ? knownFields.split(' ') : undefined),
    [design, subject, known, knownFields],
  );
  const block = findBlock(design, selected);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setNarrow(entry!.contentRect.width < 820));
    observer.observe(root.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (value === latest.current) return;
    latest.current = value;
    history.current = emptyHistory();
    setSteps({ undo: false, redo: false });
  }, [value]);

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
    publish(next, next);
    return true;
  };
  const travel = (direction: typeof undo | typeof redo, said: string) => {
    const result = direction(history.current, latest.current);
    if (!result || disabled) return;
    history.current = result.history;
    setRefused('');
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
  const clearDrag = () => {
    setDrag(null);
    setDropAt(null);
  };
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
    dragStart: (id) => setDrag({ id }),
    dragOver: (position) => {
      if (!drag) return false;
      const item = 'id' in drag ? findBlock(design, drag.id) : ({ type: drag.type } as Block);
      if (
        !item ||
        ('id' in drag && position.parent === drag.id) ||
        !canPlace(design, item, position)
      )
        return false;
      if (JSON.stringify(position) !== JSON.stringify(dropAt)) setDropAt(position);
      return true;
    },
    dragEnd: clearDrag,
    drop: () => {
      if (drag && dropAt) {
        if ('id' in drag) place(drag.id, moveBlock(design, drag.id, dropAt));
        else add(drag.type, dropAt);
      }
      clearDrag();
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
  const inlineSettings = narrow && blockSettings && (
    <section
      className={styles.inlineSettings}
      aria-label={`${blockNames[block.type]} settings`}
      onClick={(event) => event.stopPropagation()}
      onFocus={(event) => event.stopPropagation()}
    >
      {blockSettings}
    </section>
  );

  return (
    <div
      ref={root}
      className={`${styles.builder} ${narrow ? styles.narrow : ''}`}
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
      <div className={styles.top}>
        <div className={styles.segments} role="group" aria-label="Editor view">
          <button type="button" aria-pressed={mode === 'design'} onClick={() => setMode('design')}>
            <Pencil size={15} aria-hidden="true" /> Design
          </button>
          <button
            type="button"
            aria-pressed={mode === 'preview'}
            onClick={() => {
              setFocus(null);
              setMode('preview');
            }}
          >
            <Eye size={15} aria-hidden="true" /> Preview
          </button>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Undo"
          title="Undo"
          disabled={!steps.undo || disabled}
          onClick={() => travel(undo, 'Change undone.')}
        >
          <Undo2 size={17} />
        </button>
        <button
          type="button"
          className="icon-button"
          aria-label="Redo"
          title="Redo"
          disabled={!steps.redo || disabled}
          onClick={() => travel(redo, 'Change restored.')}
        >
          <Redo2 size={17} />
        </button>
        {onUseHtml && !disabled && (
          <span className={styles.topEnd}>
            <ConfirmButton
              className="compact"
              title="Switch to HTML?"
              description="You will edit the code of this email directly. This is one-way: you cannot come back to the visual editor with this content."
              onConfirm={async () => onUseHtml(renderDesign(design, subject))}
            >
              Edit as HTML
            </ConfirmButton>
          </span>
        )}
      </div>
      <p className="sr-only" role="status" aria-live="polite">
        {message}
      </p>
      {refused && (
        <div className={styles.refused}>
          <ErrorBox error={refused} />
        </div>
      )}
      {issues.length > 0 && !disabled && (
        <details className={styles.issues}>
          <summary>
            {issues.length === 1 ? '1 thing to check' : `${issues.length} things to check`} before
            sending
          </summary>
          <ul>
            {issues.map((issue) => (
              <li key={`${issue.id}:${issue.message}`}>
                <span>{issue.message}</span>
                {issue.id && (
                  <button
                    type="button"
                    onClick={() => {
                      setMode('design');
                      goTo(issue.id!);
                    }}
                  >
                    Show
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {mode === 'preview' ? (
        <DesignPreview design={design} subject={subject} />
      ) : (
        <div className={styles.workspace}>
          {!disabled && (
            <div className={styles.palette} role="group" aria-label="Add a block">
              <span className={styles.paletteTitle}>Add a block</span>
              {palette.map(({ type, icon: Icon }) => (
                <button
                  type="button"
                  key={type}
                  aria-label={`Add ${blockNames[type].toLowerCase()}`}
                  draggable
                  disabled={
                    type === 'footer' && design.blocks.some((item) => item.type === 'footer')
                  }
                  onClick={() => add(type)}
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move';
                    event.dataTransfer.setData('text/plain', '');
                    setDrag({ type });
                  }}
                  onDragEnd={clearDrag}
                >
                  <Icon size={18} aria-hidden="true" />
                  {blockNames[type]}
                </button>
              ))}
            </div>
          )}
          <div
            className={styles.desk}
            data-canvas
            style={{ background: design.style.background }}
            onClick={() => select(null)}
          >
            <div className={styles.card} style={canvasStyle(design)}>
              <BlockList
                place={{ parent: null }}
                shared={{
                  design,
                  selected,
                  focus,
                  dropAt,
                  fields,
                  disabled,
                  actions,
                  settings: inlineSettings,
                }}
              />
            </div>
          </div>
          {!disabled && (
            <aside className={styles.inspector} aria-label="Settings">
              {narrow ? (
                <>
                  <h3>Whole email</h3>
                  {emailSettings}
                </>
              ) : (
                <>
                  <div className={styles.segments} role="group" aria-label="Settings for">
                    <button
                      type="button"
                      aria-pressed={panel === 'block' && Boolean(block)}
                      disabled={!block}
                      onClick={() => setPanel('block')}
                    >
                      {block ? blockNames[block.type] : 'Block'}
                    </button>
                    <button
                      type="button"
                      aria-pressed={panel === 'email' || !block}
                      onClick={() => setPanel('email')}
                    >
                      Whole email
                    </button>
                  </div>
                  {panel === 'block' && blockSettings ? blockSettings : emailSettings}
                </>
              )}
            </aside>
          )}
        </div>
      )}
      {!disabled && mode === 'design' && !narrow && (
        <p className="small muted">
          Drag a block by its handle, or select it and press Alt with the up or down arrow. Press
          Enter to type and Escape to leave the text.
        </p>
      )}
    </div>
  );
}
