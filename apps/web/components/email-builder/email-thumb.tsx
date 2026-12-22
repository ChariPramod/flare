'use client';
import { useState } from 'react';
import { isDesigned, SafeEmailPreview } from './safe-email-preview';
import styles from './email-thumb.module.css';

export function EmailThumb({ title, html }: { title: string; html: string }) {
  const [ready, setReady] = useState(false);
  return (
    <span className={styles.page} data-ready={ready || undefined} aria-hidden="true" inert>
      <SafeEmailPreview
        title={title}
        html={html}
        images={isDesigned(html)}
        scheme="light"
        onLoad={() => setReady(true)}
      />
    </span>
  );
}
