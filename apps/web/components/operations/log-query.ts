import { readPage } from '../sending-list';
import { rangeTimes, readRange } from './address';
import { readFilters } from './filters';

export const statusClasses = ['2', '3', '4', '5'];
export const methods = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
export const sources = [
  { value: 'key', label: 'Your code' },
  { value: 'dashboard', label: 'The dashboard' },
  { value: 'all', label: 'Everything' },
];
export const logFields = ['api_key_id', 'path', 'method', 'status'];
export const logPageSize = 25;

const accepts: Record<string, (value: string) => boolean> = {
  api_key_id: (value) => /^[0-9a-f-]{36}$/i.test(value),
  path: (value) => value.startsWith('/'),
  method: (value) => methods.includes(value),
  status: (value) => /^[1-5]\d\d$/.test(value),
};

export function readLogQuery(params: URLSearchParams) {
  const errors = params.get('view') === 'errors';
  const page = readPage(params.get('page') ?? '');
  const search = params.get('q') ?? '';
  const group = statusClasses.find((value) => value === params.get('status_class')) ?? '';
  const range = readRange(params);
  const chosen = readFilters(params, logFields).filter(({ field, values }) =>
    accepts[field]!(values[0]!),
  );
  const byKey = chosen.some(({ field }) => field === 'api_key_id');
  const source = byKey
    ? 'key'
    : (sources.find(({ value }) => value === params.get('source'))?.value ??
      (chosen.some(({ field }) => field === 'path') ? 'all' : 'key'));
  const shared = {
    ...(source !== 'all' && !byKey && { source }),
    ...Object.fromEntries(
      chosen
        .filter(({ field }) => !errors || field === 'api_key_id' || field === 'path')
        .map(({ field, values }) => [field, values[0]!]),
    ),
    ...(range && rangeTimes(range, new Date(`${range.end}T23:59:59.999`))),
  };
  const request = new URLSearchParams({
    ...(search && { q: search }),
    ...(group && { status_class: group }),
    ...shared,
    limit: String(logPageSize),
    page: String(page),
  });
  return {
    page,
    search,
    group,
    range,
    chosen,
    byKey,
    source,
    shared,
    request,
    live: params.get('live') === '1' && page === 1,
    filtered: Boolean(search || group || chosen.length || range),
  };
}
