import type { Entries } from '../content-names';

export type Dictionary = { locale: string; current_version: number; entries: Entries };
export type Translated = {
  id: string;
  workflow: string;
  name: string;
  keys: number;
  languages: { locale: string; base: boolean; missing_keys: string[]; updated_at: string }[];
};
export type Rights = { writable: boolean; editable: boolean };

export const about =
  'The words of each workflow in every language you send. A missing text falls back to English (United States).';
export const missingText = (count: number) => (count ? `${count} missing` : 'Complete');
