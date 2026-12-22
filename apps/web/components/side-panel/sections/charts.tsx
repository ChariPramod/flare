import styles from './charts.module.css';

const unit = 11;
export function BarHistogram({
  values,
  titles,
  highlight,
  summary,
}: {
  values: number[];
  titles: string[];
  highlight: number;
  summary: string;
}) {
  const height = 48;
  const top = Math.max(1, ...values);
  return (
    <svg
      className={styles.bars}
      viewBox={`0 0 ${values.length * unit - 3} ${height}`}
      role="img"
      aria-label={summary}
    >
      {values.map((value, index) => {
        const tall = value ? Math.max(4, (value / top) * height) : 2;
        return (
          <g key={titles[index]}>
            <title>{titles[index]}</title>
            <rect className={styles.hit} x={index * unit} width={unit} height={height} />
            <rect
              className={!value ? styles.none : index === highlight ? styles.top : styles.bar}
              x={index * unit}
              y={height - tall}
              width={8}
              height={tall}
              rx={value ? 2 : 1}
            />
          </g>
        );
      })}
    </svg>
  );
}

export function Axis({ labels }: { labels: string[] }) {
  return (
    <div className={styles.axis} aria-hidden="true">
      {labels.map((label, index) => (
        <span key={index}>{label}</span>
      ))}
    </div>
  );
}

export function Sparkline({
  values,
  bad,
  summary,
}: {
  values: number[];
  bad?: boolean;
  summary: string;
}) {
  const [width, height, edge] = [64, 20, 3];
  const low = Math.min(...values);
  const range = Math.max(...values) - low;
  const points = values.map((value, index) => [
    edge + (index * (width - 2 * edge)) / Math.max(1, values.length - 1),
    range ? height - edge - ((value - low) / range) * (height - 2 * edge) : height / 2,
  ]);
  return (
    <svg className={styles.spark} data-bad={bad} viewBox={`0 0 ${width} ${height}`} role="img">
      <title>{summary}</title>
      {points.length > 1 ? (
        <polyline points={points.map((point) => point.join(',')).join(' ')} />
      ) : (
        <>
          <line x1={edge} x2={width - edge} y1={height / 2} y2={height / 2} />
          {points.length === 1 && <circle cx={width - edge} cy={height / 2} r={2} />}
        </>
      )}
    </svg>
  );
}

export function HeatGrid({
  rows,
  summary,
}: {
  rows: { level: number; title: string }[][];
  summary: string;
}) {
  const step = 15;
  return (
    <svg
      className={styles.heat}
      viewBox={`0 0 ${(rows[0]?.length ?? 0) * step - 3} ${rows.length * step - 3}`}
      role="img"
      aria-label={summary}
    >
      {rows.flatMap((row, y) =>
        row.map((cell, x) => (
          <rect
            key={`${y}/${x}`}
            data-level={cell.level}
            x={x * step}
            y={y * step}
            width={12}
            height={12}
            rx={3}
          >
            <title>{cell.title}</title>
          </rect>
        )),
      )}
    </svg>
  );
}

export function HeatLegend() {
  return (
    <span className={styles.legend} aria-hidden="true">
      Low
      <svg className={styles.heat} viewBox="0 0 72 12" width="60" height="10">
        {[0, 1, 2, 3, 4].map((step) => (
          <rect key={step} data-level={step} x={step * 15} width={12} height={12} rx={3} />
        ))}
      </svg>
      High
    </span>
  );
}

export function ProgressBar({
  value,
  tone,
  label,
}: {
  value: number;
  tone?: 'amber';
  label: string;
}) {
  const filled = Math.min(100, Math.max(0, value * 100));
  return (
    <svg className={styles.progress} role="img" aria-label={label}>
      <rect className={styles.track} width="100%" height="6" rx="3" />
      {filled > 0 && (
        <rect data-tone={tone} width={`${Math.max(2.5, filled)}%`} height="6" rx="3" />
      )}
    </svg>
  );
}

export type Tone = 'ink' | 'soft' | 'faint' | 'sage' | 'amber' | 'red';
export function SegmentedBar({
  parts,
  label,
}: {
  parts: { value: number; tone: Tone }[];
  label: string;
}) {
  const shown = parts.filter((part) => part.value > 0);
  return (
    <div className={styles.segments} role="img" aria-label={label}>
      {shown.map((part) => (
        <span key={part.tone} data-tone={part.tone} style={{ flexGrow: part.value }} />
      ))}
    </div>
  );
}

export function ProgressRing({
  value,
  tone,
  label,
}: {
  value: number;
  tone: 'sage' | 'amber' | 'red';
  label: string;
}) {
  const length = 2 * Math.PI * 8;
  return (
    <svg className={styles.ring} viewBox="0 0 18 18" role="img" aria-label={label}>
      <circle className={styles.track} cx="9" cy="9" r="8" />
      {value > 0 && (
        <circle
          data-tone={tone}
          cx="9"
          cy="9"
          r="8"
          strokeDasharray={`${Math.min(1, value) * length} ${length}`}
          transform="rotate(-90 9 9)"
        />
      )}
    </svg>
  );
}
