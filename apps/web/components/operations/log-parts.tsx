import { StatusPill } from '../ds/badge';

export function StatusCode({ status }: { status: number }) {
  const tone = status < 300 ? 'sage' : status < 400 ? 'neutral' : status < 500 ? 'amber' : 'red';
  return <StatusPill tone={tone}>{status}</StatusPill>;
}
