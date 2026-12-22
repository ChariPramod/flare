import assert from 'node:assert/strict';
import { api, get, mail, mailpit, post, request, sender, unique, until } from './stack.mjs';

const person = (name) => `${name}-${unique}@example.org`;

export default async function importedContactsReceiveACampaignTheyCanLeave() {
  await post('/contacts', { email: person('left'), unsubscribed: true });
  const { id: segment } = await post('/segments', { name: `Readers ${unique}` });
  const rows = ['ada', 'bob', 'left', 'stopped'].map((name) => `${person(name)},${name}`);
  const form = new FormData();
  form.set(
    'file',
    new Blob([['Email,Name', ...rows, 'not-an-address,x'].join('\n')]),
    'people.csv',
  );
  form.set('column_map', JSON.stringify({ email: 'Email', first_name: 'Name' }));
  form.set('segments', JSON.stringify([{ id: segment }]));
  const { id } = await post('/contacts/imports', form);
  const done = await until('the import', async () => {
    const found = await get(`/contacts/imports/${id}`);
    return ['completed', 'failed'].includes(found.status) && found;
  });
  assert.equal(done.status, 'completed');
  assert.deepEqual([done.counts.created, done.counts.failed], [3, 1]);
  await post('/suppressions', { email: person('stopped') });

  const subject = `News ${unique}`;
  const { id: broadcast } = await post('/broadcasts', {
    name: subject,
    segment_id: segment,
    from: sender,
    subject,
    html: '<p>Hello {{{FIRST_NAME|there}}}</p><a href="{{{FLARE_UNSUBSCRIBE_URL}}}">Stop</a>',
  });
  await post(`/broadcasts/${broadcast}/send`, {});
  await until(
    'the campaign',
    async () => (await get(`/broadcasts/${broadcast}`)).status === 'sent',
  );
  const messages = await mail(`subject:"${subject}"`, 2);
  assert.deepEqual(messages.map(({ To }) => To[0].Address).sort(), [person('ada'), person('bob')]);

  const ada = messages.find(({ To }) => To[0].Address === person('ada'));
  assert.match(ada.HTML, /Hello ada/);
  const raw = await request('GET', `${mailpit}/api/v1/message/${ada.ID}/raw`);
  const unfolded = raw.data.replace(/\r?\n[ \t]+/g, ' ');
  const [, leave] = unfolded.match(/^List-Unsubscribe: .*?<(https?:[^>]+)>/im);
  assert.ok(leave.startsWith(api));
  await request('POST', leave, { token: null, body: 'List-Unsubscribe=One-Click' });
  assert.equal((await get(`/contacts/${person('ada')}`)).unsubscribed, true);
}
