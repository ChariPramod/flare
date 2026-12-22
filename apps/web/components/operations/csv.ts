type Cell = string | number | null;

const quoted = (cell: Cell) => {
  const text = String(cell ?? '');
  const safe = typeof cell === 'string' && /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

export const csvOf = (header: string[], rows: Cell[][]) =>
  [header, ...rows].map((row) => `${row.map(quoted).join(',')}\r\n`).join('');
