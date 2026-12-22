import { Copy, Globe, KeyRound, Search } from 'lucide-react';
import type { CSSProperties, ReactNode } from 'react';
import styles from './empty-picture.module.css';

const spark =
  'M16 3C17 11.5 20.5 15 29 16C20.5 17 17 20.5 16 29C15 20.5 11.5 17 3 16C11.5 15 15 11.5 16 3Z';

function Bar({ width, strong = false }: { width: number; strong?: boolean }) {
  return (
    <i
      className={styles.bar}
      data-strong={strong || undefined}
      style={{ width } as CSSProperties}
    />
  );
}

function Email({ place }: { place: 'left' | 'front' | 'right' }) {
  return (
    <span className={styles.email} data-place={place}>
      <span className={styles.mark}>
        <svg viewBox="0 0 32 32" fill="currentColor">
          <path d={spark} />
        </svg>
      </span>
      <Bar width={56} strong />
      <Bar width={72} />
      <Bar width={64} />
      <i className={styles.button} />
    </span>
  );
}

function Campaigns() {
  return (
    <span className={styles.emails}>
      <Email place="left" />
      <Email place="right" />
      <Email place="front" />
    </span>
  );
}

function Contacts() {
  const people = [
    { tone: 'sage', name: 64, email: 92 },
    { tone: 'amber', name: 48, email: 80 },
    { tone: 'blue', name: 58, email: 70 },
  ];
  return (
    <span className={styles.list} data-fades="">
      {people.map(({ tone, name, email }) => (
        <span key={tone} className={styles.row}>
          <i className={styles.face} data-tone={tone} />
          <span className={styles.lines}>
            <Bar width={name} strong />
            <Bar width={email} />
          </span>
          <i className={styles.chip} />
        </span>
      ))}
    </span>
  );
}

function NoResults() {
  return (
    <span className={styles.stack}>
      <span className={styles.field}>
        <Search />
        <Bar width={52} strong />
        <i className={styles.caret} />
      </span>
      <span className={styles.gone} data-fades="">
        <i />
        <i />
      </span>
    </span>
  );
}

function Domains() {
  return (
    <span className={styles.stack}>
      <span className={styles.field}>
        <Globe />
        <Bar width={84} strong />
        <i className={styles.waiting} />
      </span>
      <span className={styles.records} data-fades="">
        {[
          ['TXT', 74],
          ['MX', 52],
        ].map(([kind, width]) => (
          <span key={kind} className={styles.record}>
            <b>{kind}</b>
            <Bar width={Number(width)} />
            <i className={styles.hollow} />
          </span>
        ))}
      </span>
    </span>
  );
}

function Keys() {
  return (
    <span className={styles.keys}>
      <i className={styles.under} />
      <span className={styles.key}>
        <span className={styles.tile}>
          <KeyRound />
        </span>
        <span className={styles.lines}>
          <Bar width={58} strong />
          <span className={styles.secret}>
            fl_
            {Array.from({ length: 9 }, (_, index) => (
              <i key={index} />
            ))}
          </span>
        </span>
        <Copy />
      </span>
    </span>
  );
}

function Events() {
  const events = [66, 48, 58];
  return (
    <span className={styles.events} data-fades="">
      {events.map((width, index) => (
        <span key={width} className={styles.event} data-first={index === 0 || undefined}>
          <i className={styles.point} />
          <Bar width={width} strong={index === 0} />
          <Bar width={26} />
        </span>
      ))}
    </span>
  );
}

const pictures = {
  campaigns: Campaigns,
  contacts: Contacts,
  search: NoResults,
  domains: Domains,
  keys: Keys,
  events: Events,
} satisfies Record<string, () => ReactNode>;

export type EmptyPictureName = keyof typeof pictures;

export function EmptyPicture({ name }: { name: EmptyPictureName }) {
  const Picture = pictures[name];
  return (
    <span aria-hidden="true" data-slot="empty-picture" className={styles.picture}>
      <Picture />
    </span>
  );
}
