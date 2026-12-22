import { expect, it } from 'vitest';
import { applyWarnings, checkSettings, differences, settingsText } from './as-code-logic';
import { envFile, keyPlaceholder, smtpSamples } from './connect-samples';
import { compareContents, compareSettings, type ComparedEnvironment } from './environment-rows';
import { oldAnchor, settingsHref, settingsPart, settingsParts } from './parts';
import { contentRule, contentWarnings, logWarnings } from './retention';
import { changesBetween, errorsByField, type EnvironmentSettings } from './use-settings';

const settings: EnvironmentSettings = {
  delivery_mode: 'capture',
  redirect_to: null,
  default_from: null,
  default_reply_to: null,
  store_content: true,
  content_retention_days: null,
  log_bodies: true,
  log_retention_days: null,
  organization: { id: 'org', name: 'Acme' },
  environment: { id: 'dev', name: 'Development', production: false },
  api: {
    url: 'https://api.example.com',
    region: null,
    requests_per_second: 10,
    burst: 20,
    max_request_bytes: 1000,
    log_retention_days: 30,
  },
  smtp: null,
};

it('gives every part its own address and keeps the old ones', () => {
  expect(new Set(settingsParts.map(({ id }) => settingsHref(id))).size).toBe(settingsParts.length);
  expect(settingsHref('account')).toBe('/settings');
  expect(settingsPart()!.id).toBe('account');
  expect(settingsPart('nothing')).toBeUndefined();
  expect(oldAnchor('#sending')).toBe('/settings/sending');
  expect(oldAnchor('#sessions')).toBe('/settings/security#sessions');
  expect(oldAnchor('#profile')).toBeUndefined();
});

it('puts the words of the server beside the field they are about', () => {
  const error = new Error('The `redirect_to` field is missing.');
  expect(errorsByField(error, ['delivery_mode', 'redirect_to'])).toEqual({
    fields: { redirect_to: 'The redirect_to field is missing.' },
    rest: undefined,
  });
  const domain = new Error('The `example.org` domain is not verified. Add it with POST /domains.');
  expect(errorsByField(domain, ['default_reply_to', 'default_from']).fields).toEqual({
    default_from: 'The example.org domain is not verified. Verify it on the Domains page first.',
  });
  const other = new Error('Too many requests');
  expect(errorsByField(other, ['delivery_mode', 'redirect_to'])).toEqual({
    fields: {},
    rest: other,
  });
  expect(errorsByField(undefined, ['delivery_mode']).rest).toBeUndefined();
});

it('sends only what changed', () => {
  expect(changesBetween({ a: 1, b: null }, { a: 1, b: 2 })).toEqual({ b: 2 });
});

it.each([
  ['{', /not valid JSON/],
  ['[]', /one object/],
  ['{"colour": 1}', /colour is not a setting/],
  ['{"delivery_mode": "off"}', /"live", "capture" or "redirect"/],
  ['{"delivery_mode": "redirect"}', /redirect_to needs an address/],
  ['{"store_content": "no"}', /true or false/],
  ['{"content_retention_days": 0}', /whole number from 1 to 3650/],
  ['{"log_retention_days": 31}', /whole number from 1 to 30/],
  ['{"default_from": 3}', /between quotes, or null/],
])('explains what is wrong with %s', (text, words) => {
  const { value, problems } = checkSettings(text, settings);
  expect(value).toBeUndefined();
  expect(problems.join(' ')).toMatch(words);
});

it('reads its own text back without a difference', () => {
  const { value } = checkSettings(settingsText(settings), settings);
  expect(differences(settings, value!)).toEqual([]);
  expect(settingsText(settings)).not.toContain('organization');
});

it('warns about what a change deletes or sends', () => {
  expect(applyWarnings(settings, { delivery_mode: 'live' })).toEqual([
    'Emails start to reach their real recipients.',
  ]);
  expect(applyWarnings(settings, { content_retention_days: 7, log_retention_days: 3 })).toEqual([
    'The content of every email older than 7 days is deleted within minutes, for good.',
    'Every log older than 3 days is deleted within minutes, for good.',
  ]);
  expect(applyWarnings(settings, { default_from: 'a@example.com' })).toEqual([]);
});

it('says how long things are kept', () => {
  const kept = { store_content: true, content_retention_days: 30 };
  expect(contentRule(kept)).toBe('Deleted after 30 days.');
  expect(contentWarnings(kept, { ...kept, content_retention_days: null })).toEqual([]);
  expect(contentWarnings(kept, { ...kept, store_content: false })).toHaveLength(1);
  const logs = { log_bodies: true, log_retention_days: null };
  expect(logWarnings(logs, { ...logs, log_retention_days: 30 }, 30)).toEqual([]);
  expect(logWarnings(logs, { log_bodies: false, log_retention_days: 1 }, 30)).toHaveLength(2);
});

const letter = { from: 'hello@example.com', to: 'you@example.com' };
const smtp = { host: 'smtp.example.com', port: 587, username: 'flare', max_recipients: 50 };

it.each([
  ['none', /secure: false/, /SMTP\("smtp/, /smtp:\/\//],
  ['starttls', /requireTLS: true/, /starttls\(\)/, /--ssl-reqd/],
  ['implicit', /secure: true/, /SMTP_SSL\(/, /smtps:\/\//],
] as const)('writes SMTP code for %s', (tls, node, python, curl) => {
  const samples = smtpSamples({ ...smtp, tls }, letter);
  const code = (name: string) => samples.find((sample) => sample.name === name)!.code;
  expect(code('Node')).toMatch(node);
  expect(code('Python')).toMatch(python);
  expect(code('cURL')).toMatch(curl);
  for (const sample of samples) expect(sample.code).toContain('smtp.example.com');
});

it('leaves secrets out of the .env file', () => {
  const file = (server: EnvironmentSettings['smtp']) =>
    envFile({
      environment: settings.environment,
      address: 'https://api.example.com',
      smtp: server,
      from: 'Acme <hello@example.com>',
    });
  expect(file(null)).not.toContain('SMTP');
  const lines = file({ ...smtp, tls: 'starttls' }).split('\n');
  expect(lines).toContain(`FLARE_API_KEY=${keyPlaceholder}`);
  expect(lines).toContain(`SMTP_PASSWORD=${keyPlaceholder}`);
  expect(lines).toContain('SMTP_SECURE=false');
  expect(lines).toContain('MAIL_FROM="Acme <hello@example.com>"');
});

it('compares environments and leaves out what the server does not say', () => {
  const one: ComparedEnvironment = {
    ...settings,
    id: 'dev',
    name: 'Development',
    verified_domains: 1,
    active_api_keys: 2,
  };
  const two = { ...one, id: 'prod', delivery_mode: 'redirect', redirect_to: 'qa@example.com' };
  const rows = compareSettings([one, two as ComparedEnvironment]);
  expect(rows.filter(({ differs }) => differs)).toEqual([
    {
      label: 'Delivery mode',
      href: '/settings/sending',
      values: ['Capture: nothing is sent', 'Redirect to qa@example.com'],
      differs: true,
    },
  ]);
  expect(compareContents([one, two as ComparedEnvironment]).map(({ label }) => label)).toEqual([
    'Domains',
    'Active API keys',
  ]);
});
