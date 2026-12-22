'use client';

import { ArrowDownUp, CornerDownLeft } from 'lucide-react';
import { useLayoutEffect, useState } from 'react';
import './input-modality';
import { Kbd } from './kbd';
import styles from './key-hints.module.css';

export function KeyHints({
  choose = 'choose',
  always = false,
}: {
  choose?: string;
  always?: boolean;
}) {
  const [typing, setTyping] = useState(false);
  useLayoutEffect(() => {
    if (document.documentElement.dataset.input === 'keyboard') setTyping(true);
    const show = () => setTyping(true);
    window.addEventListener('keydown', show, { capture: true, once: true });
    return () => window.removeEventListener('keydown', show, { capture: true });
  }, []);
  if (!always && !typing) return null;
  return (
    <div data-slot="key-hints" aria-hidden="true" className={styles.hints}>
      <span className={styles.hint}>
        <Kbd variant="boxed">
          <ArrowDownUp size={12} />
        </Kbd>
        move
      </span>
      <span className={styles.hint}>
        <Kbd variant="boxed">
          <CornerDownLeft size={12} />
        </Kbd>
        {choose}
      </span>
      <span className={styles.hint}>
        <Kbd variant="boxed">Esc</Kbd>
        close
      </span>
    </div>
  );
}
