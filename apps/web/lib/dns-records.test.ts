import { expect, it } from 'vitest';
import {
  changeText,
  dnsInstructions,
  instructionsMail,
  isAbsent,
  recordReason,
  type DnsRecord,
} from './dns-records';

const spf: DnsRecord = {
  record: 'SPF',
  name: 'send.mail',
  host: 'send.mail.acme.test',
  type: 'TXT',
  status: 'failed',
  value: 'v=spf1 include:spf.flare.test ~all',
  expected: 'v=spf1 include:_spf.google.com include:spf.flare.test ~all',
  found: ['v=spf1 include:_spf.google.com ~all'],
  change: 'replace',
  problem: 'The SPF record does not allow our servers.',
};
const dkim: DnsRecord = {
  record: 'DKIM',
  name: 'flare1._domainkey.mail',
  host: 'flare1._domainkey.mail.acme.test',
  type: 'TXT',
  status: 'verified',
  value: 'v=DKIM1; p=abc',
};

it('tells a missing record from a wrong one', () => {
  expect(isAbsent({ found: [], problem: 'No TXT record exists at a.test yet.' })).toBe(true);
  expect(isAbsent({ found: [], problem: 'The host was entered twice.' })).toBe(false);
  expect(isAbsent(spf)).toBe(false);
  expect(changeText(spf)).toBe('Replace the value');
  expect(changeText(dkim)).toBeUndefined();
});

it('writes instructions with only what is left to do', () => {
  const text = dnsInstructions('mail.acme.test', [dkim, spf], {
    zone: 'acme.test',
    provider: { name: 'Cloudflare', url: 'https://dash.cloudflare.com', nameservers: [] },
  });
  expect(text).toContain('for mail.acme.test at Cloudflare (https://dash.cloudflare.com)');
  expect(text).not.toContain('DKIM');
  expect(text).toContain('Value: v=spf1 include:_spf.google.com include:spf.flare.test ~all');
  expect(text).toContain('Today it says: v=spf1 include:_spf.google.com ~all. Replace the value.');
  expect(text).toContain('add .acme.test at the end');
  expect(dnsInstructions('mail.acme.test', [dkim])).toContain('1. TXT record (DKIM)');
});

it('says what each record is for', () => {
  expect(recordReason(spf)).toBe('Says that Flare may send for you');
  expect(recordReason({ ...spf, type: 'MX' })).toBe('Brings bounces back to Flare');
  expect(recordReason(dkim)).toBe('Signs every email as yours');
  expect(recordReason({ record: 'Something new', type: 'TXT' })).toBeUndefined();
});

it('hands the instructions to the mail app with nothing lost', () => {
  const address = new URL(instructionsMail('mail.acme.test', 'Name: a&b\nValue: p=1; q'));
  expect(address.searchParams.get('subject')).toBe('DNS records for mail.acme.test');
  expect(address.searchParams.get('body')).toBe('Name: a&b\nValue: p=1; q');
});
