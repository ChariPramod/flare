import { formatDay, formatShortDay } from '../../../components/ds/chart/format';

const start = Date.UTC(2026, 9, 12);
const dayLength = 86_400_000;
const dates = Array.from({ length: 30 }, (_, index) => new Date(start + index * dayLength));
export const days = dates.map(formatShortDay);
export const dayTitles = dates.map(formatDay);

export const sent = [
  1120, 1340, 1286, 1490, 1214, 412, 366, 1388, 1562, 1720, 1604, 1296, 486, 430, 1420, 1610, 1884,
  1702, 1388, 520, 474, 1508, 1722, 1936, 1810, 1466, 562, 498, 1644, 1204,
];
export const bounced = sent.map((value, index) =>
  Math.round(value * (index === 16 ? 0.052 : 0.012 + (index % 4) * 0.004)),
);
export const failed = sent.map((value, index) =>
  Math.round(value * (index === 16 ? 0.021 : (index % 3) * 0.004)),
);
export const delivered = sent.map((value, index) => value - bounced[index]! - failed[index]!);
export const before = sent.map((value, index) =>
  Math.round(value * (0.82 + 0.1 * Math.sin(index * 1.7))),
);
export const openRate = [
  41.2, 42.6, 42.1, 43.8, 43.0, 38.4, 37.1, 41.9, 44.2, 45.0, 44.1, 43.2, 39.0, 38.2, 42.8, 44.9,
  46.3, 45.1, 44.0, 39.6, 38.8, 43.9, 45.8, 47.1, 46.0, 45.2, 40.4, 39.5, 45.7, 45.2,
];
export const clickRate = openRate.map((value, index) =>
  Number((value * (0.25 + 0.03 * Math.sin(index * 0.9))).toFixed(1)),
);
const growth = [
  18, 22, 31, 27, 14, 6, 5, 24, 38, 41, 29, 22, 8, 7, 26, 44, 63, 48, 30, 11, 9, 33, 46, 52, 37, 28,
  12, 10, 41, 34,
];
export const contacts = growth.map((_, index) =>
  growth.slice(0, index + 1).reduce((sum, value) => sum + value, 10_956),
);

export const hours = Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, '0'));
export const hourTitles = hours.map(
  (hour, index) => `${hour}:00 to ${String((index + 1) % 24).padStart(2, '0')}:00`,
);
export const perHour = [
  14, 9, 7, 5, 6, 10, 22, 41, 66, 90, 104, 92, 75, 86, 113, 104, 87, 72, 61, 52, 44, 36, 31, 24,
];
export const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const weekdayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const weight = [0.86, 1, 0.94, 0.98, 0.72, 0.24, 0.2];
const noise = (seed: number) => {
  const value = Math.sin(seed * 12.9898) * 43758.5453;
  return value - Math.floor(value);
};
export const week = weight.map((share, day) =>
  perHour.map((value, hour) =>
    Math.round(value * share * 16 * (0.72 + 0.5 * noise(day * 24 + hour + 1))),
  ),
);
export const weekTitle = (row: number, column: number) =>
  `${weekdayNames[row]}, ${hours[column]}:00`;

const weeks = 40;
const firstMonday = Date.UTC(2026, 1, 9);
const yearDates = Array.from({ length: weeks }, (_, index) => firstMonday + index * 7 * dayLength);
export const yearColumns = yearDates.map((at) => formatShortDay(new Date(at)));
export const year = weight.map((share, row) =>
  yearDates.map((_, column) => {
    if (column === weeks - 1 && row > 1) return null;
    const quiet = noise(row * 41 + column * 7) < 0.18;
    return quiet
      ? 0
      : Math.round(share * (600 + column * 34) * (0.5 + noise(row + column * 11 + 3)));
  }),
);
export const yearTitle = (row: number, column: number) =>
  formatDay(new Date(yearDates[column]! + row * dayLength));
export const yearTicks = yearDates.flatMap((at, column) => {
  const month = new Date(at).getUTCMonth();
  const previous = column ? new Date(yearDates[column - 1]!).getUTCMonth() : month;
  return month === previous ? [] : [{ column, text: formatShortDay(new Date(at)).split(' ')[0]! }];
});

export const steps = [
  { name: 'Sent', value: 8240 },
  { name: 'Delivered', value: 8198 },
  { name: 'Opened', value: 3724 },
  { name: 'Clicked', value: 1013 },
];
export const links = [
  { name: 'northwind.example/autumn-sale', value: 412 },
  { name: 'northwind.example/webinar', value: 268 },
  { name: 'northwind.example/whats-new', value: 187 },
  { name: 'northwind.example/holiday-hours', value: 96 },
  { name: 'northwind.example/preferences', value: 50 },
];

const campaignHours = Array.from({ length: 24 }, (_, index) => (10 + index) % 24);
export const campaignLabels = campaignHours.map((hour) => `${String(hour).padStart(2, '0')}:00`);
export const campaignTitles = campaignHours.map(
  (hour, index) => `Oct ${index < 14 ? 21 : 22}, ${String(hour).padStart(2, '0')}:00`,
);
export const firstOpens = [
  486, 612, 428, 337, 281, 246, 214, 196, 171, 148, 121, 96, 62, 38, 21, 12, 9, 11, 24, 48, 63, 58,
  26, 16,
];
export const firstClicks = [
  142, 171, 118, 92, 78, 69, 61, 54, 47, 40, 32, 24, 15, 9, 5, 3, 2, 3, 7, 12, 14, 9, 4, 2,
];
export const sumOf = (values: number[]) => values.reduce((sum, value) => sum + value, 0);
export const running = (values: number[]) =>
  values.map((_, index) => sumOf(values.slice(0, index + 1)));
