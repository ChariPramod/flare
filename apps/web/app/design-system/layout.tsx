import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Gallery } from './gallery';

export const metadata: Metadata = {
  title: 'Design system · Flare',
  description: 'The components, colours and motion of the Flare dashboard.',
  robots: { index: false, follow: false },
};

export default function DesignSystemLayout({ children }: { children: ReactNode }) {
  return <Gallery>{children}</Gallery>;
}
