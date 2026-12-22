import { expect, it } from 'vitest';
import type { Workflow } from '../../lib/api';
import { inFrame, onVersion, translated, withoutLayouts } from './layout-model';

const workflow = {
  steps: [
    { stepId: 'note', type: 'in_app', controlValues: { body: 'Hi' } },
    {
      stepId: 'mail',
      type: 'email',
      controlValues: { body: '<p>Hi</p>', layoutIdentifier: 'company', layoutVersion: 1 },
    },
    {
      stepId: 'other',
      type: 'email',
      controlValues: { body: '<p>Hi</p>', layoutIdentifier: 'plain', layoutVersion: 1 },
    },
  ],
} as unknown as Workflow;

it('moves only the steps with this layout to the version', () => {
  const versions = onVersion(workflow, 'company', 3).steps.map(
    ({ controlValues }) => controlValues.layoutVersion,
  );
  expect(versions).toEqual([undefined, 3, 1]);
});

it('takes the layouts off to put the content in a draft', () => {
  expect(withoutLayouts(workflow).steps[1]!.controlValues).toEqual({ body: '<p>Hi</p>' });
});

it('puts the email and the texts in the frame as they are', () => {
  expect(inFrame('<main>{{{body}}}</main>', '<p>$& cost $1</p>')).toBe(
    '<main><p>$& cost $1</p></main>',
  );
  expect(translated('{{t.bye}} {{ t.gone }}', { bye: 'A & B' })).toBe('A &amp; B {{ t.gone }}');
});
