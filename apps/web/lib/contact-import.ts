import { ApiError, responseJson } from './browser-transfers';

export type ImportStatus = 'queued' | 'in_progress' | 'completed' | 'failed' | 'canceled';
export type ImportCounts = {
  total: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
};
export type ImportRun = {
  id: string;
  status: ImportStatus;
  created_at: string;
  completed_at: string | null;
  counts: ImportCounts;
  error?: string;
};

export const quickBytes = 2 * 1024 * 1024;
export const quickRows = 5000;
export const largeBytes = 40 * 1024 * 1024;
const headLength = 200_000;
const headLines = 200;

export const isRunning = ({ status }: Pick<ImportRun, 'status'>) =>
  status === 'queued' || status === 'in_progress';
export const reached = ({ created, updated, skipped, failed }: ImportCounts) =>
  created + updated + skipped + failed;

export const rowsOf = (text: string) => Math.max(0, text.trimEnd().split('\n').length - 1);

export function headOf(text: string) {
  const whole = text.length <= headLength;
  const lines = text.slice(0, headLength).split('\n');
  if (!whole) lines.pop();
  const head = lines.slice(0, headLines);
  while (head.length > 1 && (head.join('\n').split('"').length - 1) % 2) head.pop();
  return head.join('\n');
}

export function columnMap(
  mapping: Record<string, string>,
  properties: { name: string; type: string }[],
) {
  const chosen = Object.entries(mapping).filter(([, target]) => target);
  const own = chosen.filter(([, target]) => target.startsWith('properties.'));
  return {
    ...Object.fromEntries(
      chosen
        .filter(([, target]) => !target.startsWith('properties.'))
        .map(([column, target]) => [target, column]),
    ),
    ...(own.length > 0 && {
      properties: Object.fromEntries(
        own.map(([column, target]) => {
          const key = target.slice('properties.'.length);
          return [
            key,
            { column, type: properties.find(({ name }) => name === key)?.type ?? 'string' },
          ];
        }),
      ),
    }),
  };
}

export async function startImport(
  file: File,
  map: ReturnType<typeof columnMap>,
  listId: string,
): Promise<{ id: string }> {
  const form = new FormData();
  form.set('column_map', JSON.stringify(map));
  form.set('on_conflict', 'upsert');
  form.set('segments', JSON.stringify([{ id: listId }]));
  form.set('file', file);
  let response: Response;
  try {
    response = await fetch('/api/platform/contacts/imports', {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      body: form,
    });
  } catch {
    throw new ApiError('The file did not arrive. Check your connection and try again.', 503);
  }
  return responseJson(response);
}

const rows = (count: number) => `${count.toLocaleString('en')} ${count === 1 ? 'row' : 'rows'}`;

export function countText({ created, updated, skipped, failed }: ImportCounts) {
  const parts = [
    created && `${created.toLocaleString('en')} new`,
    updated && `${updated.toLocaleString('en')} updated`,
    skipped && `${rows(skipped)} skipped`,
    failed && `${rows(failed)} with a problem`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'No contact changed';
}

export function importText(run: ImportRun): { tone: 'sage' | 'amber' | 'red'; title: string } {
  const { status, counts } = run;
  if (status === 'failed') return { tone: 'red', title: 'The import did not finish' };
  if (status === 'canceled')
    return {
      tone: 'amber',
      title: `Import stopped after ${counts.total ? `${reached(counts).toLocaleString('en')} of ${rows(counts.total)}` : rows(reached(counts))}`,
    };
  if (counts.failed)
    return {
      tone: 'amber',
      title: `Import finished, ${rows(counts.failed)} had a problem`,
    };
  return { tone: 'sage', title: 'Import finished' };
}
