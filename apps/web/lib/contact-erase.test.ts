import { expect, it } from 'vitest';
import { keptAfter, type Erasure } from './contact-erase';

const nothing: Erasure = {
  removed: { emails: 0 },
  kept: { suppression: null, audit_logs: 0, received_emails: 0, subscribers: 0, opt_out: false },
};

it('lists only what really stays after an erasure', () => {
  expect(keptAfter(nothing)).toEqual([]);
  const kept = keptAfter({
    ...nothing,
    kept: {
      suppression: 'complaint',
      audit_logs: 1,
      received_emails: 2,
      subscribers: 0,
      opt_out: true,
    },
  });
  expect(kept.map(({ href }) => href)).toEqual(['/suppressions', undefined, '/inbox', undefined]);
  expect(kept[0]!.text).toContain('spam');
  expect(kept[2]!.text).toContain('2 emails');
  expect(kept[3]!.text).toContain('1 entry');
});
