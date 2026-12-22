import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { requestCode } from '../../lib/request-code';
import { bulkCall, triggerCall } from './trigger-code';

const trigger = { name: 'order-shipped', to: 'ada', payload: { note: "It's here", lines: [1, 2] } };

describe('the code that triggers a workflow', () => {
  const curl = requestCode(triggerCall(trigger), 'https://api.test')[1]!.code;

  it('writes a cURL command the shell reads as the same JSON', () => {
    const body = curl.slice(curl.indexOf("-d '") + 3);
    const read = execFileSync('sh', ['-c', `printf %s ${body}`]).toString();
    expect(JSON.parse(read)).toEqual(trigger);
    expect(curl).toContain('curl "https://api.test/v1/events/trigger"');
    expect(curl).toContain('Idempotency-Key');
  });

  it('sends several triggers as one list', () => {
    expect(bulkCall([trigger, trigger])).toMatchObject({
      path: '/v1/events/trigger/bulk',
      body: [trigger, trigger],
    });
  });
});
