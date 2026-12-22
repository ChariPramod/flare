'use client';

import * as Radix from '@radix-ui/react-dialog';
import { ArrowLeft, ArrowRight, Check, ListTree, ScanSearch, X } from 'lucide-react';
import { useRef, type KeyboardEvent } from 'react';
import { Button, IconButton } from '../ds/button';
import { CodeBlock } from '../ds/code-block';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../ds/menu';
import { useReturnFocus } from '../ds/overlay-focus';
import { veilPath, type Box } from './geometry';
import { progressOf, type Chapter } from './plan';
import styles from './tour.module.css';
import type { TourStop } from './types';
import { useSpotlight } from './use-spotlight';

function Opening({ slot, box, open }: { slot: string; box: Box | null; open: boolean }) {
  if (!box) return null;
  return (
    <div
      aria-hidden="true"
      data-slot={slot}
      data-open={open || undefined}
      className={styles.opening}
      style={{ width: box.width, height: box.height, translate: `${box.x}px ${box.y}px` }}
    />
  );
}

const stateOf = (step: number, at: number) => (step < at ? 'done' : step === at ? 'now' : 'rest');

export function Tour({
  stops,
  chapters,
  index,
  ready,
  whole,
  state,
  onMove,
  onLookCloser,
  onOpen,
  onLeave,
}: {
  stops: TourStop[];
  chapters: Chapter[];
  index: number;
  ready: boolean;
  whole: boolean;
  state: 'open' | 'leaving' | 'gone';
  onMove: (index: number) => void;
  onLookCloser: () => void;
  onOpen: (href: string) => void;
  onLeave: (finished: boolean) => void;
}) {
  const stop = stops[index]!;
  const card = useRef<HTMLDivElement>(null);
  const forward = useRef<HTMLButtonElement>(null);
  const spot = useSpotlight(state === 'open' ? stop : undefined, ready, card);
  const focus = useReturnFocus({
    onOpenAutoFocus: (event) => {
      event.preventDefault();
      forward.current?.focus({ preventScroll: true });
    },
  });
  const last = index === stops.length - 1;
  const progress = progressOf(stops, index);
  const chapter = chapters.find(({ name }) => name === stop.chapter);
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
          data-whole={whole || undefined}
          data-gone={state === 'gone' || undefined}
          className={styles.veil}
          style={
            spot.main || spot.row
              ? { clipPath: `path(evenodd, "${veilPath(spot.view, [spot.main, spot.row])}")` }
              : undefined
          }
        />
        <Opening slot="tour-row" box={spot.row} open={spot.rowOpen} />
        <Opening slot="tour-ring" box={spot.main} open={spot.open} />
        {state === 'open' && (
          <Radix.Content
            {...focus}
            ref={card}
            data-slot="tour-card"
            data-corner={spot.corner}
            data-reduced="fade"
            className={styles.card}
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
                  {whole ? (
                    <Button size="sm" variant="ghost">
                      Exit
                    </Button>
                  ) : (
                    <IconButton size="sm" label="Close">
                      <X aria-hidden="true" />
                    </IconButton>
                  )}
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
        )}
      </Radix.Portal>
    </Radix.Root>
  );
}
