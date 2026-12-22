import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { OperatorPage } from '../../../components/operator-page';
import type { OperatorView } from '../../../components/operator-page';

export const metadata = { title: 'Hosting team · Flare' };

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function viewFor(path: string[]): OperatorView | null {
  const [section, id, ...rest] = path;
  if (rest.length) return null;
  if (!section) return { section: 'organizations' };
  if (section === 'organizations' && id && uuid.test(id)) return { section, id };
  if ((section === 'routes' || section === 'health') && !id) return { section };
  return null;
}

export default async function Page({ params }: { params: Promise<{ path?: string[] }> }) {
  if (!(await cookies()).get('flare_session')) redirect('/login');
  const view = viewFor((await params).path ?? []);
  if (!view) notFound();
  return <OperatorPage view={view} />;
}
