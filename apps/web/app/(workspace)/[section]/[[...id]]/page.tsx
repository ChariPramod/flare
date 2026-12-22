import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { WorkspacePage } from '../../../../components/workspace-page';
import { isPrivateDashboardPath } from '../../../../lib/private-paths';

const renamed: Record<string, string> = {
  contacts: 'audience',
  campaigns: 'broadcasts',
  bridge: 'environments',
};

export default async function Page({
  params,
}: {
  params: Promise<{ section: string; id?: string[] }>;
}) {
  const { section, id } = await params;
  if (Object.hasOwn(renamed, section)) redirect(`/${[renamed[section], ...(id ?? [])].join('/')}`);
  if (isPrivateDashboardPath([section, ...(id ?? [])])) notFound();
  if (!(await cookies()).get('flare_session')) redirect('/login');
  return <WorkspacePage section={section} id={id?.join('/')} />;
}
