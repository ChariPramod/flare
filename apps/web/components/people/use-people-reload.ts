import { useQueryClient } from '@tanstack/react-query';

const places = ['subscribers', 'topics', 'workflow-topics'];

export function usePeopleReload() {
  const client = useQueryClient();
  return (refetchType: 'active' | 'none' = 'active') =>
    client.invalidateQueries({
      refetchType,
      predicate: ({ queryKey: [kind, path] }) =>
        kind === 'api' &&
        typeof path === 'string' &&
        places.some((place) => path.replace(/^platform\//, '').startsWith(place)),
    });
}
