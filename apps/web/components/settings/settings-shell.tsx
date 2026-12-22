'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { PageHeader } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Select, SelectGroup, SelectItem } from '../ds/select';
import { PageTrail } from '../page-trail';
import { oldAnchor, settingsGroups, settingsHref, type SettingsPart } from './parts';
import styles from './settings-shell.module.css';

export function SettingsShell({ part, children }: { part: SettingsPart; children: ReactNode }) {
  const router = useRouter();
  useEffect(() => {
    if (part.id !== 'account') return;
    const land = () => {
      const place = oldAnchor(location.hash);
      if (place) router.replace(place);
    };
    land();
    window.addEventListener('hashchange', land);
    return () => window.removeEventListener('hashchange', land);
  }, [part.id, router]);
  useEffect(() => {
    const anchor = location.hash && document.getElementById(location.hash.slice(1));
    if (anchor) anchor.scrollIntoView({ block: 'start' });
    else document.getElementById('main-content')?.parentElement?.scrollTo({ top: 0 });
  }, [part.id]);
  return (
    <PageBody>
      {part.id !== 'account' && <PageTrail items={[{ label: part.label }]} />}
      <PageHeader title="Settings" />
      <div className={styles.menu} data-tour="settings-parts">
        <Select
          aria-label="Part of the settings"
          value={part.id}
          onValueChange={(id) => router.push(settingsHref(id))}
        >
          {settingsGroups.map((group) => (
            <SelectGroup key={group.label} label={group.label}>
              {group.parts.map(({ id, label, icon: Icon }) => (
                <SelectItem key={id} value={id} icon={<Icon size={16} aria-hidden="true" />}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </Select>
      </div>
      <div className={styles.layout}>
        <nav aria-label="Settings" className={styles.nav} data-tour="settings-parts">
          {settingsGroups.map((group) => (
            <div key={group.label}>
              <p className={styles.groupLabel} id={`settings-${group.label}`}>
                {group.label}
              </p>
              <ul className={styles.group} aria-labelledby={`settings-${group.label}`}>
                {group.parts.map(({ id, label, icon: Icon }) => (
                  <li key={id}>
                    <Link
                      href={settingsHref(id)}
                      className={styles.link}
                      aria-current={id === part.id ? 'page' : undefined}
                    >
                      <Icon size={16} strokeWidth={1.6} aria-hidden="true" />
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <section
          key={part.id}
          aria-labelledby="settings-part"
          className={styles.part}
          data-wide={part.wide || undefined}
        >
          <header className={styles.head}>
            <h2 id="settings-part">{part.title}</h2>
            <p>{part.description}</p>
          </header>
          {children}
        </section>
      </div>
    </PageBody>
  );
}
