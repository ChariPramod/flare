'use client';

import { Eye, EyeOff, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ComponentProps } from 'react';
import { IconButton } from './button';
import { CopyButton } from './copy-button';
import { IconSwap, slowFactor, useReducedMotion, useSlowMotion } from './motion';
import { maskOf, scrambleAt } from './scramble';
import styles from './secret-once.module.css';

const settle = 300;
export const secretStay = 30_000;

export function SecretOnce({
  value: secret,
  prefix = '',
  label,
  noun = 'key',
  defaultShown = false,
  className = '',
  ...rest
}: Omit<ComponentProps<'div'>, 'children'> & {
  value: string | string[];
  prefix?: string;
  label: string;
  noun?: string;
  defaultShown?: boolean;
}) {
  const id = useId();
  const lines = Array.isArray(secret) ? secret : undefined;
  const value = lines ? lines.join('\n') : String(secret);
  const text = useRef<HTMLElement>(null);
  const [shown, setShown] = useState(defaultShown);
  const [news, setNews] = useState('');
  const calm = useReducedMotion();
  const length = settle * (useSlowMotion() ? slowFactor : 1);
  const motion = useRef({ calm, length });
  useEffect(() => {
    motion.current = { calm, length };
  }, [calm, length]);

  const change = (next: boolean) => {
    setShown(next);
    setNews(next ? `The ${noun} is shown` : `The ${noun} is hidden`);
  };
  useEffect(() => {
    if (!shown) return;
    const hide = setTimeout(() => {
      setShown(false);
      setNews(`The ${noun} is hidden`);
    }, secretStay);
    return () => clearTimeout(hide);
  }, [shown, noun]);
  useEffect(() => {
    const node = text.current?.firstChild;
    if (!shown || !node || motion.current.calm) return;
    const start = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      const progress = (now - start) / motion.current.length;
      node.nodeValue = scrambleAt(value, prefix, progress);
      if (progress < 1) frame = requestAnimationFrame(draw);
    };
    draw(start);
    return () => {
      cancelAnimationFrame(frame);
      node.nodeValue = value;
    };
  }, [shown, value, prefix]);

  return (
    <div
      role="group"
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-note`}
      {...rest}
      data-slot="secret-once"
      data-state={shown ? 'shown' : 'hidden'}
      className={`${styles.root} ${className}`}
    >
      <span id={`${id}-label`} className={styles.label}>
        {label}
      </span>
      <div className={styles.field}>
        {lines ? (
          <ul aria-label={label} data-slot="secret-value" className={styles.lines}>
            {lines.map((line, index) => (
              <li key={index}>
                {shown ? (
                  line
                ) : (
                  <>
                    <span aria-hidden="true">{maskOf(line, prefix)}</span>
                    <span className="visually-hidden">Hidden</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : shown ? (
          <code key="shown" ref={text} data-slot="secret-value" className={styles.value}>
            {value}
          </code>
        ) : (
          <code key="hidden" data-slot="secret-value" className={styles.value}>
            <span aria-hidden="true">{maskOf(value, prefix)}</span>
            <span className="visually-hidden">Hidden</span>
          </code>
        )}
        <span className={styles.actions}>
          <IconButton
            label={shown ? `Hide the ${noun}` : `Show the ${noun}`}
            size="xs"
            onClick={() => change(!shown)}
          >
            <IconSwap active={shown} icon={<Eye size={16} />} activeIcon={<EyeOff size={16} />} />
          </IconButton>
          <CopyButton value={value} label={`Copy the ${noun}`} size="xs" />
        </span>
      </div>
      <p id={`${id}-note`} className={styles.note}>
        <TriangleAlert size={14} aria-hidden="true" />
        You will not see this {noun} again.
      </p>
      <span role="status" className="visually-hidden">
        {news}
      </span>
    </div>
  );
}
