const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

export function aboutEvent(data: Record<string, unknown>) {
  const people = Array.isArray(data.to) ? data.to.join(', ') : text(data.to);
  const about = [text(data.subject), people].filter(Boolean).join(' · ');
  const run = [text(data.workflowId), text(data.subscriberId)].filter(Boolean).join(' · ');
  return about || text(data.name) || text(data.email) || run || text(data.reason);
}

export function eventHref(type: string, data: Record<string, unknown>) {
  const email = text(data.email_id);
  if (type === 'email.received' && email) return `/inbound/${email}`;
  if (type.startsWith('email.') && email) return `/emails/${email}`;
  const id = text(data.id);
  if (type.startsWith('broadcast.') && id) return `/broadcasts/${id}`;
  if (type.startsWith('domain.') && !type.endsWith('.deleted') && id) return `/domains/${id}`;
  return undefined;
}
