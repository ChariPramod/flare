import { NewPassword, RequestLink } from './reset-forms';

export default async function Reset({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  return token ? <NewPassword token={String(token)} /> : <RequestLink />;
}
