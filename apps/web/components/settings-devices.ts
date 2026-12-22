export type Device = { name: string; kind: 'computer' | 'phone' | 'program' };

const browsers: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\b(?:OPR|Opera)\//, 'Opera'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:Chrome|CriOS)\//, 'Chrome'],
  [/\bVersion\/.*\bSafari\//, 'Safari'],
];
const systems: [RegExp, string, Device['kind']][] = [
  [/\biPhone\b/, 'iPhone', 'phone'],
  [/\biPad\b/, 'iPad', 'phone'],
  [/\bAndroid\b/, 'Android', 'phone'],
  [/\bWindows\b/, 'Windows', 'computer'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS', 'computer'],
  [/\bCrOS\b/, 'ChromeOS', 'computer'],
  [/\bLinux\b/, 'Linux', 'computer'],
];

export function deviceOf(agent: string | null): Device {
  const text = agent ?? '';
  const browser = browsers.find(([pattern]) => pattern.test(text))?.[1];
  const system = systems.find(([pattern]) => pattern.test(text));
  if (browser || system)
    return {
      name: browser && system ? `${browser} on ${system[1]}` : (browser ?? system![1]),
      kind: system?.[2] ?? 'computer',
    };
  const program = text.match(/^([\w.-]+)\//)?.[1];
  return program && program !== 'Mozilla'
    ? { name: program, kind: 'program' }
    : { name: 'Unknown device', kind: 'program' };
}
