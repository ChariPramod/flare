import type { ReactNode } from 'react';
import styles from './patterns.module.css';

export function Themes({
  stacked = false,
  children,
}: {
  stacked?: boolean;
  children: (theme: 'dark' | 'light') => ReactNode;
}) {
  return (
    <div className={styles.themes} data-stacked={stacked || undefined}>
      {(['dark', 'light'] as const).map((theme) => (
        <div key={theme} data-theme={theme} className={styles.theme}>
          {children(theme)}
        </div>
      ))}
    </div>
  );
}

export function Example({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.example}>
      <p className={styles.exampleLabel}>{label}</p>
      {children}
    </div>
  );
}

export function Phone({ children }: { children: ReactNode }) {
  return <div className={styles.phone}>{children}</div>;
}

export const pause = (length: number) => new Promise<void>((done) => setTimeout(done, length));
