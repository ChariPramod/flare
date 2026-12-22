'use client';

import { Moon, Sun } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  IconSwap,
  SlidingHighlight,
  setSlowMotion,
  useSlowMotion,
} from '../../components/ds/motion';
import { useTheme } from '../../components/theme-provider';
import styles from './gallery.module.css';
import { sections } from './sections';
import { specimenId } from './specimen';

function useSpecimens() {
  const content = useRef<HTMLDivElement>(null);
  const [titles, setTitles] = useState('');
  useEffect(() => {
    const element = content.current!;
    const read = () =>
      setTitles(
        Array.from(
          element.querySelectorAll<HTMLElement>('[data-specimen]'),
          (specimen) => specimen.dataset.specimen,
        ).join('\n'),
      );
    read();
    const observer = new MutationObserver(read);
    observer.observe(element, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);
  return { content, titles: titles ? titles.split('\n') : [] };
}

export function Gallery({ children }: { children: ReactNode }) {
  const params = useParams<{ section?: string[] }>();
  const active = params.section?.join('/') ?? 'foundations';
  const current = sections.find((section) => section.id === active);
  const slow = useSlowMotion();
  const { theme, toggleTheme } = useTheme();
  const { content, titles } = useSpecimens();
  const index = useRef<HTMLElement>(null);

  useEffect(() => () => setSlowMotion(false), []);
  useEffect(() => {
    content.current?.scrollTo(0, 0);
    const strip = index.current;
    const row = strip?.querySelector<HTMLElement>('[aria-current]');
    if (strip && row && strip.scrollWidth > strip.clientWidth) {
      strip.scrollLeft = row.offsetLeft - (strip.clientWidth - row.offsetWidth) / 2;
    }
  }, [active, content]);

  return (
    <div className={styles.shell}>
      <aside className={styles.index}>
        <div className={styles.brand}>
          <span className={styles.mark}>
            <svg viewBox="0 0 32 32" width="16" height="16" fill="currentColor" aria-hidden="true">
              <path d="M16 3C17 11.5 20.5 15 29 16C20.5 17 17 20.5 16 29C15 20.5 11.5 17 3 16C11.5 15 15 11.5 16 3Z" />
            </svg>
          </span>
          <strong>Flare</strong>
          <span>Design system</span>
        </div>
        <nav ref={index} className={styles.sections} aria-label="Sections">
          {sections.map(({ id, title, Icon }) => (
            <div key={id} className={styles.group}>
              <Link
                href={`/design-system/${id}`}
                className={styles.row}
                aria-current={id === active ? 'page' : undefined}
              >
                {id === active && (
                  <SlidingHighlight
                    group="design-system-index"
                    spring="snap"
                    className={styles.selected}
                  />
                )}
                <Icon size={16} aria-hidden="true" />
                {title}
              </Link>
              {id === active && titles.length > 0 && (
                <div className={styles.children}>
                  {titles.map((specimen) => (
                    <a key={specimen} href={`#${specimenId(specimen)}`}>
                      {specimen}
                    </a>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
      </aside>
      <div className={styles.main}>
        <div className={styles.topbar}>
          <p className={styles.breadcrumb}>
            <span>Design system</span>
            <span aria-hidden="true">/</span>
            <strong>{current?.title ?? 'Not found'}</strong>
          </p>
          <label className={styles.slow}>
            Slow motion
            <input
              type="checkbox"
              role="switch"
              className="switch"
              checked={slow}
              onChange={(event) => setSlowMotion(event.target.checked)}
            />
          </label>
          <button
            type="button"
            className={`icon-button pressable ${styles.theme}`}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            onClick={toggleTheme}
          >
            <IconSwap
              active={theme === 'dark'}
              icon={<Sun size={18} />}
              activeIcon={<Moon size={18} />}
            />
          </button>
        </div>
        <div ref={content} className={styles.content}>
          {children}
        </div>
      </div>
    </div>
  );
}
