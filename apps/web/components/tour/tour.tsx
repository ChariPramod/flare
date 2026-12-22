'use client';

import * as Radix from '@radix-ui/react-dialog';
import { ArrowLeft, ArrowRight, Check, ListTree, ScanSearch, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button, IconButton } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ds/menu';
import { useReturnFocus } from '../ds/overlay-focus';
import { placeCard, veilPath } from './geometry';
import { progressOf, type Chapter } from './plan';
import styles from './tour.module.css';
import type { TourStop } from './types';
import { useSpotlight } from './use-spotlight';

const stateOf = (step: number, at: number) => (step < at ? 'done' : step === at ? 'now' : 'rest');

export function Tour({
  stops,
  chapters,
  index,
  ready,
  onMove,
  onLookCloser,
  onOpen,
  onLeave,
}: {
  stops: TourStop[];
  chapters: Chapter[];
  index: number;
  ready: boolean;
  onMove: (index: number) => void;
  onLookCloser: () => void;
  onOpen: (href: string) => void;
  onLeave: (finished: boolean) => void;
}) {
  const stop = stops[index]!;
  const card = useRef<HTMLDivElement>(null);
  const forward = useRef<HTMLButtonElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const spot = useSpotlight(stop, ready, size.height);
  const focus = useReturnFocus({
    onOpenAutoFocus: (event) => {
      event.preventDefault();
      forward.current?.focus({ preventScroll: true });
    },
  });
  useLayoutEffect(() => {
    const element = card.current!;
    const measure = () => setSize({ width: element.offsetWidth, height: element.offsetHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const last = index === stops.length - 1;
  const progress = progressOf(stops, index);
  const chapter = chapters.find(({ name }) => name === stop.chapter);
  const narrow = spot.view.width > 0 && spot.view.width < 720;
  const place = placeCard(spot.main, size, spot.view);
  const shown = spot.view.width > 0 && size.width > 0;
  const next = () => (last ? onLeave(true) : onMove(index + 1));
  const back = () => {
    if (index > 0) onMove(index - 1);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    if (event.target instanceof HTMLElement && event.target.closest('pre, [role="menu"]')) return;
    event.preventDefault();
    if (event.key === 'ArrowRight') next();
    else back();
  };
  return (
    <Radix.Root open onOpenChange={(open) => !open && onLeave(false)}>
      <Radix.Portal>
        <div
          aria-hidden="true"
          data-slot="tour-veil"
          className={styles.veil}
          style={{
            clipPath: shown
              ? `path(evenodd, "${veilPath(spot.view, [spot.main, spot.row])}")`
              : undefined,
          }}
        />
        {spot.main && (
          <div
            aria-hidden="true"
            data-slot="tour-ring"
            className={styles.ring}
            style={{
              width: spot.main.width,
              height: spot.main.height,
              translate: `${spot.main.x}px ${spot.main.y}px`,
            }}
          />
        )}
        <Radix.Content
          {...focus}
          ref={card}
          data-slot="tour-card"
          data-shown={shown || undefined}
          data-narrow={narrow || undefined}
          data-reduced="fade"
          className={styles.card}
          style={narrow ? undefined : { translate: `${place.x}px ${place.y}px` }}
          onKeyDown={onKeyDown}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <header className={styles.head}>
            <span className={styles.chapter}>{chapter?.label ?? stop.chapter}</span>
            <span className={styles.count}>{progress.text}</span>
            <span className={styles.tools}>
              {chapters.length > 1 && (
                <Menu>
                  <MenuTrigger asChild>
                    <IconButton size="sm" label="Jump to another part">
                      <ListTree aria-hidden="true" />
                    </IconButton>
                  </MenuTrigger>
                  <MenuContent
                    align="end"
                    className={styles.jump}
                    onCloseAutoFocus={(event) => {
                      event.preventDefault();
                      forward.current?.focus({ preventScroll: true });
                    }}
                  >
                    {chapters.map(({ name, label, pages }) => {
                      const first = stops.findIndex((other) => other.key === pages[0]);
                      return (
                        <MenuItem
                          key={name}
                          icon={name === stop.chapter ? <Check /> : <span />}
                          onSelect={() => onMove(first)}
                        >
                          {label}
                        </MenuItem>
                      );
                    })}
                  </MenuContent>
                </Menu>
              )}
              <Radix.Close asChild>
                <IconButton size="sm" label="Leave the tour">
                  <X aria-hidden="true" />
                </IconButton>
              </Radix.Close>
            </span>
          </header>
          <span className={styles.track} aria-hidden="true">
            {Array.from({ length: progress.of }, (_, step) => (
              <i key={step} data-state={stateOf(step + 1, progress.at)} />
            ))}
          </span>
          <div key={stop.key} className={styles.body} aria-live="polite" aria-atomic="true">
            <Radix.Title className={styles.title}>{stop.title}</Radix.Title>
            <Radix.Description className={styles.text}>{stop.text}</Radix.Description>
            {stop.how && stop.how.length > 0 && (
              <ol className={styles.how}>
                {stop.how.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ol>
            )}
            {stop.code && <CodeBlock {...stop.code} className={styles.code} />}
            {(stop.deeper || stop.action) && (
              <div className={styles.more}>
                {stop.deeper && (
                  <Button
                    size="sm"
                    variant="outline"
                    leading={<ScanSearch size={16} aria-hidden="true" />}
                    onClick={onLookCloser}
                  >
                    Look closer ({stop.deeper} {stop.deeper === 1 ? 'step' : 'steps'})
                  </Button>
                )}
                {stop.action && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => onOpen(stop.action!.href)}
                    trailing={<ArrowRight size={16} aria-hidden="true" />}
                  >
                    {stop.action.label}
                  </Button>
                )}
              </div>
            )}
          </div>
          <footer className={styles.foot}>
            <Button
              variant="ghost"
              disabled={index === 0}
              leading={<ArrowLeft size={16} aria-hidden="true" />}
              onClick={back}
            >
              Back
            </Button>
            <Button
              ref={forward}
              variant="primary"
              trailing={last ? undefined : <ArrowRight size={16} aria-hidden="true" />}
              onClick={next}
            >
              {last ? 'Finish' : stops[index + 1]!.page === stop.page ? 'Next' : 'Next page'}
            </Button>
          </footer>
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  );
}
