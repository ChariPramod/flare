import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import localFont from 'next/font/local';
import './globals.css';
import { MotionProvider } from '../components/ds/motion';
import { Providers } from '../components/providers';
const sans = localFont({
  src: './fonts/geist-variable.woff2',
  variable: '--font-sans',
  weight: '100 900',
  display: 'swap',
  fallback: ['Arial', 'sans-serif'],
});
const mono = localFont({
  src: './fonts/geist-mono-variable.woff2',
  variable: '--font-mono',
  weight: '100 900',
  display: 'swap',
  fallback: ['ui-monospace', 'Menlo', 'monospace'],
  adjustFontFallback: false,
});
export const metadata: Metadata = {
  title: 'Flare · Pareto Labs',
  description: 'Your notification control plane.',
};
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        {/* Intentionally parser-blocking: restore the theme before any body content paints.
            A same-origin asset works with script-src 'self' without allowing inline code. */}
        <script src="/theme.js" />
      </head>
      <body>
        <MotionProvider>
          <Providers>{children}</Providers>
        </MotionProvider>
      </body>
    </html>
  );
}
