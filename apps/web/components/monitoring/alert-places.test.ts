import { describe, expect, it } from 'vitest';
import { behindAlert } from './alert-places';
import type { Alert } from './alerts';

const now = new Date('2026-12-22T10:00:00');
const alert = (values: Partial<Alert>): Alert => ({
  id: 'a1',
  kind: 'bounce_rate',
  message: 'Bounce rate reached 6%.',
  rule_id: 'r1',
  created_at: new Date('2026-12-20T00:30:00').toISOString(),
  resolved_at: null,
  ...values,
});

describe('behindAlert', () => {
  it('opens the emails of the time the rule measured', () => {
    expect(behindAlert(alert({ details: { window_minutes: 60 } }), now)?.href).toBe(
      '/emails?reached=bounced&from=2026-12-19&to=2026-12-22',
    );
  });
  it('stops at the day the alert closed', () => {
    const resolved_at = new Date('2026-12-20T02:00:00').toISOString();
    expect(behindAlert(alert({ resolved_at }), now)?.href).toBe(
      '/emails?reached=bounced&from=2026-12-20&to=2026-12-20',
    );
  });
  it('opens the webhook that was switched off', () => {
    const off = alert({ kind: 'webhook.disabled', rule_id: null, resource_id: 'w1' });
    expect(behindAlert(off, now)?.href).toBe('/webhooks/w1');
  });
  it('opens the list that says which webhook fails, because the attempts are tried again', () => {
    expect(behindAlert(alert({ kind: 'webhook_failures' }), now)?.href).toBe('/webhooks');
  });
  it('has nothing to open for a kind it does not know', () => {
    expect(behindAlert(alert({ kind: 'new.kind' }), now)).toBeNull();
  });
});
