import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { curlCode } from './trigger-code';

const trigger = { name: 'order-shipped', to: 'ada', payload: { note: "It's here", lines: [1, 2] } };

describe('the code that triggers a workflow', () => {
  it('writes a cURL command the shell reads as the same JSON', () => {
    const code = curlCode(trigger, { address: 'https://api.test', environment: 'env-1' });
    const body = code.slice(code.indexOf("-d '") + 3);
    const read = execFileSync('sh', ['-c', `printf %s ${body}`]).toString();
    expect(JSON.parse(read)).toEqual(trigger);
    expect(code).toContain('X-Environment-Id: env-1');
    expect(code).toContain('curl "https://api.test/v1/events/trigger"');
  });
});
