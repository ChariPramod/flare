import type { ReactNode } from 'react';
import styles from './display.module.css';

export function Themes({ children }: { children: ReactNode }) {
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
