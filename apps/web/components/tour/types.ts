export type TourStep = {
  part?: string;
  target?: string;
  title: string;
  text: string;
  code?: { language: string; code: string };
  action?: { label: string; href: string };
};

export type PageTour = {
  page: string;
  summary: string;
  how: [string, ...string[]];
  focus?: string;
  steps: TourStep[];
  detail?: TourStep[];
};

export type TourStop = TourStep & {
  key: string;
  page: string;
  how?: string[];
  chapter: string;
  deeper?: number;
};
