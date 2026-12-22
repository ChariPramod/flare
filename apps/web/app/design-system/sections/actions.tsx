'use client';

import {
  ArrowRight,
  Bell,
  CalendarClock,
  Ellipsis,
  Eye,
  Globe,
  Pencil,
  Plus,
  Save,
  Send,
  Settings,
  Trash2,
} from 'lucide-react';
import { useState } from 'react';
import { ActionButton } from '../../../components/ds/action-button';
import {
  Button,
  IconButton,
  type ButtonSize,
  type ButtonVariant,
} from '../../../components/ds/button';
import { CopyButton } from '../../../components/ds/copy-button';
import { HoldButton } from '../../../components/ds/hold-button';
import { Magnetic } from '../../../components/ds/motion';
import { SplitButton, type SplitOption } from '../../../components/ds/split-button';
import { Tooltip, TooltipProvider } from '../../../components/ds/tooltip';
import { Specimen, State } from '../specimen';
import styles from './actions.module.css';

const variants: [ButtonVariant, string][] = [
  ['primary', 'Send campaign'],
  ['secondary', 'Preview'],
  ['outline', 'Duplicate'],
  ['ghost', 'Cancel'],
  ['dashed', 'Add a domain'],
  ['danger', 'Delete list'],
  ['danger-outline', 'Remove'],
];
const sizes: [ButtonSize, number][] = [
  ['xs', 28],
  ['sm', 32],
  ['md', 36],
  ['lg', 40],
  ['xl', 44],
];
const states = ['rest', 'hover', 'pressed', 'focus', 'disabled'] as const;
const forced = {
  rest: undefined,
  hover: 'hover',
  pressed: 'hover active',
  focus: 'focus-visible',
  disabled: undefined,
} as const;
const themes = [
  ['dark', 'Dark'],
  ['light', 'Light'],
] as const;
const sendOptions: [SplitOption, ...SplitOption[]] = [
  { value: 'now', label: 'Send now', description: 'To 8,240 contacts', icon: <Send /> },
  {
    value: 'later',
    label: 'Schedule for later',
    description: 'Pick a day and a time',
    icon: <CalendarClock />,
  },
  { value: 'test', label: 'Send a test', description: 'Only to you', icon: <Eye /> },
];

const wait = (length: number) => new Promise<void>((resolve) => setTimeout(resolve, length));
const succeed = () => wait(1400);
const fail = async () => {
  await wait(1400);
  throw new Error('failed');
};

function BellExample() {
  const [count, setCount] = useState(3);
  return (
    <State label="Count, press it">
      <IconButton
        label="Notifications"
        variant="outline"
        count={count}
        onClick={() => setCount(count === 0 ? 3 : count - 1)}
      >
        <Bell />
      </IconButton>
    </State>
  );
}

function LoadingExample() {
  const [loading, setLoading] = useState(false);
  const start = async () => {
    setLoading(true);
    await wait(2000);
    setLoading(false);
  };
  return (
    <Button variant="primary" loading={loading} onClick={start}>
      Save changes
    </Button>
  );
}

function SplitExample({ variant }: { variant?: ButtonVariant }) {
  const [last, setLast] = useState('');
  return (
    <State label={last ? `Pressed: ${last}` : 'Choose from the menu'}>
      <SplitButton
        variant={variant}
        options={sendOptions}
        menuLabel="More ways to send"
        onAction={(value) => setLast(sendOptions.find((item) => item.value === value)!.label)}
      />
    </State>
  );
}

export default function Actions() {
  return (
    <TooltipProvider>
      <Specimen
        title="Variants"
        description="One main button per view. The others step back."
        motion="hover 150ms ease-soft · press 100ms ease-soft, scale 0.97 · focus ring instant"
        layout="block"
      >
        <div className={styles.themes}>
          {themes.map(([theme, name]) => (
            <div key={theme} className={styles.theme} data-theme={theme}>
              <h3>{name}</h3>
              <div className={styles.row}>
                {variants.map(([variant, text]) => (
                  <Button key={variant} variant={variant}>
                    {text}
                  </Button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Button states"
        description="Hover is a real colour, never see-through. A pressed button gives a little."
        motion="hover 150ms ease-soft · press 100ms ease-soft, scale 0.97 · focus ring instant"
        layout="block"
      >
        <div className={styles.states}>
          {states.map((state) => (
            <State
              key={state}
              label={state[0]!.toUpperCase() + state.slice(1)}
              force={forced[state]}
            >
              <div className={styles.row}>
                {variants.map(([variant, text]) => (
                  <Button key={variant} variant={variant} disabled={state === 'disabled'}>
                    {text}
                  </Button>
                ))}
              </div>
            </State>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Button sizes"
        description="Five heights. On touch screens every one of them can be hit within 44 pixels."
      >
        {sizes.map(([size, height]) => (
          <State key={size} label={`${size}, ${height}`}>
            <Button variant="primary" size={size} leading={<Plus />}>
              New campaign
            </Button>
          </State>
        ))}
      </Specimen>
      <Specimen
        title="With icons and shortcuts"
        description="The side with an icon has a little less padding, so the content looks centred."
      >
        <State label="Icon before">
          <Button variant="primary" leading={<Send />}>
            Send campaign
          </Button>
        </State>
        <State label="Icon after">
          <Button variant="outline" trailing={<ArrowRight />}>
            Continue
          </Button>
        </State>
        <State label="Shortcut">
          <Button variant="secondary" shortcut="E">
            Edit
          </Button>
        </State>
        <State label="Add">
          <Button variant="dashed" leading={<Plus />}>
            Add a domain
          </Button>
        </State>
        <State label="A link">
          <Button variant="ghost" href="/design-system/motion" trailing={<ArrowRight />}>
            See the motion section
          </Button>
        </State>
      </Specimen>
      <Specimen
        title="Button loading"
        description="The spinner takes the place of the label and the width stays. Waits under 0.3 seconds show nothing."
        motion="label out and spinner in 150ms ease-soft · after 300ms · at least 500ms"
      >
        <State label="Press it">
          <LoadingExample />
        </State>
        <State label="Primary">
          <Button variant="primary" loading>
            Save changes
          </Button>
        </State>
        <State label="Outline">
          <Button variant="outline" loading leading={<Save />}>
            Save draft
          </Button>
        </State>
        <State label="Danger">
          <Button variant="danger" loading>
            Delete list
          </Button>
        </State>
        <State label="Icon button">
          <IconButton label="Settings" variant="outline" loading>
            <Settings />
          </IconButton>
        </State>
      </Specimen>
      <Specimen
        title="Block button"
        description="The main action of the side panel. Its corners match the search field, so it is not a pill."
        motion="hover 150ms ease-soft · press 100ms ease-soft, scale 0.97"
        layout="block"
      >
        <div className={styles.themes}>
          {themes.map(([theme, name]) => (
            <div key={theme} className={styles.theme} data-theme={theme}>
              <h3>{name}</h3>
              <div className={styles.panel}>
                <Button block size="lg" variant="primary" leading={<Plus />} shortcut="C">
                  New campaign
                </Button>
              </div>
            </div>
          ))}
        </div>
      </Specimen>
      <Specimen
        title="Icon buttons"
        description="For actions everyone knows by their icon. Each one has a name for screen readers."
        motion="hover 150ms ease-soft · press 100ms ease-soft, scale 0.95"
      >
        {(['ghost', 'outline', 'secondary'] as const).map((variant) => (
          <State key={variant} label={variant[0]!.toUpperCase() + variant.slice(1)}>
            <div className={styles.row}>
              {sizes.map(([size]) => (
                <Tooltip key={size} label="Edit">
                  <IconButton label="Edit" variant={variant} size={size}>
                    <Pencil />
                  </IconButton>
                </Tooltip>
              ))}
            </div>
          </State>
        ))}
        <State label="Dot">
          <div className={styles.row}>
            <IconButton label="Notifications, some are new" variant="outline" dot>
              <Bell />
            </IconButton>
            <IconButton label="Notifications, some are new" dot>
              <Bell />
            </IconButton>
          </div>
        </State>
        <BellExample />
        {states.slice(1).map((state) => (
          <State key={state} label={state[0]!.toUpperCase() + state.slice(1)} force={forced[state]}>
            <div className={styles.row}>
              <IconButton label="More" disabled={state === 'disabled'}>
                <Ellipsis />
              </IconButton>
              <IconButton label="More" variant="outline" disabled={state === 'disabled'}>
                <Ellipsis />
              </IconButton>
            </div>
          </State>
        ))}
      </Specimen>
      <Specimen
        title="Action button"
        description="It tells you how the action went, in the same place you pressed."
        motion="icon out 150ms, in 200ms ease-out · label out 150ms, in 200ms ease-out · width 260ms ease-panel · check 400ms · held 2s"
        replay
      >
        <State label="This one works">
          <ActionButton
            variant="primary"
            icon={<Send />}
            label="Send test"
            busyLabel="Sending"
            doneLabel="Test sent"
            failedLabel="Not sent"
            onAction={succeed}
          />
        </State>
        <State label="This one fails">
          <ActionButton
            variant="outline"
            icon={<Globe />}
            label="Verify domain"
            busyLabel="Checking"
            doneLabel="Verified"
            failedLabel="Record not found"
            onAction={fail}
          />
        </State>
        <State label="Without an icon">
          <ActionButton
            variant="primary"
            label="Save"
            busyLabel="Saving"
            doneLabel="Saved"
            failedLabel="Not saved"
            onAction={succeed}
          />
        </State>
        {(['busy', 'done', 'failed'] as const).map((state) => (
          <State key={state} label={state[0]!.toUpperCase() + state.slice(1)}>
            <ActionButton
              variant="primary"
              icon={<Send />}
              label="Send test"
              busyLabel="Sending"
              doneLabel="Test sent"
              failedLabel="Not sent"
              onAction={succeed}
              state={state}
            />
          </State>
        ))}
      </Specimen>
      <Specimen
        title="Hold to confirm"
        description="For what cannot be undone. Let go early and nothing happens. From the keyboard, press Enter."
        motion="fill 1500ms linear · let go 200ms · Enter 300ms · labels in 150ms, out 90ms · confirmed for 900ms"
        replay
      >
        <State label="Press and hold">
          <HoldButton
            label="Hold to revoke"
            busyLabel="Revoking"
            doneLabel="Revoked"
            onConfirm={() => wait(1200)}
          />
        </State>
        <State label="This one fails">
          <HoldButton
            variant="danger-outline"
            icon={<Trash2 size={16} />}
            label="Hold to remove"
            busyLabel="Removing"
            doneLabel="Removed"
            onConfirm={fail}
          />
        </State>
        <State label="Half way">
          <HoldButton
            progress={0.5}
            label="Hold to revoke"
            busyLabel="Revoking"
            doneLabel="Revoked"
            onConfirm={() => undefined}
          />
        </State>
        {(['busy', 'done'] as const).map((state) => (
          <State key={state} label={state === 'busy' ? 'Confirming' : 'Confirmed'}>
            <HoldButton
              progress={1}
              state={state}
              label="Hold to revoke"
              busyLabel="Revoking"
              doneLabel="Revoked"
              onConfirm={() => undefined}
            />
          </State>
        ))}
        <State label="Disabled">
          <HoldButton
            disabled
            icon={<Trash2 size={16} />}
            label="Hold to revoke"
            busyLabel="Revoking"
            doneLabel="Revoked"
            onConfirm={() => undefined}
          />
        </State>
      </Specimen>
      <Specimen
        title="Split button"
        description="What you choose in the menu becomes the main action. Choosing does not send anything yet."
        motion="chevron 120ms ease-out · label out 90ms, in 150ms ease-out · width 260ms ease-panel"
      >
        <SplitExample />
        <SplitExample variant="outline" />
        <State label="Disabled">
          <SplitButton
            disabled
            options={sendOptions}
            menuLabel="More ways to send"
            onAction={() => undefined}
          />
        </State>
      </Specimen>
      <Specimen
        title="Copy"
        description="For keys, records and ids. The check says it worked, and screen readers hear it."
        motion="icon out 150ms, in 200ms ease-out · check 400ms ease-out · held 2s"
      >
        <State label="Icon">
          <span className={styles.key}>
            mail.northwind.example
            <CopyButton size="xs" label="Copy domain" value="mail.northwind.example" />
          </span>
        </State>
        <State label="With a label">
          <CopyButton labelled label="Copy link" value="https://news.northwind.example" />
        </State>
        <State label="Copied">
          <div className={styles.row}>
            <CopyButton variant="outline" state="done" value="" />
            <CopyButton labelled state="done" value="" />
          </div>
        </State>
        <State label="Not copied">
          <CopyButton variant="outline" state="failed" value="" />
        </State>
      </Specimen>
      <Specimen
        title="Magnetic"
        description="It leans towards the pointer. Used once on a page, for a first step such as this one."
        motion="follow and return 280ms spring-pull · 16px zone · at most 6px sideways, 4px up or down"
        layout="block"
      >
        <div className={styles.magnetic}>
          <h3>No campaigns yet</h3>
          <p>Write your first one and send it to a list.</p>
          <Magnetic>
            <Button variant="primary" size="lg" leading={<Plus />}>
              <span data-magnetic-label>New campaign</span>
            </Button>
          </Magnetic>
        </div>
      </Specimen>
      <Specimen
        title="In use"
        description="A campaign toolbar and the foot of a dialog."
        layout="block"
      >
        <div className={styles.scene}>
          <div className={styles.toolbar}>
            <div className={styles.name}>
              <strong>October product update</strong>
              <small>Draft, saved by Maya Okafor</small>
            </div>
            <Tooltip label="More">
              <IconButton label="More">
                <Ellipsis />
              </IconButton>
            </Tooltip>
            <Button variant="outline" leading={<Eye />}>
              Preview
            </Button>
            <SplitButton
              options={sendOptions}
              menuLabel="More ways to send"
              onAction={() => undefined}
            />
          </div>
          <div className={styles.dialog}>
            <h3>Remove news.northwind.example?</h3>
            <p>Campaigns can no longer be sent from this domain. This cannot be undone.</p>
            <div className={styles.footer}>
              <Button variant="ghost">Cancel</Button>
              <HoldButton
                icon={<Trash2 size={16} />}
                label="Hold to remove"
                busyLabel="Removing"
                doneLabel="Removed"
                onConfirm={() => wait(1200)}
              />
            </div>
          </div>
        </div>
      </Specimen>
    </TooltipProvider>
  );
}
