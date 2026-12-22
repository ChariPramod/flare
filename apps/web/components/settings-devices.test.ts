import { expect, it } from 'vitest';
import { deviceOf } from './settings-devices';

const mac =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)';

it.each([
  [`${mac} Chrome/143.0.0.0 Safari/537.36`, 'Chrome on macOS', 'computer'],
  [`${mac} Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0`, 'Edge on macOS', 'computer'],
  [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
    'Safari on iPhone',
    'phone',
  ],
  [
    'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
    'Chrome on Android',
    'phone',
  ],
  [
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0',
    'Firefox on Windows',
    'computer',
  ],
  ['curl/8.7.1', 'curl', 'program'],
  ['node', 'Unknown device', 'program'],
  ['Mozilla/5.0', 'Unknown device', 'program'],
  [null, 'Unknown device', 'program'],
])('names the device behind %s', (agent, name, kind) => {
  expect(deviceOf(agent)).toEqual({ name, kind });
});
