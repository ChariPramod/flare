import { once } from 'node:events';
import { connect } from 'node:net';
import { createInterface } from 'node:readline';
import { connect as secure } from 'node:tls';

function speak(socket) {
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
  return async (line) => {
    if (line !== undefined) socket.write(`${line}\r\n`);
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw new Error('The SMTP server closed the connection');
      if (value[3] !== '-') return value;
    }
  };
}

export async function smtp(port, { from, to, message, user, password }) {
  let socket = connect(port, 'localhost');
  await once(socket, 'connect');
  let say = speak(socket);
  const replies = [];
  const ask = async (line) => replies.push(await say(line));
  await say();
  await say('EHLO client.example.net');
  if (password) {
    await say('STARTTLS');
    socket.removeAllListeners('data');
    socket = secure({ socket, rejectUnauthorized: false, servername: 'localhost' });
    await once(socket, 'secureConnect');
    say = speak(socket);
    await say('EHLO client.example.net');
    await ask(`AUTH PLAIN ${Buffer.from(`\0${user}\0${password}`).toString('base64')}`);
  }
  if (!replies.at(-1)?.startsWith('5')) {
    await ask(`MAIL FROM:<${from}>`);
    await ask(`RCPT TO:<${to}>`);
    if (replies.at(-1).startsWith('2')) {
      await ask('DATA');
      await ask(`${message.replace(/\r?\n/g, '\r\n')}\r\n.`);
    }
  }
  socket.end('QUIT\r\n');
  return replies;
}
