import styles from './safe-email-preview.module.css';

const nightRule = '@media (prefers-color-scheme: dark)';

export const isDesigned = (html: string) => html.includes('class="fl-card"');

export function SafeEmailPreview({
  html,
  images = false,
  scheme,
  width,
  height,
  title = 'Email preview',
  onLoad,
}: {
  html: string;
  images?: boolean;
  scheme?: 'light' | 'dark';
  width?: number;
  height?: number;
  title?: string;
  onLoad?: () => void;
}) {
  const shown = scheme
    ? html.replaceAll(nightRule, scheme === 'dark' ? '@media all' : '@media not all')
    : html;
  return (
    <iframe
      title={title}
      className={styles.frame}
      style={{ maxWidth: width, height, colorScheme: 'light' }}
      sandbox=""
      referrerPolicy="no-referrer"
      onLoad={onLoad}
      srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:${images ? ' https: http:' : ''}">${shown}`}
    />
  );
}
