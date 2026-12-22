export function foldActions<T extends { danger?: boolean }>(actions: T[], room: number) {
  if (actions.length <= room) return { shown: actions, folded: [] };
  const safe = actions.filter((action) => !action.danger).slice(0, room - 1);
  return { shown: safe, folded: actions.filter((action) => !safe.includes(action)) };
}
