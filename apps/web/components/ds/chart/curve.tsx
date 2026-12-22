'use client';

import { useRef } from 'react';
import { useMorph } from './motion';
import { closePath, curvePath, spread } from './scale';
import styles from './chart.module.css';

export function Curve({
  id,
  heights,
  base,
  fill,
}: {
  id: string;
  heights: number[];
  base: number;
  fill?: string;
}) {
  const line = useRef<SVGPathElement>(null);
  const area = useRef<SVGPathElement>(null);
  const draw = (values: number[]) => {
    const xs = spread(values.length, 100);
    const dots = values.map((y, index) => ({ x: xs[index]!, y }));
    const path = curvePath(dots);
    line.current!.setAttribute('d', path);
    area.current?.setAttribute('d', closePath(path, dots, base));
  };
  useMorph(heights, draw, { resized: base });
  return (
    <g id={id}>
      {fill && <path ref={area} className={styles.area} fill={fill} />}
      <path ref={line} className={styles.line} />
    </g>
  );
}

export function Fade({ id }: { id: string }) {
  return (
    <linearGradient id={id} x2="0" y2="1">
      <stop offset="0" className={styles.areaTop} />
      <stop offset="1" className={styles.areaFoot} />
    </linearGradient>
  );
}
