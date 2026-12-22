'use client';

import { useLayoutEffect, useRef, type ComponentProps } from 'react';
import styles from './scroll-body.module.css';

export function ScrollBody({
  frameClassName = '',
  className = '',
  children,
  ...rest
}: ComponentProps<'div'> & { frameClassName?: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroll = content.current!.parentElement!;
    const read = () => {
      const room = scroll.scrollHeight - scroll.clientHeight;
      frame.current?.toggleAttribute('data-above', scroll.scrollTop > 0);
      frame.current?.toggleAttribute('data-below', room - scroll.scrollTop > 1);
      scroll.toggleAttribute('data-scrollable', room > 1);
    };
    const sizes = new ResizeObserver(read);
    sizes.observe(scroll);
    sizes.observe(content.current!);
    scroll.addEventListener('scroll', read, { passive: true });
    read();
    return () => {
      sizes.disconnect();
      scroll.removeEventListener('scroll', read);
    };
  }, []);
  return (
    <div ref={frame} className={`${styles.body} ${frameClassName}`}>
      <div {...rest} className={`${styles.scroll} ${className}`}>
        <div ref={content}>{children}</div>
      </div>
    </div>
  );
}
