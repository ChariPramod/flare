import assert from 'node:assert/strict';
import { api, get, mail, patch, post, sender, unique, until } from './stack.mjs';

export default async function aWorkflowReachesTheInboxAndTheMailbox() {
  const workflowId = `order-${unique}`;
  const subscriberId = `ann-${unique}`;
  const senders = await get('/v1/integrations');
  if (!JSON.stringify(senders).includes('acceptance-mail'))
    await post('/v1/integrations', {
      identifier: 'acceptance-mail',
      name: 'Mail',
      channel: 'email',
      provider: 'smtp',
      credentials: { from: sender },
    });
  await post('/v1/workflows', {
    workflowId,
    name: 'Order shipped',
    payloadSchema: {
      type: 'object',
      required: ['order'],
      properties: { order: { type: 'string' } },
    },
    steps: [
      {
        stepId: 'bell',
        name: 'Bell',
        type: 'in_app',
        controlValues: { body: 'Order {{payload.order}} left' },
      },
      {
        stepId: 'wait',
        name: 'Wait',
        type: 'delay',
        controlValues: { type: 'regular', amount: 1, unit: 'seconds' },
      },
      {
        stepId: 'mail',
        name: 'Mail',
        type: 'email',
        controlValues: { subject: 'Order {{payload.order}}', body: '<p>On its way</p>' },
      },
    ],
  });
  await post('/v1/subscribers', { subscriberId, email: `${subscriberId}@example.net` });
  const { token } = await get(`/v1/subscribers/${subscriberId}/inbox-token`);

  const stream = await fetch(`${api}/inbox/stream`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(60000),
  });
  const heard = (async () => {
    let text = '';
    for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      if (text.includes('notification')) return text;
    }
  })();
  const trigger = {
    name: workflowId,
    to: subscriberId,
    payload: { order: unique },
    transactionId: unique,
  };
  await post('/v1/events/trigger', trigger);
  await post('/v1/events/trigger', trigger);
  await post(
    '/v1/events/trigger',
    { ...trigger, payload: {}, transactionId: 'x' },
    { expect: [400, 422] },
  );

  const [bell] = await until('the inbox message', async () => {
    const { data } = await get('/inbox/notifications', { token });
    return data.length > 0 && data;
  });
  assert.equal(bell.body, `Order ${unique} left`);
  assert.ok(await heard, 'the open inbox is told at once');
  await mail(`subject:"Order ${unique}"`);
  assert.equal((await get('/inbox/unread-count', { token })).unread, 1, 'a repeat runs once');
  await patch(`/inbox/notifications/${bell.id}`, { read: true }, { token });
  assert.equal((await get('/inbox/unread-count', { token })).unread, 0);
  await get('/v1/workflows', { token, expect: [401, 403] });
}
