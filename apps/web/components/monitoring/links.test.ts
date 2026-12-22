import { describe, expect, it } from 'vitest';
import { alertMetricOf, dayHref, periodRange } from './links';

const now = new Date('2026-12-22T10:00:00');

describe('links from a chart', () => {
  it('opens the emails of one day', () => {
    expect(dayHref('2026-12-20', 'delivered', { domain_id: 'd1' })).toBe(
      '/emails?domain_id=d1&reached=delivered&from=2026-12-20&to=2026-12-20',
    );
  });
  it('opens what bounced or failed for the errors of a bar', () => {
    expect(dayHref('2026-12-20', 'errors')).toBe(
      '/emails?status=bounced%2Cfailed&from=2026-12-20&to=2026-12-20',
    );
  });
  it('opens the day an hour belongs to', () => {
    expect(dayHref(new Date('2026-12-21T23:00:00').toISOString(), null)).toContain(
      'from=2026-12-21&to=2026-12-21',
    );
  });
  it('covers every day of a period', () => {
    expect(periodRange('1', now)).toEqual({ start: '2026-12-21', end: '2026-12-22' });
    expect(periodRange('7', now)).toEqual({ start: '2026-12-16', end: '2026-12-22' });
  });
  it('knows which rule watches a number', () => {
    expect(alertMetricOf('bounced')).toBe('bounce_rate');
    expect(alertMetricOf('delivered')).toBeUndefined();
  });
});
