import { expect, it } from 'vitest';
import type { WorkflowRow } from '../../lib/api';
import { gapsOf, languageHref, placesOf } from './gaps';
import type { Translated } from './types';

const language = (locale: string, missing_keys: string[]) => ({
  locale,
  base: locale === 'en_US',
  missing_keys,
  updated_at: '2026-12-22T00:00:00Z',
});

it('counts what is missing in each language, most first', () => {
  const rows: Translated[] = [
    {
      id: '1',
      workflow: 'order',
      name: 'Order',
      keys: 3,
      languages: [language('en_US', []), language('fr_FR', ['bye']), language('pt_BR', ['a', 'b'])],
    },
    { id: '2', workflow: 'code', name: 'Code', keys: 1, languages: [language('fr_FR', [])] },
  ];
  expect(gapsOf(rows)).toEqual([
    { locale: 'pt_BR', missing: 2, workflows: [{ id: 'order', name: 'Order', missing: 2 }] },
    { locale: 'fr_FR', missing: 1, workflows: [{ id: 'order', name: 'Order', missing: 1 }] },
  ]);
  expect(languageHref('order', 'fr_FR', true)).toBe(
    '/translations?workflow=order&locale=fr_FR&missing=1',
  );
});

it('finds the steps and the layout a text belongs to', () => {
  const places = placesOf({
    definition: {
      workflowId: 'order',
      steps: [
        {
          stepId: 'mail',
          name: 'Email',
          controlValues: { subject: '{{t.hello}}', body: '{{t.bye}}' },
        },
        { stepId: 'note', name: 'Note', controlValues: { body: '{{t.hello}}' } },
      ],
    },
    content_dependencies: {
      layouts: [
        { identifier: 'frame', name: 'Frame', html: '{{t.foot}} {{{body}}}', translations: true },
        { identifier: 'plain', name: 'Plain', html: '{{t.other}}', translations: false },
      ],
    },
  } as unknown as WorkflowRow);
  expect(places.get('hello')).toEqual([
    { label: 'Email', href: '/workflows/order?step=mail' },
    { label: 'Note', href: '/workflows/order?step=note' },
  ]);
  expect(places.get('foot')).toEqual([{ label: 'Frame', href: '/layouts/frame' }]);
  expect(places.has('other')).toBe(false);
});
