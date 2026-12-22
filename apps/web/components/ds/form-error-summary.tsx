'use client';

import { TriangleAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import styles from './form-error-summary.module.css';

export type FormError = { id: string; message: string };

export function FormErrorSummary({
  errors,
  attempt = 0,
  title,
  className = '',
}: {
  errors: FormError[];
  attempt?: number;
  title?: string;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [last, setLast] = useState(errors);
  const open = errors.length > 0;
  if (open && errors !== last) setLast(errors);
  const shown = open ? errors : last;

  useEffect(() => {
    if (attempt && box.current && !box.current.closest('[inert]')) box.current.focus();
  }, [attempt]);

  return (
    <div
      data-slot="form-error-summary"
      data-open={open || undefined}
      inert={!open}
      className={`${styles.root} ${className}`}
    >
      <div className={styles.clip}>
        <div
          ref={box}
          role="group"
          tabIndex={-1}
          aria-label={title ?? headline(shown.length)}
          className={styles.box}
        >
          <TriangleAlert size={18} aria-hidden="true" />
          <div>
            <p className={styles.title}>{title ?? headline(shown.length)}</p>
            <ul className={styles.list}>
              {shown.map(({ id, message }) => (
                <li key={id}>
                  <a
                    href={`#${id}`}
                    className={styles.link}
                    onClick={(event) => {
                      event.preventDefault();
                      const field = document.getElementById(id);
                      field?.focus({ preventScroll: true });
                      field?.scrollIntoView({ block: 'center' });
                    }}
                  >
                    {message}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

const words = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
const headline = (count: number) =>
  count === 1 ? 'One thing needs fixing' : `${words[count - 1] ?? count} things need fixing`;
