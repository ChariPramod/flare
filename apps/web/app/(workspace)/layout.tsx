import type { ReactNode } from 'react';
import { Dashboard } from '../../components/dashboard';

export const dynamic = 'force-dynamic';

export default function WorkspaceLayout({ children }: { children: ReactNode }) {
  return <Dashboard>{children}</Dashboard>;
}
