import type { RichNode } from '../email-builder/design';

export type Upload = { filename: string; content: string; content_type?: string };
export type DraftFile = {
  id: string;
  name: string;
  size: number;
  adding?: boolean;
  upload?: Upload;
};
export type Writing = {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  nodes: RichNode[];
};
type Kept = { id: string; writing: Writing };

const unsaved = new Map<string, Kept>();
const forwarded = new Map<string, DraftFile[]>();
const saving = new Map<string, Promise<unknown>>();

export const draftStore = {
  keep: (place: string, kept: Kept) => void unsaved.set(place, kept),
  drop: (place: string) => void unsaved.delete(place),
  read: (place: string) => unsaved.get(place),
  settle: (place: string) => saving.get(place)?.catch(() => undefined),
  queue<T>(place: string, work: () => Promise<T>) {
    const next = Promise.resolve(saving.get(place)?.catch(() => undefined)).then(work);
    saving.set(place, next);
    const clean = () => {
      if (saving.get(place) === next) saving.delete(place);
    };
    next.then(clean, clean);
    return next;
  },
  forwardFiles: (place: string) => forwarded.get(place) ?? [],
  keepForwardFiles: (place: string, files: DraftFile[]) => void forwarded.set(place, files),
  forget(place: string) {
    unsaved.delete(place);
    forwarded.delete(place);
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
    if (writing) localStorage.setItem(forwardKey(email), JSON.stringify(writing));
    else localStorage.removeItem(forwardKey(email));
  } catch {
    return;
  }
}
