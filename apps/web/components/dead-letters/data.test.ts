import { describe, expect, it } from 'vitest';
import { explainCause, explainFailure, failureKinds, kindOf, placeOf, type Failure } from './data';

const failure = (values: Partial<Failure>): Failure => ({
  id: 'f1',
  kind: 'workflow',
  status: 'failed',
  error: null,
  attempts: 1,
  created_at: '2026-12-22T10:00:00Z',
  redrivable: true,
  ...values,
});

describe('explainFailure', () => {
  it('names the missing provider and where to add it', () => {
    const help = explainFailure({
      kind: 'workflow',
      error: 'This environment has no active sms integration for this message.',
    });
    expect(help.title).toBe('No text message provider is connected');
    expect(help.link?.href).toBe('/integrations');
  });
  it('reads the answer of a webhook', () => {
    expect(
      explainFailure({ kind: 'webhook', error: 'The endpoint answered with HTTP 404.' }),
    ).toMatchObject({ title: 'Your server answered 404' });
    expect(
      explainFailure({ kind: 'webhook', error: 'The endpoint did not answer in time.' }).title,
    ).toBe('Your server could not be reached');
  });
  it('says when the address does not exist', () => {
    expect(explainFailure({ kind: 'webhook', error: 'URL host does not resolve' }).title).toBe(
      'The address of your webhook does not exist',
    );
    expect(
      explainFailure({
        kind: 'workflow',
        error: 'The request failed: URL host does not resolve.',
      }).title,
    ).toBe('The address called by a step does not exist');
  });
  it('has words for every kind, and for one it does not know', () => {
    for (const kind of [...failureKinds, 'something-new']) {
      const { title, fix } = explainFailure({ kind, error: null });
      expect(title && fix && kindOf(kind).name).toBeTruthy();
    }
  });
});

describe('explainCause', () => {
  it('does not name one answer for a group that can hold several', () => {
    expect(explainCause({ kind: 'webhook', error: 'HTTP 500' }).title).toBe(
      'Your server answered with an error',
    );
    expect(explainCause({ kind: 'webhook', error: 'URL host does not resolve' }).title).toBe(
      'The address of your webhook does not exist',
    );
  });
});

describe('placeOf', () => {
  it('opens the object that failed', () => {
    expect(placeOf(failure({ parent_id: 'w1' }))?.href).toBe('/activity/f1?workflow=w1');
    expect(placeOf(failure({ kind: 'email' }))?.href).toBe('/emails/f1');
    expect(placeOf(failure({ kind: 'webhook', parent_id: 'e1' }))?.href).toBe(
      '/webhooks/e1?delivery=f1',
    );
    expect(placeOf(failure({ kind: 'automation' }))?.href).toBe('/automations/runs/f1');
    expect(placeOf(failure({ kind: 'forward', parent_id: 'm1' }))?.href).toBe('/inbound/m1');
    expect(placeOf(failure({ kind: 'forward' }))).toBeNull();
    expect(placeOf(failure({ kind: 'publication' }))).toBeNull();
  });
});
