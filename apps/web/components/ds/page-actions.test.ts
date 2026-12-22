import { describe, expect, it } from 'vitest';
import { foldActions } from './page-actions';

type Action = { label: string; danger?: boolean };
const preview: Action = { label: 'Preview' };
const duplicate: Action = { label: 'Duplicate' };
const remove: Action = { label: 'Delete', danger: true };

describe('page header actions', () => {
  it('shows every action while there is room', () => {
    expect(foldActions([preview, duplicate], 2)).toEqual({
      shown: [preview, duplicate],
      folded: [],
    });
  });
  it('keeps one place for the menu when they do not fit', () => {
    expect(foldActions([preview, duplicate, remove], 2)).toEqual({
      shown: [preview],
      folded: [duplicate, remove],
    });
    expect(foldActions([preview, duplicate], 1)).toEqual({
      shown: [],
      folded: [preview, duplicate],
    });
  });
  it('never leaves a dangerous action outside the menu when there is one', () => {
    expect(foldActions([remove, preview, duplicate], 2)).toEqual({
      shown: [preview],
      folded: [remove, duplicate],
    });
  });
});
