import { useEffect, useState } from 'react';

export const loaderWait = 300;
export const loaderStay = 500;

export function createDelay(show: (visible: boolean) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shownAt: number | undefined;
  const hide = () => {
    shownAt = undefined;
    show(false);
  };
  return {
    set(loading: boolean) {
      clearTimeout(timer);
      if (loading) {
        if (shownAt !== undefined) return;
        timer = setTimeout(() => {
          shownAt = performance.now();
          show(true);
        }, loaderWait);
        return;
      }
      const left = shownAt === undefined ? 0 : shownAt + loaderStay - performance.now();
      if (left > 0) timer = setTimeout(hide, left);
      else hide();
    },
    stop() {
      clearTimeout(timer);
    },
  };
}

export function useDelayed(loading: boolean) {
  const [visible, setVisible] = useState(false);
  const [delay] = useState(() => createDelay(setVisible));
  useEffect(() => {
    delay.set(loading);
    return delay.stop;
  }, [delay, loading]);
  return visible;
}
