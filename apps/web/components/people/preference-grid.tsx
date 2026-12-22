'use client';

import type { ReactNode } from 'react';
import { Switch } from '../ds/switch';
import { TextLink } from '../ds/text-link';
import { kindName } from '../workflows/steps';
import styles from './preference-grid.module.css';

export type PreferenceRow = {
  id: string;
  name: string;
  href?: string;
  detail?: ReactNode;
  channels: Record<string, boolean>;
};
export const allChannels = ['in_app', 'email', 'sms', 'push', 'chat'];

export function PreferenceGrid({
  label,
  rows,
  channels,
  writable,
  busy,
  onChange,
}: {
  label: string;
  rows: PreferenceRow[];
  channels: string[];
  writable: boolean;
  busy: boolean;
  onChange: (row: PreferenceRow, channel: string, enabled: boolean) => void;
}) {
  return (
    <div className={styles.scroll} tabIndex={0} role="region" aria-label={label}>
      <table className={styles.grid}>
        <thead>
          <tr>
            <th scope="col">Workflow</th>
            {channels.map((channel) => (
              <th key={channel} scope="col">
                {kindName(channel)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                {row.href ? (
                  <TextLink variant="quiet" href={row.href}>
                    {row.name}
                  </TextLink>
                ) : (
                  <span>{row.name}</span>
                )}
                {row.detail && <small>{row.detail}</small>}
              </th>
              {channels.map((channel) => {
                const enabled = row.channels[channel];
                return (
                  <td key={channel}>
                    {enabled === undefined ? (
                      <span className={styles.none}>
                        <span aria-hidden="true">–</span>
                        <span className="visually-hidden">Not used</span>
                      </span>
                    ) : writable ? (
                      <Switch
                        aria-label={`${row.name}, ${kindName(channel)}`}
                        checked={enabled}
                        aria-busy={busy || undefined}
                        onCheckedChange={(next) => !busy && onChange(row, channel, next)}
                      />
                    ) : (
                      <span className={enabled ? undefined : styles.none}>
                        {enabled ? 'On' : 'Off'}
                      </span>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
