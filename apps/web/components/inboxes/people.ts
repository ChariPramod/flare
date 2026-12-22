export type Person = { name: string; address: string };

export function readPerson(value: string): Person {
  const found = value.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/);
  const address = (found?.[2] ?? value).trim();
  const name = (found?.[1] ?? '').replace(/^"(.*)"$/, '$1').trim();
  return { name: name || address, address };
}

const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

export const isOurs = (address: string, ours: (string | null)[]) =>
  ours.some((own) => own !== null && same(own, address));

export function counterpart(
  mail: { from: string | null; to: string[] },
  ours: (string | null)[],
): { person: Person; answered: boolean; others: number } {
  const sender = readPerson(mail.from ?? '');
  if (!isOurs(sender.address, ours) || !mail.to.length)
    return {
      person: sender.address ? sender : { name: 'Unknown sender', address: '' },
      answered: false,
      others: 0,
    };
  return { person: readPerson(mail.to[0]!), answered: true, others: mail.to.length - 1 };
}

export function answerTo(
  email: { direction: string; from: string; to: string[]; cc: string[]; reply_to: string[] },
  ours: (string | null)[],
) {
  const first =
    email.direction === 'outbound'
      ? email.to
      : email.reply_to.length
        ? email.reply_to
        : [email.from];
  const to = first.map((value) => readPerson(value).address);
  const known = [...to];
  const others: string[] = [];
  const rest = email.direction === 'outbound' ? email.cc : [...email.to, ...email.cc];
  for (const value of rest) {
    const { address } = readPerson(value);
    if (isOurs(address, [...ours, ...known])) continue;
    known.push(address);
    others.push(address);
  }
  return { to, others };
}

export function listNames(values: string[], ours: (string | null)[], self: string) {
  const names = values.map((value) => {
    const person = readPerson(value);
    return isOurs(person.address, ours) ? self : person.name;
  });
  return names.length > 3
    ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} others`
    : names.join(', ');
}
