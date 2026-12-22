'use client';

import { FileUp, Megaphone, Plus } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Tone } from '../../../components/ds/badge';
import { Banner } from '../../../components/ds/banner';
import { Button } from '../../../components/ds/button';
import { useDelayed } from '../../../components/ds/delayed';
import { EmptyState } from '../../../components/ds/empty-state';
import { Magnetic, slowFactor, useSlowMotion } from '../../../components/ds/motion';
import { Progress } from '../../../components/ds/progress';
import {
  Skeleton,
  SkeletonCard,
  SkeletonRow,
  SkeletonSwap,
  SkeletonText,
  SkeletonTile,
} from '../../../components/ds/skeleton';
import { Spinner } from '../../../components/ds/spinner';
import { TextLink } from '../../../components/ds/text-link';
import { ToastCard, Toaster, toast } from '../../../components/ds/toast';
import { Specimen, State } from '../specimen';
import styles from './feedback.module.css';

const nothing = () => undefined;
const after = (length: number, fail = false) =>
  new Promise<void>((resolve, reject) =>
    setTimeout(() => (fail ? reject(new Error('Offline')) : resolve()), length),
  );

function BothThemes({ children }: { children: ReactNode }) {
  return (
    <div className={styles.themes}>
      {(['dark', 'light'] as const).map((theme) => (
        <div key={theme} data-theme={theme} className={styles.theme}>
          {children}
        </div>
      ))}
    </div>
  );
}

const waits = [
  { length: 100, label: '100ms' },
  { length: 400, label: '400ms' },
  { length: 2000, label: '2s' },
];

function useWait() {
  const [loading, setLoading] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const start = (length: number) => {
    clearTimeout(timer.current);
    setLoading(true);
    timer.current = setTimeout(() => setLoading(false), length);
  };
  return { loading, start };
}

function WaitButtons({ start }: { start: (length: number) => void }) {
  return (
    <div className={styles.controls} role="group" aria-label="Try a wait">
      <span>Try a wait of</span>
      {waits.map(({ length, label }) => (
        <Button key={length} size="sm" variant="outline" onClick={() => start(length)}>
          {label}
        </Button>
      ))}
    </div>
  );
}

function Waiting() {
  const { loading, start } = useWait();
  const visible = useDelayed(loading);
  return (
    <div className={styles.stack}>
      <WaitButtons start={start} />
      <div className={styles.waits} data-waiting={visible || undefined}>
        <div className={styles.wait}>
          <span>Spinner</span>
          <div>{visible ? <Spinner size={20} label="Loading domains" /> : <Ready />}</div>
        </div>
        <div className={styles.wait}>
          <span>Skeleton</span>
          <div>
            <SkeletonSwap loading={loading} skeleton={<SkeletonText />} className={styles.fill}>
              <p className={styles.small}>mail.northwind.example</p>
            </SkeletonSwap>
          </div>
        </div>
        <div className={styles.wait}>
          <span>Progress</span>
          <div>{visible ? <Progress size="sm" label="Loading results" /> : <Ready />}</div>
        </div>
      </div>
    </div>
  );
}

function Ready() {
  return <p className={styles.small}>Ready</p>;
}

function MovingProgress() {
  const [value, setValue] = useState(1204);
  return (
    <div className={styles.stack}>
      <div className={styles.measure}>
        <Progress label="Today" value={value} max={5000} size="sm" tone="quota" labelled />
      </div>
      <div className={styles.controls} role="group" aria-label="Emails sent today">
        {[1204, 4120, 4870].map((next) => (
          <Button
            key={next}
            size="sm"
            variant="outline"
            aria-pressed={value === next}
            onClick={() => setValue(next)}
          >
            {next.toLocaleString('en-US')}
          </Button>
        ))}
      </div>
    </div>
  );
}

const banners: { tone: Tone; title: string; text: string; action?: string }[] = [
  { tone: 'neutral', title: 'Holiday hours', text: 'Support answers more slowly until Jan 2.' },
  {
    tone: 'sage',
    title: 'Domain verified',
    text: 'You can now send from mail.northwind.example.',
    action: 'Send a test',
  },
  {
    tone: 'amber',
    title: 'You are close to today’s limit',
    text: '4,120 of 5,000 emails sent.',
    action: 'See plans',
  },
  {
    tone: 'red',
    title: 'Webinar invitation was not sent',
    text: 'Your domain news.northwind.example is not verified.',
    action: 'Verify domain',
  },
  {
    tone: 'blue',
    title: 'Results are still coming in',
    text: 'Most people open an email within 48 hours.',
  },
];

function ToneBanners({ dismissible = false }: { dismissible?: boolean }) {
  return banners.map(({ tone, title, text, action }) => (
    <Banner
      key={tone}
      tone={tone}
      title={title}
      role={dismissible ? undefined : 'group'}
      onDismiss={dismissible ? nothing : undefined}
      action={
        action && (
          <Button size="sm" variant="outline">
            {action}
          </Button>
        )
      }
    >
      {text}
    </Banner>
  ));
}

function PageBanners() {
  return (
    <div className={styles.window}>
      <Banner
        layout="page"
        tone="amber"
        role="group"
        action={
          <Button size="xs" variant="ghost" className={styles.inherit}>
            Go live
          </Button>
        }
      >
        You are in test mode. No email leaves Flare.
      </Banner>
      <div className={styles.page}>
        <strong>Campaigns</strong>
        <Skeleton shape="pill" width={108} height={32} className={styles.still} />
      </div>
    </div>
  );
}

const undo = {
  label: 'Undo',
  onClick: () => toast.success('Campaign restored'),
};

function saveCampaign(length: number, fail = false) {
  return toast.promise(() => after(length, fail), {
    loading: 'Saving Year in review',
    success: { title: 'Year in review saved', description: 'Everyone on your team can see it.' },
    error: {
      title: 'Year in review was not saved',
      description: 'You seem to be offline.',
      action: { label: 'Try again', onClick: () => void saveCampaign(1200) },
    },
  });
}

function ToastButtons() {
  return (
    <div className={styles.groups}>
      <div className={styles.controls} role="group" aria-label="One toast">
        <Button
          variant="outline"
          onClick={() =>
            toast.success('Domain verified', { description: 'mail.northwind.example is ready.' })
          }
        >
          Success
        </Button>
        <Button
          variant="outline"
          onClick={() =>
            toast.error('Test email not sent', { description: 'Check the address and try again.' })
          }
        >
          Error
        </Button>
        <Button variant="outline" onClick={() => toast.info('Leo Brandt joined your team')}>
          Info
        </Button>
        <Button variant="outline" onClick={() => toast('Holiday hours archived', { action: undo })}>
          With Undo
        </Button>
      </div>
      <div className={styles.controls} role="group" aria-label="Toasts that follow work">
        <Button variant="outline" onClick={() => void saveCampaign(2000)}>
          Save, works
        </Button>
        <Button variant="outline" onClick={() => void saveCampaign(2000, true).catch(nothing)}>
          Save, fails
        </Button>
        <Button variant="outline" onClick={() => void saveCampaign(100)}>
          Save, quick
        </Button>
      </div>
      <div className={styles.controls} role="group" aria-label="Several toasts">
        <Button
          variant="outline"
          onClick={() => {
            toast.info('Import started', { description: '3,120 contacts from customers.csv' });
            toast('Holiday hours archived', { action: undo });
            toast.success('Welcome to Northwind scheduled', { description: 'Thu 14:30' });
          }}
        >
          Three at once
        </Button>
        <Button variant="ghost" onClick={() => toast.dismiss()}>
          Clear all
        </Button>
      </div>
    </div>
  );
}

function ToastLooks() {
  return (
    <div className={styles.toasts}>
      <ToastCard
        kind="success"
        title="Domain verified"
        description="mail.northwind.example is ready."
        onClose={nothing}
      />
      <ToastCard
        kind="error"
        title="Year in review was not saved"
        description="You seem to be offline."
        action={{ label: 'Try again', onClick: nothing }}
        onClose={nothing}
      />
      <ToastCard kind="info" title="Leo Brandt joined your team" onClose={nothing} />
      <ToastCard kind="loading" title="Saving Year in review" onClose={nothing} />
      <ToastCard
        title="Holiday hours archived"
        action={{ label: 'Undo', onClick: nothing }}
        onClose={nothing}
      />
    </div>
  );
}

function FirstUse({ magnetic = false }: { magnetic?: boolean }) {
  const button = (
    <Button variant="primary" leading={magnetic ? undefined : <Plus aria-hidden="true" />}>
      <span data-magnetic-label={magnetic ? '' : undefined}>New campaign</span>
    </Button>
  );
  return (
    <EmptyState
      icon={<Megaphone />}
      title="No campaigns yet"
      action={magnetic ? <Magnetic>{button}</Magnetic> : button}
      secondary={<Button variant="ghost">Start from a template</Button>}
    >
      Write your first email and send it to a list.
    </EmptyState>
  );
}

const contacts = [
  { name: 'Leo Brandt', initials: 'LB', list: 'Customers', opened: '62%' },
  { name: 'Ines Duarte', initials: 'ID', list: 'Newsletter', opened: '48%' },
  { name: 'Tom Whitaker', initials: 'TW', list: 'Beta testers', opened: '71%' },
];

function LoadingCard() {
  const { loading, start } = useWait();
  return (
    <div className={styles.stack}>
      <WaitButtons start={start} />
      <SkeletonSwap
        loading={loading}
        label="Loading contacts"
        className={styles.card}
        skeleton={contacts.map(({ name }) => (
          <SkeletonRow key={name} />
        ))}
      >
        <ul className={styles.rows}>
          {contacts.map(({ name, initials, list, opened }) => (
            <li key={name}>
              <span className={styles.initials} aria-hidden="true">
                {initials}
              </span>
              <strong>{name}</strong>
              <span>{list}</span>
              <span className={styles.mono}>{opened}</span>
            </li>
          ))}
        </ul>
      </SkeletonSwap>
    </div>
  );
}

function SaveCard() {
  const [saving, setSaving] = useState(false);
  return (
    <div className={styles.saveCard}>
      <div>
        <strong>Year in review</strong>
        <p>Draft, edited by Maya Okafor</p>
      </div>
      <Button
        variant="primary"
        loading={saving}
        onClick={() => {
          setSaving(true);
          void saveCampaign(1600).finally(() => setSaving(false));
        }}
      >
        Save
      </Button>
    </div>
  );
}

const total = 3120;
function ImportCard() {
  const [done, setDone] = useState<number>();
  const pace = useSlowMotion() ? slowFactor : 1;
  const running = done !== undefined && done < total;
  useEffect(() => {
    if (!running) return;
    const timer = setTimeout(() => setDone(Math.min(total, done + 390)), 320 * pace);
    return () => clearTimeout(timer);
  }, [done, running, pace]);
  return (
    <div className={styles.importCard}>
      {done === total ? (
        <Banner
          tone="sage"
          title="3,120 contacts imported"
          onDismiss={() => setDone(undefined)}
          action={
            <Button size="sm" variant="outline">
              View list
            </Button>
          }
        >
          They are in the list Customers.
        </Banner>
      ) : (
        <div className={styles.importing}>
          <span className={styles.file} aria-hidden="true">
            <FileUp size={18} />
          </span>
          {running ? (
            <Progress label="Importing customers.csv" value={done} max={total} labelled />
          ) : (
            <>
              <div className={styles.fileName}>
                <strong>customers.csv</strong>
                <p>3,120 contacts</p>
              </div>
              <Button variant="outline" onClick={() => setDone(0)}>
                Import
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default function Feedback() {
  return (
    <>
      <Specimen
        title="Spinner"
        description="For a short wait in a small place. It takes the colour of the text around it."
        motion="eight spokes · 800ms linear · opacity 1 to 0.15 · keeps turning under reduced motion"
      >
        {[16, 20, 24].map((size) => (
          <State key={size} label={`${size}`}>
            <Spinner size={size} label={`Loading, size ${size}`} />
          </State>
        ))}
        <State label="In muted text">
          <span className={styles.inline}>
            <Spinner size={14} label={null} />
            Checking your domain
          </span>
        </State>
        <State label="In a button">
          <Button variant="primary" loading>
            Send test
          </Button>
        </State>
      </Specimen>

      <Specimen
        title="Loading never flashes"
        description="A loader waits 300ms before it shows, then stays for at least 500ms. Try all three waits."
        motion="100ms: nothing shows · 400ms: shows from 300 to 800ms · 2s: shows from 300ms to 2s"
        layout="block"
      >
        <Waiting />
      </Specimen>

      <Specimen
        title="Progress"
        description="How much is done, or that something is moving when the end is not known."
        motion="fill: scaleX in 260ms ease-panel · unknown length: -100% to 300% in 1.4s ease-in-out"
        layout="block"
      >
        <div className={`${styles.stack} ${styles.roomy}`}>
          <div className={styles.bars}>
            <Progress label="Default" value={64} unit="percent" labelled />
            <Progress label="Small" size="sm" value={64} unit="percent" labelled />
            <Progress label="Not started" value={0} unit="percent" labelled />
            <Progress label="Import finished" value={8240} max={8240} labelled />
            <Progress label="Preparing" labelled />
            <Progress label="Preparing, small" size="sm" labelled />
          </div>
          <MovingProgress />
          <BothThemes>
            <Progress label="Today" value={1204} max={5000} tone="quota" labelled />
            <Progress label="From 80%" value={4120} max={5000} tone="quota" labelled />
            <Progress label="From 95%" value={4870} max={5000} tone="quota" labelled />
            <Progress label="Any task" value={64} unit="percent" labelled />
          </BothThemes>
        </div>
      </Specimen>

      <Specimen
        title="Skeleton"
        description="Holds the exact place of what is on its way."
        motion="highlight: 1.6s linear · to the content: 200ms ease-soft"
        layout="block"
      >
        <BothThemes>
          <div className={styles.surface}>
            <SkeletonText lines={3} />
          </div>
          <SkeletonTile />
          <div className={styles.card}>
            <SkeletonRow />
            <SkeletonRow />
          </div>
          <SkeletonCard />
        </BothThemes>
      </Specimen>

      <Specimen
        title="Banner"
        description="Something about this page that stays true until it is dealt with. Close one, then replay."
        motion="dismiss: height and opacity in 260ms ease-panel"
        layout="block"
        replay
      >
        <div className={styles.column}>
          <ToneBanners dismissible />
          <Banner
            tone="blue"
            role="group"
            action={
              <TextLink href="#banner" variant="inherit">
                Change time
              </TextLink>
            }
          >
            Webinar invitation goes out on Monday at 09:00.
          </Banner>
        </div>
      </Specimen>
      <Specimen
        title="Banner in both themes"
        description="Without a close button when it has to stay, and as a strip across the page."
        layout="block"
      >
        <BothThemes>
          <ToneBanners />
          <PageBanners />
        </BothThemes>
      </Specimen>

      <Specimen
        title="Toast"
        description="Says what just happened. Hover the stack to spread it, swipe to dismiss, press Alt T to reach it from the keyboard."
        motion="in 300ms ease-panel · out 150ms ease-soft · behind: scale 0.95 and 0.9 · opens in 260ms"
        layout="block"
      >
        <ToastButtons />
      </Specimen>
      <Specimen
        title="Toast in both themes"
        description="Every kind: done, failed, information, loading and plain."
        layout="block"
      >
        <BothThemes>
          <ToastLooks />
        </BothThemes>
      </Specimen>

      <Specimen
        title="Empty state"
        description="Says why nothing is here and offers the next step."
        motion="only the first-use button is magnetic: up to 6px, spring pull"
        layout="block"
      >
        <div className={styles.stack}>
          <div className={styles.surface}>
            <FirstUse magnetic />
          </div>
          <BothThemes>
            <div className={styles.surface}>
              <EmptyState
                kind="no-results"
                action={<Button variant="outline">Clear filters</Button>}
              >
                Try fewer filters or another name.
              </EmptyState>
            </div>
            <div className={styles.surface}>
              <EmptyState
                kind="failure"
                role="group"
                action={<Button variant="outline">Try again</Button>}
              >
                Your campaigns are safe. Check your connection.
              </EmptyState>
            </div>
            <div className={styles.surface}>
              <EmptyState
                size="compact"
                title="No drafts"
                action={
                  <Button size="sm" variant="outline">
                    New draft
                  </Button>
                }
              >
                Drafts you start show up here.
              </EmptyState>
            </div>
          </BothThemes>
        </div>
      </Specimen>

      <Specimen
        title="In use"
        description="A list that loads, a draft that saves and an import that ends in a banner."
        layout="block"
      >
        <div className={styles.uses}>
          <LoadingCard />
          <div className={styles.stack}>
            <SaveCard />
            <ImportCard />
          </div>
        </div>
      </Specimen>
      <Toaster />
    </>
  );
}
