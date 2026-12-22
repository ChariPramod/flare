import { createSocket } from 'node:dgram';

const types = { CNAME: 5, MX: 15, TXT: 16 };

function name(text) {
  const labels = text.replace(/\.$/, '').split('.');
  return Buffer.concat([
    ...labels.map((label) => Buffer.from([label.length, ...Buffer.from(label)])),
    Buffer.from([0]),
  ]);
}

function data({ type, value, priority = 10 }) {
  if (type === 'CNAME') return name(value);
  if (type === 'MX')
    return Buffer.concat([Buffer.from([priority >> 8, priority & 255]), name(value)]);
  const parts = value.match(/.{1,255}/g).map((part) => Buffer.from(part));
  return Buffer.concat(parts.flatMap((part) => [Buffer.from([part.length]), part]));
}

function answer(record) {
  const body = data(record);
  const head = Buffer.alloc(12);
  head.writeUInt16BE(0xc00c, 0);
  head.writeUInt16BE(types[record.type], 2);
  head.writeUInt16BE(1, 4);
  head.writeUInt32BE(1, 6);
  head.writeUInt16BE(body.length, 10);
  return Buffer.concat([head, body]);
}

export function reply(query, records) {
  const labels = [];
  let at = 12;
  while (query[at]) {
    labels.push(query.toString('latin1', at + 1, at + 1 + query[at]));
    at += query[at] + 1;
  }
  const wanted = labels.join('.').toLowerCase();
  const type = query.readUInt16BE(at + 1);
  const named = records.filter((record) => record.host.toLowerCase() === wanted);
  const found = named.filter((record) => [type, types.CNAME].includes(types[record.type]));
  const head = Buffer.alloc(12);
  head.writeUInt16BE(query.readUInt16BE(0), 0);
  head.writeUInt16BE(named.length ? 0x8580 : 0x8583, 2);
  head.writeUInt16BE(1, 4);
  head.writeUInt16BE(found.length, 6);
  return Buffer.concat([head, query.subarray(12, at + 5), ...found.map(answer)]);
}

export function serveDns(port, records) {
  const socket = createSocket('udp4');
  socket.on('message', (query, from) =>
    socket.send(reply(query, records()), from.port, from.address),
  );
  socket.bind(port, '0.0.0.0');
}
