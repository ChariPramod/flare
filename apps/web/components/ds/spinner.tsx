import type { CSSProperties, Ref } from 'react';
import styles from './spinner.module.css';

const spokes = Array.from({ length: 8 }, (_, index) => index);

export function Spinner({
  size = 16,
  label = 'Loading',
  className = '',
  ref,
}: {
  size?: number;
  label?: string | null;
  className?: string;
  ref?: Ref<HTMLSpanElement>;
}) {
  const named = label ? { role: 'status', 'aria-label': label } : { 'aria-hidden': true };
  return (
    <span
      {...named}
      ref={ref}
      data-slot="spinner"
      className={`${styles.spinner} ${className}`}
      style={{ width: size, height: size }}
    >
      <svg viewBox="0 0 16 16" fill="none" aria-hidden="true" data-reduced="fade">
        {spokes.map((index) => (
          <line
            key={index}
            x1="8"
            y1="1.4"
            x2="8"
            y2="4.4"
            transform={`rotate(${index * 45} 8 8)`}
            style={{ '--spoke': index } as CSSProperties}
          />
        ))}
      </svg>
    </span>
  );
}
