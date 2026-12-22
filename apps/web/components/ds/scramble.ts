const letters = 'abcdefghijkmnpqrstuvwxyz23456789';

export function maskOf(secret: string, prefix: string) {
  return prefix + '•'.repeat(secret.length - prefix.length);
}

export function scrambleAt(
  secret: string,
  prefix: string,
  progress: number,
  random: () => number = Math.random,
) {
  const hidden = secret.slice(prefix.length);
  const settled = Math.floor(hidden.length * Math.min(Math.max(progress, 0), 1));
  const noise = Array.from(
    { length: hidden.length - settled },
    () => letters[Math.floor(random() * letters.length)],
  ).join('');
  return prefix + hidden.slice(0, settled) + noise;
}
