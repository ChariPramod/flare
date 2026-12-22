import { describe, expect, it } from 'vitest';
import { cleanUtm, firstLink, slug, tagLink } from './campaign-links';

const utm = { source: 'flare', campaign: 'Été & co' };
const tags = 'utm_source=flare&utm_campaign=%C3%89t%C3%A9+%26+co';

describe('tagLink', () => {
  it.each([
    ['https://a.test', `https://a.test?${tags}`],
    ['https://a.test/?', `https://a.test/?${tags}`],
    ['https://a.test/?x=1', `https://a.test/?x=1&${tags}`],
    ['https://a.test/?x=1&', `https://a.test/?x=1&${tags}`],
    ['https://a.test/#plans', `https://a.test/?${tags}#plans`],
    [
      'https://a.test/?UTM_Source=own',
      'https://a.test/?UTM_Source=own&utm_campaign=%C3%89t%C3%A9+%26+co',
    ],
  ])('tags %s the way the server does', (link, tagged) => {
    expect(tagLink(link, utm)).toBe(tagged);
  });
  it('leaves a link alone without tags', () => {
    expect(tagLink('https://a.test/?x=1', null)).toBe('https://a.test/?x=1');
    expect(tagLink('https://a.test/', { source: '  ' })).toBe('https://a.test/');
  });
});

it('keeps only the tags that say something', () => {
  expect(cleanUtm({ source: ' news ', medium: ' ', term: '' })).toEqual({ source: 'news' });
  expect(cleanUtm({ medium: '' })).toBeNull();
  expect(cleanUtm(undefined)).toBeNull();
});

it('finds the first web link a visitor can click', () => {
  expect(
    firstLink(
      `<a href="mailto:a@b.test">x</a><a href="{{FLARE_UNSUBSCRIBE_URL}}">y</a><a class="b" href='https://a.test/?x=1&amp;y=2'>z</a>`,
    ),
  ).toBe('https://a.test/?x=1&y=2');
  expect(firstLink('<p>No link</p>')).toBeUndefined();
});

it('makes a tag from a campaign name', () => {
  expect(slug('Été 2026: 20% off!')).toBe('ete-2026-20-off');
  expect(slug('!!!')).toBe('');
});
