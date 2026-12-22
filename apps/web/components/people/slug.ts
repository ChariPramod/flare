export const slugOf = (name: string) =>
  name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^[^a-z]+|-+$/g, '')
    .slice(0, 100);

export const slugProblem = (value: string) =>
  /^[a-z][a-z0-9_-]{1,99}$/.test(value)
    ? undefined
    : 'Use 2 to 100 lowercase letters, numbers, dashes or underscores, and start with a letter.';
