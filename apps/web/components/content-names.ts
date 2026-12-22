export const isLocale = (text: string) => /^[a-z]{2}_[A-Z]{2}$/.test(text);

const languages = new Intl.DisplayNames('en', { type: 'language' });
export const localeName = (locale: string) =>
  isLocale(locale) ? (languages.of(locale.replace('_', '-')) ?? locale) : locale;

const lists = new Intl.ListFormat('en', { type: 'conjunction' });
export function nameList(names: string[], most = 3) {
  const shown = names.slice(0, most);
  const rest = names.length - shown.length;
  return lists.format(rest ? [...shown, `${rest} more`] : shown);
}

export type Entries = Record<string, string>;
export const base = 'en_US';

export function changedEntries(saved: Entries, current: Entries) {
  const keys = new Set([...Object.keys(saved), ...Object.keys(current)]);
  return Object.fromEntries(
    [...keys].flatMap((key) => {
      const text = current[key] || null;
      return text === (saved[key] ?? null) ? [] : [[key, text]];
    }),
  );
}

export function readEntries(text: string): Entries {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('The file needs one JSON object, such as {"greeting": "Hello"}.');
  const wrong = Object.entries(value).find(([, entry]) => typeof entry !== 'string');
  if (wrong) throw new Error(`“${wrong[0]}” is not text. Every value in the file must be text.`);
  return value as Entries;
}
