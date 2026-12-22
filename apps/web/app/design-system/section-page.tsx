'use client';

import { notFound } from 'next/navigation';
import styles from './gallery.module.css';
import { sections } from './sections';

export function SectionPage({ id }: { id: string }) {
  const section = sections.find((entry) => entry.id === id);
  if (!section) notFound();
  const { title, description, Component } = section;
  return (
    <main className={styles.page}>
      <header className={styles.pageHeading}>
        <h1>{title}</h1>
        <p>{description}</p>
      </header>
      <Component />
    </main>
  );
}
