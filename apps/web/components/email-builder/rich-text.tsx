'use client';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react';
import { limits, type RichNode } from './design';
import { cut, cutRich, hasLongLink, linkLimit, richLength, richLimit, textLimit } from './limits';
import { safeLink } from './render';
import { fieldLabel } from './field-label';
import { domToLine, domToRich, inlineHtml, richToHtml } from './rich-dom';

export type TextTools = {
  focus: (all?: boolean) => void;
  format: (command: 'bold' | 'italic' | 'insertUnorderedList' | 'insertOrderedList') => void;
  insertField: (name: string) => void;
  currentLink: () => { address: string; hasText: boolean };
  setLink: (address: string) => void;
};
type Shared = {
  label: string;
  style: React.CSSProperties;
  className?: string;
  tools?: Ref<TextTools>;
  placeholder: string;
  disabled: boolean;
  active: boolean;
  onLimit: (reason: string) => void;
};
type Props = Shared &
  (
    | { rich: true; value: RichNode[]; onChange: (value: RichNode[]) => boolean }
    | { rich: false; value: string; onChange: (value: string) => boolean }
  );

export default function RichText(props: Props) {
  const { label, style, className, tools, placeholder, disabled, active, onLimit } = props;
  const root = useRef<HTMLDivElement>(null);
  const emitted = useRef('');
  const seen = useRef('');
  const range = useRef<Range | null>(null);
  const current = JSON.stringify(props.value);
  const max = props.rich ? limits.run : limits.line;
  const reason = props.rich ? richLimit : textLimit;

  const read = (node: Node) => (props.rich ? domToRich(node) : domToLine(node));
  const room = () => {
    const size = (node: Node) =>
      props.rich ? richLength(domToRich(node)) : domToLine(node).length;
    const selection = document.getSelection();
    const picked = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const replaced =
      picked && root.current!.contains(picked.commonAncestorContainer)
        ? size(picked.cloneContents())
        : 0;
    return Math.max(0, max - size(root.current!) + replaced);
  };

  const draw = () => {
    root.current!.innerHTML = props.rich ? richToHtml(props.value) : inlineHtml(props.value);
    range.current = null;
    seen.current = JSON.stringify(read(root.current!));
  };
  const mark = (empty: boolean) => root.current?.toggleAttribute('data-empty', empty);
  useLayoutEffect(() => {
    if (current === emitted.current) return;
    emitted.current = current;
    draw();
    mark(!root.current!.textContent!.replace(/\u200B/g, ''));
  });
  useEffect(() => {
    if (!active && /\{\{/.test(root.current!.textContent ?? '')) draw();
  }, [active]);
  const emit = () => {
    const value = read(root.current!);
    const next = JSON.stringify(value);
    if (next === seen.current) return;
    const before = emitted.current;
    seen.current = next;
    emitted.current = next;
    const accepted = props.rich
      ? props.onChange(value as RichNode[])
      : props.onChange(value as string);
    if (!accepted) {
      emitted.current = before;
      draw();
      restore();
    }
    mark(!root.current!.textContent!.replace(/\u200B/g, ''));
  };
  useEffect(() => {
    const element = root.current!;
    const guard = (event: InputEvent) => {
      if (!event.cancelable || !/^insert(Text|LineBreak|ReplacementText)$/.test(event.inputType))
        return;
      const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? '\n';
      if (text.length <= room()) return;
      event.preventDefault();
      onLimit(reason);
    };
    element.addEventListener('beforeinput', guard);
    return () => element.removeEventListener('beforeinput', guard);
  });

  useEffect(() => {
    const remember = () => {
      const selection = document.getSelection();
      if (!selection?.rangeCount || !root.current) return;
      const next = selection.getRangeAt(0);
      if (root.current.contains(next.commonAncestorContainer)) range.current = next.cloneRange();
    };
    document.addEventListener('selectionchange', remember);
    return () => document.removeEventListener('selectionchange', remember);
  }, []);
  const restore = () => {
    const element = root.current!;
    const saved = range.current?.cloneRange();
    element.focus();
    const next = saved ?? document.createRange();
    if (!saved) {
      const last = props.rich ? (element.lastElementChild ?? element) : element;
      next.selectNodeContents(last);
      next.collapse(false);
    }
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(next);
    return next;
  };
  const linkAt = () => {
    const node = range.current?.commonAncestorContainer;
    const element = node instanceof Element ? node : node?.parentElement;
    const link = element?.closest('a');
    return link && root.current?.contains(link) ? link : null;
  };

  useImperativeHandle(tools, () => ({
    focus: (all) => {
      restore();
      if (all) document.getSelection()?.selectAllChildren(root.current!);
    },
    format: (command) => {
      restore();
      document.execCommand('styleWithCSS', false, 'false');
      document.execCommand(command);
      emit();
    },
    insertField: (name) => {
      const at = restore();
      if (`{{${name}}} `.length > room()) return onLimit(reason);
      at.deleteContents();
      const before = document.createRange();
      before.selectNodeContents(root.current!);
      before.setEnd(at.startContainer, at.startOffset);
      const glued = /[\p{L}\d,.;:!?]$/u.test(before.toString().replace(/\u200B/g, ''));
      const chip = document.createElement('span');
      chip.contentEditable = 'false';
      chip.dataset.field = name;
      chip.textContent = fieldLabel(name);
      const gap = document.createTextNode('\u200B');
      at.insertNode(gap);
      at.insertNode(chip);
      if (glued) at.insertNode(document.createTextNode(' '));
      at.setStart(gap, 1);
      at.collapse(true);
      const selection = document.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(at);
      emit();
    },
    currentLink: () => ({
      address: linkAt()?.dataset.link ?? linkAt()?.getAttribute('href') ?? '',
      hasText: Boolean(linkAt()) || Boolean(range.current && !range.current.collapsed),
    }),
    setLink: (address) => {
      const link = linkAt();
      const at = restore();
      if (link) {
        if (address) {
          link.dataset.link = address;
          link.setAttribute('href', safeLink(address) || '#');
        } else link.replaceWith(...link.childNodes);
      } else if (address) {
        if (at.collapsed) {
          const created = document.createElement('a');
          created.textContent = address;
          at.insertNode(created);
        } else document.execCommand('createLink', false, '#');
        let last: HTMLElement | undefined;
        for (const created of root.current!.querySelectorAll<HTMLElement>('a:not([data-link])')) {
          created.dataset.link = address;
          created.setAttribute('href', safeLink(address) || '#');
          last = created;
        }
        if (last) {
          const gap = document.createTextNode('\u200B');
          last.after(gap);
          document.getSelection()!.collapse(gap, 1);
        }
      }
      emit();
    },
  }));

  return (
    <div
      ref={root}
      role="textbox"
      aria-label={label}
      aria-multiline={props.rich}
      aria-disabled={disabled || undefined}
      contentEditable={!disabled}
      suppressContentEditableWarning
      spellCheck
      data-placeholder={placeholder}
      className={className}
      style={style}
      onFocus={() => document.execCommand('defaultParagraphSeparator', false, 'p')}
      onInput={emit}
      onBlur={emit}
      onClick={(event) => {
        if ((event.target as Element).closest('a')) event.preventDefault();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !props.rich) event.preventDefault();
      }}
      onDrop={(event) => event.preventDefault()}
      onPaste={(event) => {
        event.preventDefault();
        const html = event.clipboardData.getData('text/html');
        const text = event.clipboardData.getData('text/plain');
        const space = room();
        if (!props.rich || !html) {
          const whole = props.rich ? text : text.replace(/\s+/g, ' ');
          const fits = cut(whole, space);
          if (fits) document.execCommand('insertText', false, fits);
          if (fits !== whole) onLimit(reason);
          return;
        }
        const parsed = domToRich(new DOMParser().parseFromString(html, 'text/html').body);
        const fits = cutRich(parsed, space);
        const clean =
          fits.length === 1 && fits[0]!.type === 'p'
            ? richToHtml(fits).replace(/^<p>|<\/p>$/g, '')
            : richToHtml(fits);
        if (fits.length) document.execCommand('insertHTML', false, clean);
        if (richLength(parsed) > space) onLimit(reason);
        else if (hasLongLink(parsed)) onLimit(linkLimit);
      }}
    />
  );
}
