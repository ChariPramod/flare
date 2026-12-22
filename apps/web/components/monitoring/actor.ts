export type Actor = {
  type: 'person' | 'api_key' | 'automation' | 'system';
  id: string | null;
  name: string | null;
};
const kinds = {
  person: ['', 'Someone who left'],
  api_key: ['API key ', 'A deleted API key'],
  automation: ['Automation ', 'A deleted automation'],
  system: ['', 'Flare'],
} as const;

export function actorText(actor: Actor | null | undefined) {
  if (!actor) return undefined;
  const [kind, gone] = kinds[actor.type];
  return actor.name ? `${kind}${actor.name}` : gone;
}

export const actorHref = (actor: Actor | null) =>
  actor?.type === 'automation' && actor.id ? `/automations/${actor.id}` : undefined;

export const isFlare = (actor: Actor | null | undefined) =>
  actor?.type === 'system' && actorText(actor) === 'Flare';
