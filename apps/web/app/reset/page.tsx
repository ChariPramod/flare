import Link from 'next/link';
import styles from '../../components/public-entry.module.css';
import { NewPassword, RequestLink } from './reset-forms';

export default async function Reset({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="Flare home">
          Flare<span>BY PARETO LABS</span>
        </Link>
        <span className={styles.eyebrow}>WORKSPACE ACCESS</span>
      </header>
      <section className={styles.card}>
        <p className={styles.eyebrow}>PASSWORD RESET</p>
        {token ? <NewPassword token={String(token)} /> : <RequestLink />}
        <p className={`small muted ${styles.aside}`}>
          <Link className="strong" href="/login">
            Return to sign in
          </Link>
        </p>
      </section>
      <footer className={styles.footer}>Purposeful communication, powered by Flare.</footer>
    </main>
  );
}
