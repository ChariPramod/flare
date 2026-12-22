import { useLayoutEffect, useState, type RefObject } from 'react';
import { fitCount } from './tags';

export function useFit(
  line: RefObject<HTMLElement | null>,
  ruler: RefObject<HTMLElement | null>,
  {
    total,
    keep,
    more,
    active = true,
  }: { total: number; keep: number; more: number; active?: boolean },
) {
  const [fits, setFits] = useState(total);
  useLayoutEffect(() => {
    const box = line.current;
    const samples = ruler.current;
    if (!active || !box || !samples) return;
    const measure = () => {
      const widths = [...samples.children].map((item) => item.getBoundingClientRect().width);
      if (widths.length < total) widths.push(Infinity);
      const gap = parseFloat(getComputedStyle(box).columnGap) || 0;
      setFits(fitCount(widths, box.clientWidth - keep, gap, more));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    for (const item of samples.children) watch.observe(item);
    return () => watch.disconnect();
  }, [line, ruler, total, keep, more, active]);
  return active ? Math.min(fits, total) : total;
}
