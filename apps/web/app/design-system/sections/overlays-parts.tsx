'use client';

import {
  ChartColumn,
  Check,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  FolderInput,
  House,
  MousePointerClick,
  Send,
  Trash2,
  Users,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Avatar } from '../../../components/ds/avatar';
import { StatusPill } from '../../../components/ds/badge';
import { Button } from '../../../components/ds/button';
import { Checkbox } from '../../../components/ds/checkbox';
import { DialogBody, DialogClose, DialogFooter, DialogHeader } from '../../../components/ds/dialog';
import { DrawerBody, DrawerClose, DrawerFooter, DrawerHeader } from '../../../components/ds/drawer';
import { EventTimeline, TimelineEvent } from '../../../components/ds/event-timeline';
import { KeyValue, KeyValueList } from '../../../components/ds/key-value-list';
import { Kbd } from '../../../components/ds/kbd';
import popup from '../../../components/ds/popup.module.css';
import { Select, SelectItem } from '../../../components/ds/select';
import { Field, Input } from '../../../components/ds/text-field';
import styles from './overlays.module.css';

export function Themes({
  dimmed = false,
  edge,
  children,
}: {
  dimmed?: boolean;
  edge?: 'left' | 'right' | 'bottom';
  children: ReactNode;
}) {
  return (
    <div className={styles.themes}>
      {(['dark', 'light'] as const).map((theme) => (
        <div
          key={theme}
          inert
          data-theme={theme}
          data-still={theme}
          data-dimmed={dimmed || undefined}
          data-edge={edge}
          className={styles.pane}
        >
          {children}
        </div>
      ))}
    </div>
  );
}

function Row({
  icon,
  end,
  children,
  detail,
  ...state
}: {
  icon: ReactNode;
  end?: ReactNode;
  detail?: string;
  children: ReactNode;
  'data-highlighted'?: string;
  'data-disabled'?: string;
  'data-tone'?: string;
}) {
  return (
    <div {...state} role="menuitem" className={popup.row}>
      <span className={popup.icon}>{icon}</span>
      <span className={popup.text}>
        {children}
        {detail && <span className={popup.detail}>{detail}</span>}
      </span>
      {end && <span className={popup.end}>{end}</span>}
    </div>
  );
}

export function MenuStill() {
  return (
    <div role="menu" className={`${popup.surface} ${styles.menuStill}`}>
      <div className={popup.label}>Campaign</div>
      <Row icon={<Copy />} end={<Kbd>⌘D</Kbd>} data-highlighted="">
        Duplicate
      </Row>
      <Row icon={<Send />} detail="To maya@northwind.example">
        Send a test
      </Row>
      <Row icon={<FolderInput />} end={<ChevronRight size={16} />}>
        Move to
      </Row>
      <div className={popup.separator} />
      <div className={popup.label}>Show</div>
      <Row icon={<Eye />} end={<Check size={16} />}>
        Open rate
      </Row>
      <Row icon={<MousePointerClick />}>Click rate</Row>
      <div className={popup.separator} />
      <Row icon={<Clock />} data-disabled="">
        Pause sending
      </Row>
      <Row icon={<Trash2 />} data-tone="danger">
        Delete
      </Row>
    </div>
  );
}

export function DangerStill() {
  return (
    <div role="menu" className={`${popup.surface} ${styles.menuStill}`}>
      <Row icon={<Trash2 />} data-tone="danger" data-highlighted="">
        Delete
      </Row>
    </div>
  );
}

export function FilterForm({ close }: { close?: ReactNode }) {
  return (
    <>
      <div className={styles.fields} data-tight="">
        <Checkbox label="Only A/B tests" defaultChecked />
        <Checkbox label="Sent by me" />
      </div>
      <div className={styles.end}>{close ?? <Button variant="primary">Apply</Button>}</div>
    </>
  );
}

export function SegmentForm({ long = false }: { long?: boolean }) {
  return (
    <>
      <DialogHeader
        title="New segment"
        description="A group that keeps itself up to date as contacts change."
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Name" help="Only your team sees this.">
            <Input defaultValue="Opened in 30 days" />
          </Field>
          <Field label="List">
            <Select defaultValue="newsletter">
              <SelectItem value="newsletter">Newsletter</SelectItem>
              <SelectItem value="customers">Customers</SelectItem>
              <SelectItem value="beta">Beta testers</SelectItem>
            </Select>
          </Field>
          {long && (
            <>
              <Field label="Opened at least">
                <Input defaultValue="1 email" />
              </Field>
              <Field label="In the last">
                <Input defaultValue="30 days" />
              </Field>
              <Field label="Country" optional>
                <Input placeholder="Any country" />
              </Field>
              <Field label="Joined after" optional>
                <Input placeholder="Any date" />
              </Field>
              <Field label="Note" optional>
                <Input placeholder="What this segment is for" />
              </Field>
              <Checkbox label="Leave out people who unsubscribed" defaultChecked />
            </>
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <DialogClose asChild>
          <Button variant="primary">Create segment</Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}

export function ContactDetails() {
  return (
    <>
      <DrawerHeader title="Ines Duarte" description="ines@northwind.example" />
      <DrawerBody>
        <div className={styles.person}>
          <Avatar name="Ines Duarte" size="lg" />
          <span>
            <strong>Customer since March</strong>
            <small>Opened 4 of the last 5 campaigns</small>
          </span>
        </div>
        <KeyValueList>
          <KeyValue label="Status">
            <StatusPill tone="sage">Subscribed</StatusPill>
          </KeyValue>
          <KeyValue label="Lists">Newsletter, Customers</KeyValue>
          <KeyValue label="Segment">Opened in 30 days</KeyValue>
        </KeyValueList>
        <p className={styles.eventsLabel}>Events</p>
        <EventTimeline>
          <TimelineEvent
            name="Clicked"
            detail="Autumn sale, last call"
            time="14:42:03"
            tone="blue"
          />
          <TimelineEvent
            name="Opened"
            detail="Autumn sale, last call"
            time="14:41:19"
            tone="sage"
          />
          <TimelineEvent
            name="Delivered"
            detail="Accepted by the receiving server"
            time="14:30:06"
            tone="sage"
          />
          <TimelineEvent name="Sent" detail="mail.northwind.example" time="14:30:04" />
        </EventTimeline>
      </DrawerBody>
      <DrawerFooter>
        <DrawerClose asChild>
          <Button variant="outline">Close</Button>
        </DrawerClose>
        <Button variant="primary">Send an email</Button>
      </DrawerFooter>
    </>
  );
}

export function PhonePanel() {
  const [page, setPage] = useState('Campaigns');
  return (
    <>
      <DrawerHeader title="Northwind Studio" />
      <DrawerBody>
        <nav className={styles.nav} aria-label="Sample pages">
          {[
            { name: 'Home', Icon: House },
            { name: 'Campaigns', Icon: Send },
            { name: 'Contacts', Icon: Users },
            { name: 'Results', Icon: ChartColumn },
          ].map(({ name, Icon }) => (
            <a
              key={name}
              href="#drawer"
              aria-current={name === page ? 'page' : undefined}
              onClick={(event) => {
                event.preventDefault();
                setPage(name);
              }}
            >
              <Icon size={16} aria-hidden="true" />
              {name}
            </a>
          ))}
        </nav>
      </DrawerBody>
    </>
  );
}
