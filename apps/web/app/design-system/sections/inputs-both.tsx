import type { ReactNode } from 'react';
import styles from './inputs.module.css';

export function Both({ children, stacked }: { children: ReactNode; stacked?: boolean }) {
  return (
    <div data-stacked={stacked || undefined} className={styles.both}>
      {(['dark', 'light'] as const).map((theme) => (
        <div key={theme} data-theme={theme} className={styles.theme}>
          {children}
        </div>
      ))}
    </div>
  );
}
