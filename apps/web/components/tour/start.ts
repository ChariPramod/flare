export type TourRequest = 'welcome' | 'page' | 'resume';

export const tourRequested = 'flare:tour';

export function startTour(request: TourRequest = 'welcome') {
  window.dispatchEvent(new CustomEvent<TourRequest>(tourRequested, { detail: request }));
}
