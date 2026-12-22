import type { RichNode } from '../email-builder/design';

export type DraftFile = {
  id: string;
  name: string;
  size: number;
  type: string;
  content?: string;
};
export type Writing = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  nodes: RichNode[];
  files: DraftFile[];
};
type Kept = { id: string; writing: Writing };

const unsaved = new Map<string, Kept>();
const contents = new Map<string, DraftFile[]>();
const saving = new Map<string, Promise<unknown>>();

export const draftStore = {
  keep: (place: string, kept: Kept) => void unsaved.set(place, kept),
  drop: (place: string) => void unsaved.delete(place),
  read: (place: string) => unsaved.get(place),
  settle: (place: string) => saving.get(place)?.catch(() => undefined),
  queue(place: string, work: () => Promise<unknown>) {
    const next = Promise.resolve(saving.get(place)?.catch(() => undefined)).then(work);
    saving.set(place, next);
    const clean = () => {
      if (saving.get(place) === next) saving.delete(place);
    };
    next.then(clean, clean);
    return next;
  },
  files: (id: string) => contents.get(id),
  keepFiles: (id: string, files: DraftFile[]) => void contents.set(id, files),
  forget(place: string, id: string) {
    unsaved.delete(place);
    contents.delete(id);
  },
};

const forwardKey = (email: string) => `flare-forward:${email}`;

export function savedForward(email: string): Partial<Writing> | undefined {
  try {
    return JSON.parse(localStorage.getItem(forwardKey(email)) ?? 'null') ?? undefined;
  } catch {
    return undefined;
  }
}

export function saveForward(email: string, writing?: Writing) {
  try {
    if (writing) localStorage.setItem(forwardKey(email), JSON.stringify({ ...writing, files: [] }));
    else localStorage.removeItem(forwardKey(email));
  } catch {
    return;
  }
}
