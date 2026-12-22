import { deflateRawSync, gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import {
  dmarcPolicy,
  nextStep,
  reportText,
  sourceAdvice,
  withPolicy,
  type Dmarc,
  type DmarcSource,
} from './dmarc';

const source = (values: Partial<DmarcSource>): DmarcSource => ({
  ip: '192.0.2.1',
  messages: 10,
  pass: 10,
  fail: 0,
  quarantined: 0,
  rejected: 0,
  dkim_domains: ['acme.test'],
  spf_domains: [],
  reporters: ['google.com'],
  last_reported_at: '2026-12-22T00:00:00Z',
  ...values,
});
const report = (messages: number, pass: number, policy: string): Dmarc => ({
  domain: 'acme.test',
  intake: {
    address: 'dmarc@acme.test',
    active: true,
    record: { type: 'TXT', name: '_dmarc.acme.test', value: `v=DMARC1; p=${policy}` },
  },
  summary: { reports: 1, messages, pass, fail: messages - pass },
  has_more_sources: false,
  sources: [],
});

function zip(content: string) {
  const name = Buffer.from('report.xml');
  const data = deflateRawSync(content);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

it('reads the report whether it is plain, gzip or zip', async () => {
  const xml = '<feedback>é</feedback>';
  for (const bytes of [Buffer.from(xml), gzipSync(xml), zip(xml)])
    expect(await reportText(new Blob([new Uint8Array(bytes)]))).toBe(xml);
  await expect(reportText(new Blob([new Uint8Array(Buffer.alloc(40, 'PK'))]))).rejects.toThrow(
    'damaged',
  );
});

it('says what to do about each sender', () => {
  expect(sourceAdvice(source({}), 'acme.test')).toContain('Nothing to do');
  expect(sourceAdvice(source({ pass: 4, fail: 6 }), 'acme.test')).toContain('forwards');
  expect(
    sourceAdvice(source({ pass: 0, fail: 10, dkim_domains: ['mailer.test'] }), 'acme.test'),
  ).toContain('set up DKIM for acme.test there');
  expect(sourceAdvice(source({ pass: 0, fail: 10, dkim_domains: [] }), 'acme.test')).toContain(
    'someone else is using your domain',
  );
});

it('moves the policy up one step at a time and only when nearly everything passes', () => {
  expect(dmarcPolicy('v=DMARC1; p = Quarantine; rua=mailto:a@b.test')).toBe('quarantine');
  expect(nextStep(report(0, 0, 'none'))).toBeUndefined();
  expect(nextStep(report(50, 50, 'none'))?.title).toBe('Wait for more reports');
  expect(nextStep(report(500, 400, 'none'))?.title).toBe('Find out who fails first');
  expect(nextStep(report(500, 499, 'none'))?.text).toContain('`p=quarantine`');
  expect(nextStep(report(500, 499, 'quarantine'))?.text).toContain('`p=reject`');
  expect(nextStep(report(500, 500, 'reject'))?.title).toBe('acme.test is protected');
});

it('writes the stricter record and keeps everything else in it', () => {
  const record = 'v=DMARC1; p=none; sp=none; rua=mailto:dmarc@acme.test; pct=100';
  expect(withPolicy(record, 'quarantine')).toBe(
    'v=DMARC1; p=quarantine; sp=none; rua=mailto:dmarc@acme.test; pct=100',
  );
  expect(nextStep(report(500, 499, 'none'), record)?.record).toContain('p=quarantine; sp=none');
  expect(nextStep(report(500, 400, 'none'), record)?.record).toBeUndefined();
  expect(nextStep(report(500, 500, 'none'), 'v=DMARC1; p=quarantine')?.record).toBe(
    'v=DMARC1; p=reject',
  );
});
