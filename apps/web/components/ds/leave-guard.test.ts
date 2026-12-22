import { describe, expect, it } from 'vitest';
import { leavesPage } from './leave-guard';

const here = 'https://app.flare.example/settings/sending?tab=reply';
const click = {
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  defaultPrevented: false,
};
const link = (href: string, more = {}) => ({ href, target: '', download: '', ...more });

describe('leaving a page with unsaved changes', () => {
  it('stops a plain click on a link to another page', () => {
    expect(leavesPage(click, link('https://app.flare.example/campaigns'), here)).toBe(true);
    expect(leavesPage(click, link('https://docs.flare.example/'), here)).toBe(true);
    expect(leavesPage(click, link('https://app.flare.example/settings/sending'), here)).toBe(true);
  });
  it('lets a link inside the same page through', () => {
    expect(leavesPage(click, link(`${here}#reply`), here)).toBe(false);
  });
  it('lets a click through that opens somewhere else', () => {
    const other = 'https://app.flare.example/campaigns';
    expect(leavesPage({ ...click, metaKey: true }, link(other), here)).toBe(false);
    expect(leavesPage({ ...click, button: 1 }, link(other), here)).toBe(false);
    expect(leavesPage(click, link(other, { target: '_blank' }), here)).toBe(false);
    expect(leavesPage(click, link(other, { download: 'contacts.csv' }), here)).toBe(false);
    expect(leavesPage(click, link('mailto:maya@northwind.example'), here)).toBe(false);
  });
});
