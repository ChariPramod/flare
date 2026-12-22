import { expect, it } from 'vitest';
import { addressRefusal, canTest, outcomeOf, type TrialResult } from './trial';

const result = (part: Partial<TrialResult>): TrialResult => ({
  status: 'accepted',
  message_id: null,
  email_id: null,
  response: null,
  error: null,
  ...part,
});

it('says who refused the message and when the credentials are the reason', () => {
  const refused = result({
    status: 'failed',
    response: { status: 401, body: { code: 20003, message: 'Authenticate' }, duration_ms: 90 },
    error: { code: 'provider_refused', message: 'twilio refused the message with status 401.' },
  });
  expect(outcomeOf(refused, 'Twilio')).toEqual({
    tone: 'red',
    title: 'Twilio refused the message',
    text: 'Twilio says: Authenticate',
    credentials: true,
  });
  const wrongNumber = { ...refused, response: { status: 400, body: {}, duration_ms: 1 } };
  expect(outcomeOf(wrongNumber, 'Twilio')).toMatchObject({
    text: 'twilio refused the message with status 401.',
    credentials: false,
  });
});
it('does not blame the provider when it gave no answer', () => {
  const lost = result({
    status: 'failed',
    error: { code: 'outcome_unknown', message: 'Flare lost the answer of the provider.' },
  });
  expect(outcomeOf(lost, 'Twilio')).toMatchObject({
    tone: 'amber',
    title: 'The answer of Twilio got lost',
  });
  const down = result({
    status: 'failed',
    response: { status: 503, body: '<html>Down</html>', duration_ms: 90 },
    error: { code: 'provider_failed', message: 'slack answered with status 503.' },
  });
  expect(outcomeOf(down, 'Slack')).toMatchObject({
    title: 'The message was not sent',
    text: 'slack answered with status 503.',
  });
});
it('keeps a suppressed address apart from a sent one', () => {
  expect(outcomeOf(result({ status: 'suppressed' }), 'Flare').tone).toBe('amber');
  expect(outcomeOf(result({ status: 'queued' }), 'Flare').tone).toBe('sage');
  expect(canTest('in_app')).toBe(false);
  expect(canTest('chat')).toBe(true);
});
it('tells a refused address from every other refusal', () => {
  const body = { message: 'The `to` must be a phone number.', hint: 'Use `+` first.' };
  expect(addressRefusal(422, body)).toBe('Use `+` first.');
  expect(addressRefusal(422, { message: body.message })).toBe(body.message);
  expect(addressRefusal(422, { message: 'The credentials are wrong.' })).toBeUndefined();
  expect(addressRefusal(500, body)).toBeUndefined();
});
