import { WithCode } from '../sending-parts';
import styles from './people.module.css';

export type Refused = { place?: string; id: string; message: string };
const most = 20;

export function RefusedRows({ rows }: { rows: Refused[] }) {
  if (!rows.length) return null;
  return (
    <ul aria-label="Rows that were refused" className={styles.refused}>
      {rows.slice(0, most).map(({ place, id, message }, index) => (
        <li key={index}>
          <strong>{[place, id].filter(Boolean).join(', ')}</strong>
          <span>
            <WithCode text={message} />
          </span>
        </li>
      ))}
      {rows.length > most && <li>And {(rows.length - most).toLocaleString('en')} more.</li>}
    </ul>
  );
}
