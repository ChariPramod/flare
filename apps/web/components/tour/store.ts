import type { WorkspaceView } from '../navigation';

export type TourMemory = {
  seen?: true;
  finished?: WorkspaceView[];
  paused?: { view: WorkspaceView; page: string };
};

export const tourKey = (userId: string) => `flare-tour:${userId}`;

export function readTour(userId: string): TourMemory {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(tourKey(userId)) ?? '{}');
    return value && typeof value === 'object' ? (value as TourMemory) : {};
  } catch {
    return {};
  }
}

export function writeTour(userId: string, change: TourMemory) {
  try {
    localStorage.setItem(tourKey(userId), JSON.stringify({ ...readTour(userId), ...change }));
  } catch {
    return;
  }
}

export function pageOf(href: string) {
  return href.split(/[/?#]/)[1] ?? '';
}
