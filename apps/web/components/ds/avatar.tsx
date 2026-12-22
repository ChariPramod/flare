import type { ComponentProps } from 'react';
import type { Tone } from './badge';
import styles from './avatar.module.css';
import { StatusDot, type DotTone } from './status-dot';

export type AvatarSize = 'sm' | 'md' | 'lg';

const tones: Tone[] = ['sage', 'amber', 'blue', 'red', 'neutral'];

export function initialsOf(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const chosen = words.length > 1 ? [words[0]!, words.at(-1)!] : words;
  return chosen.map((word) => [...word][0]!.toUpperCase()).join('');
}

export function toneOf(name: string): Tone {
  let sum = 7;
  for (const letter of name.trim().toLowerCase()) sum = (sum * 13 + letter.codePointAt(0)!) >>> 0;
  return tones[sum % tones.length]!;
}

export type AvatarProps = Omit<ComponentProps<'span'>, 'children'> & {
  name: string;
  size?: AvatarSize;
  tone?: Tone;
  src?: string;
  status?: DotTone;
  statusLabel?: string;
  decorative?: boolean;
};

export function Avatar({
  name,
  size = 'md',
  tone = toneOf(name),
  src,
  status,
  statusLabel,
  decorative = false,
  className = '',
  ...rest
}: AvatarProps) {
  return (
    <span
      {...rest}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : [name, statusLabel].filter(Boolean).join(', ')}
      aria-hidden={decorative || undefined}
      data-slot="avatar"
      data-size={size}
      data-tone={tone}
      className={`${styles.avatar} ${className}`}
    >
      <span data-slot="avatar-face" className={styles.face}>
        {src ? <img src={src} alt="" /> : initialsOf(name)}
      </span>
      {status && <StatusDot tone={status} className={styles.status} />}
    </span>
  );
}

export type AvatarStackProps = Omit<ComponentProps<'span'>, 'children'> & {
  people: { name: string; src?: string; tone?: Tone }[];
  max?: number;
  size?: AvatarSize;
};

export function AvatarStack({
  people,
  max = 3,
  size = 'md',
  className = '',
  ...rest
}: AvatarStackProps) {
  const shown = people.slice(0, max);
  const more = people.length - shown.length;
  const names = shown.map((person) => person.name).join(', ');
  return (
    <span
      role="img"
      aria-label={more ? `${names} and ${more} more` : names}
      {...rest}
      data-slot="avatar-stack"
      data-size={size}
      className={`${styles.stack} ${className}`}
    >
      {shown.map((person) => (
        <Avatar key={person.name} {...person} size={size} decorative />
      ))}
      {more > 0 && (
        <span
          data-slot="avatar-more"
          data-size={size}
          className={`${styles.avatar} ${styles.more}`}
        >
          <span className={styles.face}>+{more}</span>
        </span>
      )}
    </span>
  );
}
