'use client';

import { useState } from 'react';
import { Badge, StatusPill } from '../../../components/ds/badge';
import { Button } from '../../../components/ds/button';
import {
  Card,
  CardHeader,
  Tray,
  TrayCards,
  TrayFooter,
  TrayHeader,
} from '../../../components/ds/card';
import {
  BarChart,
  DonutChart,
  FunnelChart,
  Gauge,
  HeatGrid,
  LineChart,
  Sparkline,
  rates,
} from '../../../components/ds/chart';
import { MetricCard } from '../../../components/ds/metric-card';
import { formatNumber } from '../../../components/ds/motion';
import { RankedBars } from '../../../components/ds/ranked-bars';
import { StatTile } from '../../../components/ds/stat-tile';
import { Specimen } from '../specimen';
import * as data from './charts-data';
import styles from './charts.module.css';

const { days, dayTitles } = data;
const total = data.sumOf(data.sent);
const themes = ['dark', 'light'] as const;
const linesMotion =
  'uncover left to right 600ms ease-out · fill in over the last 300ms · once, on first view';

function Results() {
  return (
    <div className={styles.stack}>
      <Tray>
        <TrayHeader
          title="October product update"
          description="Sent to Newsletter on Oct 21, 2026 at 10:02"
          action={<StatusPill tone="sage">Sent</StatusPill>}
        />
        <TrayCards>
          <StatTile
            label="Delivered"
            value={8198}
            change={0.2}
            note="99.5% of 8,240 sent"
            values={data.delivered.slice(-14)}
            titles={dayTitles.slice(-14)}
          />
          <StatTile
            label="Opened"
            value={3724}
            change={4.1}
            note="45.2% of sent"
            values={data.firstOpens}
            titles={data.campaignTitles}
          />
          <StatTile
            label="Clicked"
            value={1013}
            change={-0.8}
            note="12.3% of sent"
            values={data.firstClicks}
            titles={data.campaignTitles}
          />
          <StatTile
            label="Unsubscribe rate"
            value={0.2}
            decimals={1}
            unit="%"
            change={-12.5}
            goodWhen="down"
            note="16 people, fewer is better"
            values={[0.4, 0.4, 0.3, 0.4, 0.3, 0.3, 0.2, 0.3, 0.2, 0.2]}
            titles={dayTitles.slice(-10)}
          />
        </TrayCards>
        <TrayFooter>
          <span>Compared with your last 10 campaigns</span>
        </TrayFooter>
      </Tray>
      <div className={styles.results}>
        <Card className={styles.wide}>
          <LineChart
            area
            name="Opened"
            value="3,724"
            summary="people in the first 24 hours"
            labels={data.campaignLabels}
            titles={data.campaignTitles}
            pointName="Time"
            series={[
              { key: 'opened', name: 'Opened', values: data.running(data.firstOpens) },
              {
                key: 'clicked',
                name: 'Clicked',
                color: 'ink',
                values: data.running(data.firstClicks),
              },
            ]}
          />
        </Card>
        <Card>
          <FunnelChart
            name="From sent to clicked"
            summary="45 of every 100 people opened it, 12 clicked."
            steps={data.steps}
          />
        </Card>
        <Card>
          <CardHeader title="Top links" description="1,013 clicks on five links" />
          <RankedBars label="Top links by clicks" items={data.links} />
        </Card>
      </div>
    </div>
  );
}

function SentPerDay({ theme }: { theme: string }) {
  return (
    <BarChart
      name="Emails per day"
      value={formatNumber(total)}
      summary="in 30 days"
      aside={<Badge>Oct 12 to Nov 10</Badge>}
      highlight={23}
      labels={days}
      titles={dayTitles}
      series={[{ key: `sent-${theme}`, name: 'Sent', values: data.sent }]}
    />
  );
}

const ranges = [
  ['This month', data.sent],
  ['Last month', data.before],
  [
    'A quiet month',
    data.sent.map((value, index) => Math.round(value * (0.2 + (index % 5) * 0.06))),
  ],
] as const;

function NewData() {
  const [chosen, setChosen] = useState(0);
  const values = [...ranges[chosen]![1]];
  return (
    <div className={styles.stack}>
      <div className={styles.controls}>
        {ranges.map(([name], index) => (
          <Button
            key={name}
            size="sm"
            variant={index === chosen ? 'primary' : 'outline'}
            aria-pressed={index === chosen}
            onClick={() => setChosen(index)}
          >
            {name}
          </Button>
        ))}
      </div>
      <div className={styles.grid}>
        <Card>
          <BarChart
            name="Bars"
            summary="Each bar moves from the height it has."
            height={160}
            labels={days}
            titles={dayTitles}
            series={[{ key: 'sent', name: 'Sent', values }]}
          />
        </Card>
        <Card>
          <LineChart
            area
            name="Area"
            summary="The line bends into its new shape."
            height={160}
            labels={days}
            titles={dayTitles}
            series={[{ key: 'sent', name: 'Sent', values }]}
          />
        </Card>
      </div>
    </div>
  );
}

const lists = [
  { key: 'newsletter', name: 'Newsletter', value: 8240, color: 'sage' as const },
  { key: 'customers', name: 'Customers', value: 3120, color: 'ink' as const },
  { key: 'beta', name: 'Beta testers', value: 412, color: 'quiet' as const },
];

export default function Charts() {
  return (
    <>
      <Specimen
        title="In use"
        description="The results of one campaign: four tiles, one wide chart, the funnel and the links people clicked."
        layout="block"
        replay
        motion="numbers count 700ms ease-out · chips fade in after 300ms · lines uncover · bars grow with snap"
      >
        <Results />
      </Specimen>
      <Specimen
        title="Stat tile"
        description="Move over the small line: the number and the chip show that day. Leave, and the total comes back."
        layout="block"
        replay
        motion="count 700ms ease-out · line 700ms · chip after 300ms · digits roll 260ms ease-out"
      >
        <Tray>
          <TrayCards>
            <StatTile
              label="Emails sent"
              value={total}
              change={12.4}
              note="Last 30 days"
              values={data.sent}
              titles={dayTitles}
            />
            <StatTile
              label="Open rate"
              value={45.2}
              decimals={1}
              unit="%"
              change={4.1}
              note="Average 41.1%"
              values={data.openRate}
              titles={dayTitles}
            />
            <StatTile
              label="Bounced"
              value={data.sumOf(data.bounced)}
              change={18.2}
              goodWhen="down"
              note="Last 30 days, fewer is better"
              values={data.bounced}
              titles={dayTitles}
            />
            <StatTile
              label="Contacts"
              value={11772}
              change={0}
              note="Across three lists"
              values={data.contacts}
              titles={dayTitles}
            />
          </TrayCards>
        </Tray>
      </Specimen>
      <Specimen
        title="Bars"
        description="Counts per day. Bars start at zero, and one amber bar may point at the best day."
        layout="block"
        replay
        motion="grow from the baseline with snap 380ms · min(40ms, 320ms / count) apart · hover: the rest at 30% at once"
      >
        <div className={styles.pair}>
          {themes.map((theme) => (
            <div key={theme} data-theme={theme}>
              <Card>
                <SentPerDay theme={theme} />
              </Card>
            </div>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Bars with totals"
        description="When there is room, each bar carries its total. The total appears once its bar has landed."
        layout="block"
        replay
        motion="total fades in 150ms when its bar has landed"
      >
        <div className={styles.grid}>
          <Card>
            <BarChart
              totals
              name="Last seven days"
              summary="Emails sent per day."
              height={180}
              labels={data.weekdays}
              titles={dayTitles.slice(-7)}
              series={[{ key: 'sent', name: 'Sent', values: data.sent.slice(-7) }]}
            />
          </Card>
          <Card>
            <BarChart
              name="Emails per hour"
              value="1,204"
              summary="sent today"
              height={160}
              aside={
                <StatusPill tone="sage" live>
                  Healthy
                </StatusPill>
              }
              pointName="Hour"
              highlight={14}
              labels={data.hours}
              titles={data.hourTitles}
              series={[{ key: 'sent', name: 'Sent', values: data.perHour }]}
            />
          </Card>
        </div>
      </Specimen>
      <Specimen
        title="Stacked bars"
        description="What happened to each day's emails. Press a name to hide it: the pieces above fall into place."
        layout="block"
        replay
        motion="grow with snap 380ms · hide a series: snap 380ms · small pieces are at least 2px"
      >
        <Card>
          <BarChart
            name="Delivered"
            value="97.6%"
            summary="of all emails in 30 days"
            labels={days}
            titles={dayTitles}
            series={[
              {
                key: 'delivered',
                name: 'Delivered',
                values: data.delivered,
                total: formatNumber(data.sumOf(data.delivered)),
              },
              {
                key: 'bounced',
                name: 'Bounced',
                color: 'amber',
                values: data.bounced,
                total: formatNumber(data.sumOf(data.bounced)),
              },
              {
                key: 'failed',
                name: 'Failed',
                color: 'red',
                values: data.failed,
                total: formatNumber(data.sumOf(data.failed)),
              },
            ]}
          />
        </Card>
      </Specimen>
      <Specimen
        title="Lines"
        description="Rates over time. Use the arrow keys: left and right move by day, up and down pick a line, Enter pins it."
        layout="block"
        replay
        motion={linesMotion}
      >
        <div className={styles.pair}>
          {themes.map((theme) => (
            <div key={theme} data-theme={theme}>
              <Card>
                <LineChart
                  name="Open and click rate"
                  summary="Opens rose from 41.2% to 45.2% in 30 days."
                  numbers={rates}
                  labels={days}
                  titles={dayTitles}
                  series={[
                    { key: 'open', name: 'Opened', values: data.openRate },
                    { key: 'click', name: 'Clicked', color: 'ink', values: data.clickRate },
                  ]}
                />
              </Card>
            </div>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Area"
        description="One count over time, with the period before as a quiet dotted line."
        layout="block"
        replay
        motion={linesMotion}
      >
        <Card>
          <LineChart
            area
            name="Emails sent"
            value={formatNumber(total)}
            summary="in 30 days"
            labels={days}
            titles={dayTitles}
            series={[
              { key: 'now', name: 'This month', values: data.sent },
              {
                key: 'before',
                name: 'Month before',
                color: 'quiet',
                dashed: true,
                values: data.before,
              },
            ]}
          />
        </Card>
      </Specimen>
      <Specimen
        title="New data"
        description="Switch the period, even half way through: the chart moves from the shape it has now."
        layout="block"
        motion="snap 380ms from the current shape · never from zero"
      >
        <NewData />
      </Specimen>
      <Specimen
        title="Sparkline"
        description="A shape without numbers, for tables and rows."
        layout="block"
        replay
        motion="uncover left to right 700ms ease-out"
      >
        <div className={styles.sparks}>
          <div>
            <Sparkline label="Open rate, rising" values={data.openRate} />
            Good
          </div>
          <div>
            <Sparkline label="Bounce rate, rising" color="red" values={data.bounced} />
            Needs a look
          </div>
          <div>
            <Sparkline label="Contacts, rising" color="ink" area={false} values={data.contacts} />
            Line only
          </div>
        </div>
      </Specimen>
      <Specimen
        title="Donut and gauge"
        description="Parts of a whole, and one rate against its limit. Point at a slice or a row: the middle names it."
        layout="block"
        replay
        motion="sweep 700ms ease-out · the number counts with it"
      >
        <div className={styles.shares}>
          <Card>
            <DonutChart
              name="Contacts by list"
              summary="Seven in ten are on the newsletter."
              unit="contacts"
              slices={lists}
            />
          </Card>
          <Card className={styles.health}>
            <CardHeader title="Health" description="Today's rates against their limits." />
            <div className={styles.gauges}>
              <Gauge name="Bounce rate" value={0.4} limit={2} />
              <Gauge name="Complaint rate" value={0.07} limit={0.1} decimals={2} />
              <Gauge name="Failed calls" value={6.4} limit={5} />
            </div>
          </Card>
        </div>
      </Specimen>
      <Specimen
        title="Heat grid"
        description="When emails go out. Five steps of one colour, from quiet to busy."
        layout="block"
        replay
        motion="columns fade in 200ms · 12ms apart"
      >
        <div className={styles.stack}>
          <div className={styles.grid}>
            <Card>
              <HeatGrid
                name="When emails go out"
                summary="Busiest on Tuesday afternoon."
                unit="Sent"
                corner="Day"
                rows={data.weekdays}
                columns={data.hours}
                ticks={[0, 6, 12, 18, 23].map((column) => ({ column, text: data.hours[column]! }))}
                title={data.weekTitle}
                values={data.week}
              />
            </Card>
            <Card className={styles.small}>
              <HeatGrid
                size="sm"
                name="Pulse"
                value="1,204"
                summary="sent today"
                aside={
                  <StatusPill tone="sage" live>
                    Live
                  </StatusPill>
                }
                unit="Sent"
                corner="Day"
                rows={data.weekdays}
                columns={data.hours}
                ticks={[0, 6, 12, 18, 23].map((column) => ({ column, text: data.hours[column]! }))}
                title={data.weekTitle}
                values={data.week}
              />
            </Card>
          </div>
          <Card>
            <HeatGrid
              size="lg"
              name="Busiest hours"
              summary="The large size fills a wide card."
              unit="Sent"
              corner="Day"
              rows={data.weekdays}
              columns={data.hours}
              ticks={[0, 6, 12, 18, 23].map((column) => ({ column, text: data.hours[column]! }))}
              title={data.weekTitle}
              values={data.week}
            />
          </Card>
          <Card>
            <HeatGrid
              name="Forty weeks of sending"
              summary="One square per day. A narrow screen shows the latest weeks."
              unit="Sent"
              corner="Day"
              rows={data.weekdays}
              columns={data.yearColumns}
              ticks={data.yearTicks}
              title={data.yearTitle}
              values={data.year}
            />
          </Card>
        </div>
      </Specimen>
      <Specimen
        title="Funnel"
        description="From sent to clicked. The pill is the share of everything sent; below, the share of the step before."
        layout="block"
        replay
        motion="uncover left to right 600ms ease-out · labels follow 100ms apart · hover: the rest at 40%"
      >
        <div className={styles.pair}>
          {themes.map((theme) => (
            <div key={theme} data-theme={theme}>
              <Card>
                <FunnelChart
                  name="From sent to clicked"
                  summary="45 of every 100 people opened it, 12 clicked."
                  steps={data.steps}
                />
              </Card>
            </div>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Ranked bars"
        description="What comes first. Only the first bar is sage; pointing at a row adds its share."
        layout="block"
        replay
        motion="bars grow with snap 380ms · 40ms apart"
      >
        <div className={styles.results}>
          <Card>
            <CardHeader title="Top links" description="1,013 clicks on five links" />
            <RankedBars label="Top links by clicks" items={data.links} />
          </Card>
          <Card>
            <CardHeader title="Largest lists" description="Subscribed contacts" />
            <RankedBars
              label="Largest lists"
              items={[
                { name: 'Newsletter', value: 8240 },
                { name: 'Opened in 30 days', value: 4906 },
                { name: 'Customers', value: 3120 },
                { name: 'Beta testers', value: 412 },
                { name: 'New this month', value: 318 },
              ]}
            />
          </Card>
        </div>
      </Specimen>
      <Specimen
        title="Metric card"
        description="One thing to watch: its number, how near it is to a limit, and three small figures."
        layout="block"
        replay
        motion="count 700ms ease-out · line 700ms ease-out"
      >
        <div className={styles.grid}>
          <MetricCard
            label="mail.northwind.example"
            status={{ tone: 'neutral', text: 'Normal' }}
            value={1204}
            unit="emails today"
            share={0.24}
            note="24% of the daily limit"
            limit="5,000"
            figures={[
              { label: 'Delivered', value: '99.5%' },
              { label: 'Opened', value: '45.2%' },
              { label: 'Bounced', value: '0.4%' },
            ]}
          />
          <MetricCard
            label="news.northwind.example"
            status={{ tone: 'amber', text: 'Near limit' }}
            value={4300}
            unit="emails today"
            share={0.86}
            note="86% of the daily limit"
            limit="5,000"
            figures={[
              { label: 'Delivered', value: '98.1%' },
              { label: 'Opened', value: '38.6%' },
              { label: 'Bounced', value: '1.9%', tone: 'amber' },
            ]}
          />
          <MetricCard
            label="Order webhooks"
            status={{ tone: 'red', text: 'Failing' }}
            value={36}
            unit="% answered"
            share={0.36}
            note="432 of 1,200 calls"
            limit="last hour"
            figures={[
              { label: 'Retries', value: '768', tone: 'red' },
              { label: 'Slowest', value: '9.4s' },
              { label: 'Last OK', value: '14:32' },
            ]}
          />
        </div>
      </Specimen>
      <Specimen
        title="Empty and loading"
        description="Both keep the size of the chart they stand in for. Loading shows only after a short wait."
        layout="block"
        motion="loading appears after 300ms · stays at least 500ms · highlight every 1.6s"
      >
        <div className={styles.grid}>
          <Card>
            <LineChart
              name="Emails sent"
              summary="Last 30 days"
              height={180}
              labels={[]}
              series={[{ key: 'sent', name: 'Sent', values: [] }]}
              empty="No emails yet. Send a campaign to see it here."
            />
          </Card>
          <Card>
            <BarChart
              loading
              name="Emails sent"
              summary="Last 30 days"
              height={180}
              labels={[]}
              series={[{ key: 'sent', name: 'Sent', values: [] }]}
            />
          </Card>
        </div>
      </Specimen>
    </>
  );
}
