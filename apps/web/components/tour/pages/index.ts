import type { PageTour } from '../types';
import { campaignTours } from './campaigns';
import { emailTours } from './email';
import { notificationTours } from './notifications';
import { operationsTours } from './operations';
import { settingsTours } from './settings';

export const pageTours = new Map<string, PageTour>(
  [...campaignTours, ...emailTours, ...notificationTours, ...operationsTours, ...settingsTours].map(
    (tour) => [tour.page, tour],
  ),
);
