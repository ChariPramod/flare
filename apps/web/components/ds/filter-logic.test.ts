import { describe, expect, it } from 'vitest';
import { newFilter, valueText, type FilterField } from './filter-logic';

const status: FilterField = {
  id: 'status',
  label: 'Status',
  options: [
    { value: 'sent', label: 'Sent' },
    { value: 'draft', label: 'Draft' },
  ],
};
const opened: FilterField = {
  id: 'opened',
  label: 'Opened',
  unit: '%',
  operators: [{ value: 'over', label: 'over' }],
};

describe('filters', () => {
  it('starts with the first operator, no value and an id of its own', () => {
    const first = newFilter(status, []);
    expect(first).toEqual({ id: 'status-1', field: 'status', operator: 'is', values: [] });
    expect(newFilter(status, [first]).id).toBe('status-2');
    expect(newFilter(opened, [first]).operator).toBe('over');
  });
  it('shortens several values and adds the unit', () => {
    expect(valueText(status, [])).toBe('Choose');
    expect(valueText(status, ['sent'])).toBe('Sent');
    expect(valueText(status, ['sent', 'draft'])).toBe('Sent +1');
    expect(valueText(opened, ['40'])).toBe('40%');
  });
});
