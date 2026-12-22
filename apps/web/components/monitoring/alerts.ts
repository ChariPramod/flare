import { plural } from '../side-panel/sections/numbers';

export type Alert = {
  id: string;
  kind: string;
  message: string;
  rule_id: string | null;
  resource_id?: string | null;
  details?: { window_minutes?: number } | null;
  created_at: string;
  resolved_at: string | null;
};
export type Unit = 'percent' | 'seconds' | 'count';
export type Rule = {
  id: string;
  name: string;
  metric: string;
  threshold: number;
  window_minutes: number;
  minimum_sent: number;
  emails: string[];
  enabled: boolean;
  last_value: number | null;
  evaluated_at: string | null;
  unit: Unit;
};
export type RuleTest = {
  unit: Unit;
  alert_count: number;
  alerts: { triggered_at: string; resolved_at: string | null; highest_value: number }[];
  highest_value: number | null;
  highest_at: string | null;
  note: string | null;
};
export type Measure = {
  label: string;
  hint: string;
  unit: Unit;
  threshold: number;
  window?: number;
  rate?: boolean;
};

export const measures: Record<string, Measure> = {
  bounce_rate: {
    label: 'Bounce rate',
    hint: 'Share of emails that receiving servers refused. Keep it under 2%.',
    unit: 'percent',
    threshold: 4,
    window: 60,
    rate: true,
  },
  complaint_rate: {
    label: 'Spam complaint rate',
    hint: 'Share of delivered emails marked as spam. Keep it under 0.1%.',
    unit: 'percent',
    threshold: 0.1,
    window: 1440,
    rate: true,
  },
  delivery_latency: {
    label: 'Delivery time',
    hint: 'Time in which 95% of emails were accepted by the receiving server.',
    unit: 'seconds',
    threshold: 300,
    window: 60,
  },
  queue_depth: {
    label: 'Emails waiting',
    hint: 'Emails that are due but not sent yet.',
    unit: 'count',
    threshold: 1000,
  },
  webhook_failures: {
    label: 'Failed webhook attempts',
    hint: 'Attempts your endpoints did not accept.',
    unit: 'count',
    threshold: 10,
    window: 60,
  },
  quota_usage: {
    label: 'Daily limit used',
    hint: 'Share of your daily sending limit that is already used.',
    unit: 'percent',
    threshold: 80,
  },
};

export const withoutRule = (rules: Pick<Rule, 'metric'>[]) =>
  Object.keys(measures).filter((metric) => !rules.some((rule) => rule.metric === metric));

export function readyRule(metric: string) {
  const { threshold, window, rate, unit } = measures[metric]!;
  return {
    metric,
    unit,
    threshold,
    window_minutes: window ?? 0,
    minimum_sent: rate ? 100 : 0,
  };
}

export const units = { percent: '%', seconds: ' seconds', count: '' };
export const amount = (value: number, unit: Unit) =>
  `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}${units[unit]}`;
const spell = (value: number) =>
  value % 60 ? `${value} minutes` : value === 60 ? 'hour' : `${value / 60} hours`;

export function ruleText({
  metric,
  threshold,
  unit,
  window_minutes,
}: Pick<Rule, 'metric' | 'threshold' | 'unit' | 'window_minutes'>) {
  const measure = measures[metric];
  return `${measure?.label ?? metric} reaches ${amount(threshold, unit)}${
    measure?.window ? ` over the last ${spell(window_minutes)}` : ''
  }`;
}

const noisyFrom = 7;
export function testVerdict({ alert_count, highest_value, unit }: RuleTest) {
  if (highest_value === null)
    return {
      tone: 'neutral',
      text: 'There was not enough email in the last 7 days to judge this rule.',
    } as const;
  if (!alert_count)
    return {
      tone: 'sage',
      text: `Quiet. It would not have alerted, the value reached ${amount(highest_value, unit)} at most.`,
    } as const;
  const times = `It would have alerted ${alert_count === 1 ? 'once' : `${alert_count.toLocaleString('en-US')} times`}`;
  return alert_count > noisyFrom
    ? ({
        tone: 'amber',
        text: `Noisy. ${times}, more than once a day. A higher limit makes it quieter.`,
      } as const)
    : ({
        tone: 'blue',
        text: `${times}. The value reached ${amount(highest_value, unit)}.`,
      } as const);
}

export function alertName(alert: Alert, rules: Rule[] = []) {
  const words = alert.kind.replaceAll(/[._-]/g, ' ');
  return (
    rules.find(({ id }) => id === alert.rule_id)?.name ??
    measures[alert.kind]?.label ??
    words.charAt(0).toUpperCase() + words.slice(1)
  );
}

export function openFor({ created_at, resolved_at }: Pick<Alert, 'created_at' | 'resolved_at'>) {
  if (!resolved_at) return '';
  const minutes = Math.max(1, Math.round((Date.parse(resolved_at) - Date.parse(created_at)) / 6e4));
  if (minutes < 90) return plural(minutes, 'minute');
  if (minutes < 2880) return plural(Math.round(minutes / 60), 'hour');
  return plural(Math.round(minutes / 1440), 'day');
}
