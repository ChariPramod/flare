import type { ReactNode } from 'react';
import styles from './selection.module.css';

export function BothThemes({ children }: { children: ReactNode }) {
  return (
    <div className={styles.themes}>
      {(['dark', 'light'] as const).map((theme) => (
        <div key={theme} data-theme={theme} className={styles.theme}>
          {children}
        </div>
      ))}
    </div>
  );
}

export function States({ children }: { children: ReactNode }) {
  return <div className={styles.states}>{children}</div>;
}
