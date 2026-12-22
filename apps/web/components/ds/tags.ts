export function emailProblem(text: string) {
  if (!text.includes('@')) return 'Add an @ and a domain';
  const [name, domain = '', ...more] = text.split('@');
  if (more.length) return 'Use one @ only';
  if (!name) return 'Add the part before the @';
  if (/\s/.test(text)) return 'Remove the spaces';
  if (!/^[^.]+(\.[^.]+)+$/.test(domain)) return 'Finish the domain, like northwind.example';
  return null;
}

export function splitTags(text: string) {
  return text.split(/[,;\n\t]+/).flatMap((part) => {
    const inside = part.match(/<([^<>]+)>/)?.[1];
    return (inside ?? part).trim().split(/\s+/).filter(Boolean);
  });
}

export function addTags(tags: string[], added: string[], max = Infinity) {
  const next = [...tags];
  const rest: string[] = [];
  for (const tag of added) {
    if (next.some((existing) => existing.toLowerCase() === tag.toLowerCase())) continue;
    if (next.length < max) next.push(tag);
    else rest.push(tag);
  }
  return { tags: next, rest };
}

export function fitCount(widths: number[], room: number, gap: number, more: number) {
  let used = 0;
  let fits = 0;
  for (const [index, width] of widths.entries()) {
    used += width + (index ? gap : 0);
    const last = index === widths.length - 1;
    if (used + (last ? 0 : gap + more) <= room) fits = index + 1;
    if (used > room) break;
  }
  return fits;
}
