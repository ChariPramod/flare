import assert from 'node:assert/strict';
import { get, kill, mailpit, post, sender, sql, start, unique, until } from './stack.mjs';

const batches = 4;
const size = 100;
const people = 60;

export default async function aKilledServerLosesNothingAndSendsNothingTwice() {
  const mark = `crash${unique}`;
  const workflowId = `crash-${unique}`;
  await post('/v1/workflows', {
    workflowId,
    name: 'Crash',
    steps: [
      { stepId: 'one', name: 'One', type: 'in_app', controlValues: { body: 'One' } },
      {
        stepId: 'wait',
        name: 'Wait',
        type: 'delay',
        controlValues: { type: 'regular', amount: 1, unit: 'seconds' },
      },
      { stepId: 'two', name: 'Two', type: 'in_app', controlValues: { body: 'Two' } },
    ],
  });
  const received = async () => {
    const query = encodeURIComponent(`subject:${mark}`);
    const url = `${mailpit}/api/v1/search?limit=1000&query=${query}`;
    return (await get(url, { token: null })).messages.map(({ Subject }) => Subject);
  };

  const accepted = await Promise.all([
    ...Array.from({ length: batches }, (_, batch) =>
      post(
        '/emails/batch',
        Array.from({ length: size }, (_, index) => ({
          from: sender,
          to: `person${index}@example.net`,
          subject: `${mark} ${batch * size + index}`,
          text: 'Hello',
        })),
      ),
    ),
    ...Array.from({ length: people }, (_, index) =>
      post('/v1/events/trigger', { name: workflowId, to: `${mark}-${index}` }),
    ),
  ]);
  const ids = accepted.slice(0, batches).flatMap(({ data }) => data.map(({ id }) => id));
  await until('the first deliveries', async () => (await received()).length > 0);
  kill();
  const before = (await received()).length;
  assert.ok(before < batches * size, 'the server was killed while it was working');
  sql('update messages set lease_until = now() where claim_id is not null');
  sql('update workflow_executions set lease_until = now() where claim_id is not null');
  await start();

  const list = ids.map((id) => `'${id}'`).join(',');
  const count = (statement) => Number(sql(statement));
  await until(
    'every email to be settled',
    () =>
      count(
        `select count(*) from messages where id in (${list}) and status in ('queued','sending')`,
      ) === 0,
    60,
  );
  const subjects = await received();
  assert.equal(new Set(subjects).size, subjects.length, 'no email was sent twice');
  const unknown = count(
    `select count(distinct message_id) from transport_attempts where message_id in (${list}) and status = 'ambiguous'`,
  );
  const missing = batches * size - subjects.length;
  assert.ok(missing <= unknown, `${missing} emails are missing, ${unknown} are marked as unknown`);

  const finished = `select count(*) from workflow_executions where workflow_id = '${workflowId}' and status = 'completed'`;
  await until('every workflow run', () => count(finished) === people, 60);
  const notifications = `select count(*) from inbox_items where subscriber_id like '${mark}-%'`;
  assert.equal(count(notifications), people * 2, 'each step ran once');
  console.log(
    `        killed after ${before} of ${batches * size} emails; ${unknown} had an unknown outcome and were not repeated`,
  );
}
