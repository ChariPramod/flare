import { useApi, type Session } from '../lib/api';
import { firstRequest } from './settings-samples';

export function useApiPlace() {
  const identity = useApi<{ api_url: string }>('platform/me');
  const session = useApi<Session>('session');
  return {
    address: identity.data?.api_url,
    environment: session.data?.principal.environmentId ?? '$FLARE_ENVIRONMENT_ID',
    email: session.data?.user.email ?? 'reader@example.com',
  };
}

export function useSendSamples(domain = 'yourcompany.com') {
  const { email, ...place } = useApiPlace();
  return firstRequest({ ...place, from: `hello@${domain}`, to: email });
}
