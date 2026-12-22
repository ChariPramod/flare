import type { Session } from '../../lib/api';

export function environmentOf({ principal, organizations }: Session) {
  return organizations
    .find(({ id }) => id === principal.orgId)
    ?.environments.find(({ id }) => id === principal.environmentId);
}
export const environmentName = (session: Session) =>
  environmentOf(session)?.name ?? 'this environment';
