import { expect, it, vi } from 'vitest';
import {
  addSuppressions,
  removeSuppressions,
  suppressionHref,
  suppressionOrigin,
  suppressionReason,
  suppressionStory,
} from './suppressions';

it('names the reasons and groups them the way the list filters', () => {
  expect(suppressionReason('hard_bounce').name).toBe('Hard bounce');
  expect(suppressionReason('new_reason').name).toBe('New reason');
  expect(['hard_bounce', 'bounced', 'complained', 'manual', 'x'].map(suppressionOrigin)).toEqual([
    'bounce',
    'bounce',
    'complaint',
    'manual',
    '',
  ]);
});

it('explains every reason, also one it has never seen', () => {
  expect(suppressionStory('hard_bounce').why).toContain('does not exist');
  expect(suppressionStory('complaint').removing).toContain('Do it only if they asked');
  expect(suppressionStory('complained')).toBe(suppressionStory('complaint'));
  expect(suppressionStory('odd_bounce')).toBe(suppressionStory('unknown_bounce'));
  expect(suppressionStory('new_reason')).toBe(suppressionStory('manual'));
});

it('links to one address, whatever is in it', () => {
  expect(suppressionHref('ama+news@example.com')).toBe(
    '/suppressions?address=ama%2Bnews%40example.com',
  );
});

it('sends at most 100 addresses in a request and gathers the refusals', async () => {
  const call = vi.fn().mockResolvedValue({ errors: [{ index: 0, message: 'It is protected.' }] });
  const ids = Array.from({ length: 150 }, (_, index) => `id-${index}`);
  expect(await removeSuppressions(ids, call)).toEqual({
    removed: 148,
    refused: ['It is protected.'],
  });
  expect(call.mock.calls.map(([, , body]) => body.ids.length)).toEqual([100, 50]);
  call.mockClear();
  await addSuppressions(['a@example.org'], call);
  expect(call.mock.calls).toEqual([
    ['platform/suppressions/batch/add', 'POST', { emails: ['a@example.org'] }],
  ]);
});
