import type { ReactNode } from 'react';
import { KeyValue } from '../ds/key-value-list';
import styles from './settings-parts.module.css';

export const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <KeyValue label={label}>
    <span className={styles.fact}>{children}</span>
  </KeyValue>
);
