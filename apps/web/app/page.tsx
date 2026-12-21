import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { Dashboard } from '../components/dashboard';
export default async function Page() {
  if (!(await cookies()).get('flare_session')) redirect('/login');
  return <Dashboard />;
}
