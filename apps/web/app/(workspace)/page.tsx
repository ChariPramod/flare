import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';

export default async function Page() {
  if (!(await cookies()).get('flare_session')) redirect('/login');
  return null;
}
