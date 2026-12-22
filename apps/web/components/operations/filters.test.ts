import { expect, it } from 'vitest';
import { latest, readFilters } from './filters';

const names = ['method', 'status'];
it('keeps one value for each field, the last one picked', () => {
  const [method] = readFilters(new URLSearchParams('method=GET&other=1'), names);
  expect(method).toEqual({ id: 'method-1', field: 'method', operator: 'is', values: ['GET'] });
  expect(latest([{ ...method!, values: ['GET', 'POST'] }], names)).toEqual({
    method: 'POST',
    status: '',
  });
  expect(latest([method!, { ...method!, id: 'method-2', values: ['PUT'] }], names).method).toBe(
    'PUT',
  );
});
