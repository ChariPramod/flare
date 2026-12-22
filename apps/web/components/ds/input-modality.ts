export type InputSource = 'keyboard' | 'pointer';

export function moved(event: Pick<PointerEvent, 'movementX' | 'movementY'>) {
  return event.movementX !== 0 || event.movementY !== 0;
}

function remember(source: InputSource) {
  const root = document.documentElement;
  if (root.dataset.input !== source) root.dataset.input = source;
}

export function watchInputSource(target: Window) {
  const stop = new AbortController();
  const options = { capture: true, passive: true, signal: stop.signal };
  target.addEventListener('keydown', () => remember('keyboard'), options);
  target.addEventListener('pointerdown', () => remember('pointer'), options);
  target.addEventListener(
    'pointermove',
    (event) => {
      if (moved(event)) remember('pointer');
    },
    options,
  );
  return () => stop.abort();
}

if (typeof window !== 'undefined') watchInputSource(window);
