import { describe, expect, it } from 'vitest';
import { chosenTag, groups, type GroupRow } from './metric-groups';

const group = (value: string) => groups.find((one) => one.value === value)!;
const row = (values: Partial<GroupRow>) => values as GroupRow;

describe('groups', () => {
  it('names a row and finds its emails', () => {
    const domain = row({ domain_id: 'd1', domain_name: 'mail.example.com' });
    expect(group('domain').name(domain)).toBe('mail.example.com');
    expect(group('domain').filter(domain)).toEqual({ domain_id: 'd1' });
    expect(group('tag').filter(row({ tag_name: 'kind', tag_value: 'receipt' }))).toEqual({
      tag: 'kind:receipt',
    });
  });
  it('shows the start of the ID once the object is gone', () => {
    expect(group('template').name(row({ template_id: '0123456789', template_name: null }))).toBe(
      '01234567',
    );
  });
  it('has nothing to open for emails without the object', () => {
    expect(group('template').name(row({ template_id: null }))).toBeNull();
    expect(group('template').filter(row({ template_id: null }))).toBeNull();
  });
});

describe('chosenTag', () => {
  it('turns the filters into one tag', () => {
    expect(chosenTag({})).toBeUndefined();
    expect(chosenTag({ workflow: 'welcome' })).toBe('workflow:welcome');
    expect(chosenTag({ tag_name: 'kind' })).toBe('kind');
    expect(chosenTag({ tag_name: 'kind', tag_value: 'receipt' })).toBe('kind:receipt');
  });
  it('says so when one tag cannot say it', () => {
    expect(chosenTag({ workflow: 'welcome', tag_name: 'kind' })).toBeNull();
    expect(chosenTag({ tag_value: 'receipt' })).toBeNull();
  });
});
