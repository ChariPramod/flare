'use client';
import type { Monaco, OnMount } from '@monaco-editor/react';
import { CircleAlert } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useEffect, useId, useRef, useState } from 'react';
import styles from './json-editor.module.css';
import { jsonProblem } from './workflows/json-problem';

const Editor = dynamic(
  async () => {
    const module = await import('@monaco-editor/react');
    module.loader.config({ paths: { vs: '/monaco/vs' } });
    return module.default;
  },
  { ssr: false, loading: () => null },
);

type Theme = 'light' | 'dark';
const bases = { light: 'vs', dark: 'vs-dark' } as const;
const names = { light: 'flare-light', dark: 'flare-dark' };

function paint(monaco: Monaco, theme: Theme) {
  const css = getComputedStyle(document.documentElement);
  const read = (name: string) =>
    css
      .getPropertyValue(`--color-${name}`)
      .trim()
      .replace(/^#(.)(.)(.)$/, '#$1$1$2$2$3$3');
  const plain = (name: string) => read(name).replace('#', '');
  monaco.editor.defineTheme(names[theme], {
    base: bases[theme],
    inherit: true,
    rules: [
      { token: '', foreground: plain('ink') },
      { token: 'string.key.json', foreground: plain('ink') },
      { token: 'string.value.json', foreground: plain('sage-ink') },
      { token: 'string', foreground: plain('sage-ink') },
      { token: 'number', foreground: plain('blue-ink') },
      { token: 'keyword', foreground: plain('amber-ink') },
      { token: 'delimiter', foreground: plain('muted') },
      { token: 'tag', foreground: plain('blue-ink') },
      { token: 'attribute.name', foreground: plain('amber-ink') },
      { token: 'attribute.value', foreground: plain('sage-ink') },
      { token: 'comment', foreground: plain('muted') },
    ],
    colors: {
      'editor.background': read('well'),
      'editor.foreground': read('ink'),
      'editorGutter.background': read('well'),
      'editorLineNumber.foreground': read('faint'),
      'editorLineNumber.activeForeground': read('ink-soft'),
      'editor.lineHighlightBackground': read('subtle'),
      'editor.lineHighlightBorder': read('well'),
      'editor.selectionBackground': read('selected'),
      'editorCursor.foreground': read('ink'),
      'editorIndentGuide.background1': read('line'),
      'editorIndentGuide.activeBackground1': read('line-strong'),
      'editorWidget.background': read('panel'),
      'editorWidget.border': read('line'),
      'editorHoverWidget.background': read('panel'),
      'editorHoverWidget.border': read('line'),
      'editorSuggestWidget.background': read('panel'),
      'editorSuggestWidget.selectedBackground': read('selected'),
      'editorError.foreground': read('red'),
      'editorWarning.foreground': read('amber'),
      focusBorder: read('well'),
    },
  });
  monaco.editor.setTheme(names[theme]);
}

const currentTheme = (): Theme =>
  document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';

export function JsonEditor({
  value,
  onChange,
  language = 'json',
  height = 240,
  readOnly = false,
}: {
  value: string;
  onChange: (value: string) => void;
  language?: string;
  height?: number;
  readOnly?: boolean;
}) {
  const id = useId();
  const monaco = useRef<Monaco>(null);
  const editor = useRef<Parameters<OnMount>[0]>(null);
  const [theme, setTheme] = useState<Theme>();
  const [ready, setReady] = useState(false);
  const problem = language === 'json' ? jsonProblem(value) : undefined;

  useEffect(() => {
    const root = document.documentElement;
    const follow = () => {
      const next = currentTheme();
      setTheme(next);
      if (monaco.current) paint(monaco.current, next);
    };
    follow();
    const observer = new MutationObserver(follow);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  const show = () => {
    if (!problem?.line || !editor.current) return;
    const position = { lineNumber: problem.line, column: problem.column ?? 1 };
    editor.current.revealPositionInCenterIfOutsideViewport(position);
    editor.current.setPosition(position);
    editor.current.focus();
  };

  return (
    <div className={styles.root}>
      <div
        className={styles.frame}
        style={{ height }}
        data-invalid={Boolean(problem) || undefined}
        data-readonly={readOnly || undefined}
        data-ready={ready || undefined}
        aria-busy={!ready || undefined}
      >
        <pre aria-hidden="true" className={styles.still}>
          {value.split('\n').slice(0, 200).join('\n')}
        </pre>
        {theme && (
          <div className={styles.live}>
            <Editor
              height={height}
              language={language}
              theme={names[theme]}
              loading={null}
              value={value}
              onChange={(next) => onChange(next ?? '')}
              beforeMount={(loaded) => {
                monaco.current = loaded;
                paint(loaded, currentTheme());
              }}
              onMount={(mounted) => {
                editor.current = mounted;
                setReady(true);
              }}
              options={{
                editContext: false,
                minimap: { enabled: false },
                fontFamily:
                  getComputedStyle(document.body).getPropertyValue('--font-mono') || 'monospace',
                fontSize: 13,
                lineHeight: 20,
                lineNumbers: 'on',
                lineNumbersMinChars: 3,
                lineDecorationsWidth: 8,
                glyphMargin: false,
                folding: false,
                overviewRulerLanes: 0,
                hideCursorInOverviewRuler: true,
                fixedOverflowWidgets: true,
                scrollBeyondLastLine: false,
                scrollbar: { alwaysConsumeMouseWheel: false },
                automaticLayout: true,
                autoClosingOvertype: 'always',
                tabSize: 2,
                wordWrap: 'on',
                readOnly,
                domReadOnly: readOnly,
                padding: { top: 12, bottom: 12 },
              }}
            />
          </div>
        )}
      </div>
      <div
        id={id}
        role="status"
        className={styles.message}
        data-shown={Boolean(problem) || undefined}
      >
        {problem && (
          <button type="button" className={styles.problem} onClick={show}>
            <CircleAlert size={14} aria-hidden="true" />
            <span>
              {problem.line ? `Line ${problem.line}: ` : ''}
              {problem.message}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}
