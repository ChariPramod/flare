export function formatBytes(bytes: number) {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 999_500) return `${Math.round(bytes / 1000)} KB`;
  return `${(bytes / 1_000_000).toFixed(1).replace(/\.0$/, '')} MB`;
}

export function fileProblem(
  file: { name: string; size: number },
  { extensions, maxBytes }: { extensions: string[]; maxBytes: number },
) {
  const name = file.name.toLowerCase();
  if (!extensions.some((extension) => name.endsWith(extension.toLowerCase()))) {
    return `${file.name} is not a ${extensions.map((extension) => extension.slice(1).toUpperCase()).join(' or ')} file`;
  }
  if (!file.size) return `${file.name} is empty`;
  if (file.size > maxBytes) {
    return `${file.name} is ${formatBytes(file.size)}. The limit is ${formatBytes(maxBytes)}`;
  }
  return null;
}

export function formatSent(sent: number, total: number) {
  const whole = formatBytes(total);
  const part = formatBytes(sent);
  const [size, unit] = part.split(' ');
  return whole.endsWith(` ${unit}`) ? `${size} of ${whole}` : `${part} of ${whole}`;
}
