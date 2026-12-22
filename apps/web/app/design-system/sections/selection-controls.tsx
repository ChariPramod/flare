'use client';

import { Code, LayoutGrid, List, Mail, Monitor, Smartphone, TableProperties } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { Checkbox, CheckboxGroup } from '../../../components/ds/checkbox';
import { Radio, RadioGroup } from '../../../components/ds/radio';
import { Segment, Segmented } from '../../../components/ds/segmented';
import { Switch } from '../../../components/ds/switch';
import { Tab, TabPanel, Tabs, TabsList } from '../../../components/ds/tabs';
import { Specimen, State } from '../specimen';
import { BothThemes, States } from './selection-parts';
import styles from './selection.module.css';

const lists = ['Newsletter', 'Customers', 'Beta testers'];

function ListPicker() {
  const [chosen, setChosen] = useState(['Newsletter']);
  const all = chosen.length === lists.length;
  return (
    <CheckboxGroup legend="Send to" help="A contact in two lists gets one email.">
      <Checkbox
        label="All lists"
        checked={all || (chosen.length > 0 && 'indeterminate')}
        onCheckedChange={() => setChosen(all ? [] : lists)}
      />
      <div className={styles.nested}>
        {lists.map((list) => (
          <Checkbox
            key={list}
            label={list}
            checked={chosen.includes(list)}
            onCheckedChange={(on) =>
              setChosen(on ? [...chosen, list] : chosen.filter((item) => item !== list))
            }
          />
        ))}
      </div>
    </CheckboxGroup>
  );
}

function ConsentGroup() {
  const [confirmed, setConfirmed] = useState(false);
  return (
    <CheckboxGroup
      legend="Before you import"
      help="We keep this with the import."
      error={confirmed ? undefined : 'Confirm this to go on.'}
    >
      <Checkbox
        label="These people agreed to hear from us"
        checked={confirmed}
        onCheckedChange={(on) => setConfirmed(on === true)}
      />
    </CheckboxGroup>
  );
}

export function CheckboxSpecimen() {
  return (
    <Specimen
      title="Checkbox"
      description="An empty box looks pressed in. Ticking fills it, then the check is drawn."
      motion="fill 150ms ease-soft · then the check draws 150ms ease-out · off 120ms"
      layout="block"
    >
      <States>
        <State label="Empty">
          <Checkbox aria-label="Empty" />
        </State>
        <State label="Hover" force="hover">
          <Checkbox aria-label="Hover" />
        </State>
        <State label="Pressed" force="hover active">
          <Checkbox aria-label="Pressed" />
        </State>
        <State label="Focus" force="focus-visible">
          <Checkbox aria-label="Focus" />
        </State>
        <State label="Checked">
          <Checkbox aria-label="Checked" defaultChecked />
        </State>
        <State label="Checked, hover" force="hover">
          <Checkbox aria-label="Checked, hover" defaultChecked />
        </State>
        <State label="Checked, focus" force="focus-visible">
          <Checkbox aria-label="Checked, focus" defaultChecked />
        </State>
        <State label="Some">
          <Checkbox aria-label="Some" defaultChecked="indeterminate" />
        </State>
        <State label="Invalid">
          <Checkbox aria-label="Invalid" invalid />
        </State>
        <State label="Invalid, on">
          <Checkbox aria-label="Invalid, on" invalid defaultChecked />
        </State>
        <State label="Disabled">
          <Checkbox aria-label="Disabled" disabled />
        </State>
        <State label="Disabled, on">
          <Checkbox aria-label="Disabled, on" disabled defaultChecked />
        </State>
      </States>
      <BothThemes>
        <div className={styles.columns}>
          <ListPicker />
          <div className={styles.stack}>
            <ConsentGroup />
            <CheckboxGroup legend="Tracking">
              <Checkbox
                defaultChecked
                label="Track opens"
                description="Adds a small picture to each email."
              />
              <Checkbox
                disabled
                label="Track clicks"
                description="Verify a domain to turn this on."
              />
            </CheckboxGroup>
          </div>
        </div>
      </BothThemes>
    </Specimen>
  );
}

function StateRadio({
  on = false,
  ...rest
}: { on?: boolean } & Pick<ComponentProps<typeof Radio>, 'disabled' | 'invalid'> & {
    'data-force'?: string;
  }) {
  return (
    <RadioGroup aria-label="State" defaultValue={on ? 'one' : undefined}>
      <Radio value="one" aria-label="One" {...rest} />
    </RadioGroup>
  );
}

function SendTime() {
  const [when, setWhen] = useState('');
  return (
    <RadioGroup
      legend="When to send"
      help="You can change this until it goes out."
      error={when ? undefined : 'Choose when to send.'}
      value={when}
      onValueChange={setWhen}
    >
      <Radio value="now" label="Now" />
      <Radio value="later" label="Later" />
    </RadioGroup>
  );
}

export function RadioSpecimen() {
  return (
    <Specimen
      title="Radio"
      description="One choice from a few. The arrow keys move between them."
      motion="fill 150ms ease-soft · dot 0.6 to 1 in 150ms ease-out · off 120ms"
      layout="block"
    >
      <States>
        <State label="Empty">
          <StateRadio />
        </State>
        <State label="Hover" force="hover">
          <StateRadio />
        </State>
        <State label="Pressed" force="hover active">
          <StateRadio />
        </State>
        <State label="Focus">
          <StateRadio data-force="focus-visible" />
        </State>
        <State label="Chosen">
          <StateRadio on />
        </State>
        <State label="Chosen, focus">
          <StateRadio on data-force="focus-visible" />
        </State>
        <State label="Invalid">
          <StateRadio invalid />
        </State>
        <State label="Invalid, on">
          <StateRadio on invalid />
        </State>
        <State label="Disabled">
          <StateRadio disabled />
        </State>
        <State label="Disabled, on">
          <StateRadio on disabled />
        </State>
      </States>
      <BothThemes>
        <div className={styles.columns}>
          <RadioGroup
            legend="Winner of the A/B test"
            help="Decided four hours after the test starts."
            defaultValue="opens"
          >
            <Radio value="opens" label="Most opens" description="Good for testing a subject." />
            <Radio value="clicks" label="Most clicks" description="Good for testing the email." />
            <Radio
              value="orders"
              label="Most orders"
              description="Connect a shop to use this."
              disabled
            />
          </RadioGroup>
          <SendTime />
        </div>
      </BothThemes>
    </Specimen>
  );
}

function OwnDomainSwitch() {
  const [on, setOn] = useState(true);
  return (
    <Switch
      checked={on}
      onCheckedChange={setOn}
      label="Send from your own domain"
      description="Off until a domain is verified."
      error={on && 'Verify news.northwind.example first.'}
    />
  );
}

export function SwitchSpecimen() {
  return (
    <Specimen
      title="Switch"
      description="On or off, at once. Hold it down: the knob stretches toward the other side."
      motion="knob 180ms ease-out · track 150ms ease-soft · 2px wider while pressed"
      layout="block"
    >
      <States>
        <State label="Off">
          <Switch aria-label="Off" />
        </State>
        <State label="Hover" force="hover">
          <Switch aria-label="Hover" />
        </State>
        <State label="Pressed" force="active">
          <Switch aria-label="Pressed" />
        </State>
        <State label="On">
          <Switch aria-label="On" defaultChecked />
        </State>
        <State label="On, pressed" force="active">
          <Switch aria-label="On, pressed" defaultChecked />
        </State>
        <State label="Focus" force="focus-visible">
          <Switch aria-label="Focus" defaultChecked />
        </State>
        <State label="Disabled">
          <Switch aria-label="Disabled" disabled />
        </State>
        <State label="Disabled, on">
          <Switch aria-label="Disabled, on" disabled defaultChecked />
        </State>
        <State label="Invalid">
          <Switch aria-label="Invalid" invalid />
        </State>
        <State label="Invalid, on">
          <Switch aria-label="Invalid, on" invalid defaultChecked />
        </State>
        <State label="Small">
          <Switch aria-label="Small" size="sm" />
        </State>
        <State label="Small, on">
          <Switch aria-label="Small, on" size="sm" defaultChecked />
        </State>
      </States>
      <BothThemes>
        <div className={styles.settings}>
          <Switch defaultChecked label="Track opens" description="See who opened each campaign." />
          <Switch label="Track clicks" description="Links go through your own domain." />
          <OwnDomainSwitch />
          <Switch disabled label="Dedicated address" description="Part of the Scale plan." />
        </div>
      </BothThemes>
    </Specimen>
  );
}

function StatusSegments({ size }: { size?: 'sm' | 'md' }) {
  return (
    <Segmented label="Campaigns by status" defaultValue="all" size={size}>
      <Segment value="all">All</Segment>
      <Segment value="scheduled" count={2}>
        Scheduled
      </Segment>
      <Segment value="sent" count={12}>
        Sent
      </Segment>
    </Segmented>
  );
}

function ViewSwitch() {
  return (
    <Segmented label="View" defaultValue="campaigns" block>
      <Segment value="campaigns">Campaigns</Segment>
      <Segment value="developer">Developer</Segment>
    </Segmented>
  );
}

export function SegmentedSpecimen() {
  return (
    <Specimen
      title="Segmented control"
      description="Click along the row, and again before the pill lands. It turns from where it is, and each label changes colour exactly at its edge."
      motion="spring slide 300ms · labels clipped to the pill · from the keyboard: at once"
      layout="block"
    >
      <div className={styles.feature}>
        <Segmented label="Email preview" defaultValue="preview">
          <Segment value="preview">Preview</Segment>
          <Segment value="html">HTML</Segment>
          <Segment value="text">Plain text</Segment>
          <Segment value="links">Links</Segment>
        </Segmented>
      </div>
      <States>
        <State label="Text and counts">
          <StatusSegments />
        </State>
        <State label="Small">
          <StatusSegments size="sm" />
        </State>
        <State label="Icon and text">
          <Segmented label="Preview on" defaultValue="desktop">
            <Segment value="desktop" icon={<Monitor />}>
              Desktop
            </Segment>
            <Segment value="phone" icon={<Smartphone />}>
              Phone
            </Segment>
          </Segmented>
        </State>
        <State label="Icons only">
          <Segmented label="Layout" defaultValue="grid">
            <Segment value="grid" label="Grid" icon={<LayoutGrid />} />
            <Segment value="list" label="List" icon={<List />} />
            <Segment value="table" label="Table" icon={<TableProperties />} />
          </Segmented>
        </State>
        <State label="Icons only, small">
          <Segmented label="Screen" defaultValue="desktop" size="sm">
            <Segment value="desktop" label="Desktop" icon={<Monitor />} />
            <Segment value="phone" label="Phone" icon={<Smartphone />} />
          </Segmented>
        </State>
        <State label="Hover" force="hover">
          <Segmented label="Hover" defaultValue="day" size="sm">
            <Segment value="day">Day</Segment>
            <Segment value="week">Week</Segment>
          </Segmented>
        </State>
        <State label="Pressed" force="hover active">
          <Segmented label="Pressed" defaultValue="day" size="sm">
            <Segment value="day">Day</Segment>
            <Segment value="week">Week</Segment>
          </Segmented>
        </State>
        <State label="Focus">
          <Segmented label="Focus" defaultValue="day" size="sm">
            <Segment value="day" data-force="focus-visible">
              Day
            </Segment>
            <Segment value="week">Week</Segment>
          </Segmented>
        </State>
        <State label="One disabled">
          <Segmented label="One disabled" defaultValue="day" size="sm">
            <Segment value="day">Day</Segment>
            <Segment value="year" disabled>
              Year
            </Segment>
          </Segmented>
        </State>
        <State label="Disabled">
          <Segmented label="Disabled" defaultValue="day" size="sm" disabled>
            <Segment value="day">Day</Segment>
            <Segment value="week">Week</Segment>
          </Segmented>
        </State>
      </States>
      <BothThemes>
        <div className={styles.panelWidth}>
          <ViewSwitch />
        </div>
      </BothThemes>
    </Specimen>
  );
}

function CampaignTabs() {
  return (
    <Tabs defaultValue="overview">
      <TabsList label="Campaign">
        <Tab value="overview">Overview</Tab>
        <Tab value="recipients" count={8240}>
          Recipients
        </Tab>
        <Tab value="links" count={6}>
          Links
        </Tab>
        <Tab value="content">Content</Tab>
        <Tab value="replies" disabled>
          Replies
        </Tab>
      </TabsList>
      <TabPanel value="overview">
        <p className={styles.copy}>8,198 delivered, 3,724 opened and 1,013 clicked.</p>
      </TabPanel>
      <TabPanel value="recipients">
        <p className={styles.copy}>Everyone in Newsletter when the campaign went out.</p>
      </TabPanel>
      <TabPanel value="links">
        <p className={styles.copy}>Six links. The main button took most of the clicks.</p>
      </TabPanel>
      <TabPanel value="content">
        <p className={styles.copy}>The email as it was sent, with its subject and sender.</p>
      </TabPanel>
    </Tabs>
  );
}

const people = {
  everyone: [
    ['Leo Brandt', 'opened 10:04'],
    ['Ines Duarte', 'clicked 10:12'],
    ['Tom Whitaker', 'delivered 10:00'],
  ],
  opened: [
    ['Leo Brandt', 'opened 10:04'],
    ['Ines Duarte', 'opened 10:09'],
  ],
  clicked: [['Ines Duarte', 'clicked 10:12']],
} as const;

function PeopleTabs() {
  return (
    <Tabs defaultValue="everyone" variant="pill">
      <TabsList label="People">
        <Tab value="everyone" count={128}>
          Everyone
        </Tab>
        <Tab value="opened" count={74}>
          Opened
        </Tab>
        <Tab value="clicked" count={19}>
          Clicked
        </Tab>
        <Tab value="replied" disabled>
          Replied
        </Tab>
      </TabsList>
      {Object.entries(people).map(([value, rows]) => (
        <TabPanel key={value} value={value} className={styles.people}>
          {rows.map(([name, event]) => (
            <p key={name}>
              {name}
              <span>{event}</span>
            </p>
          ))}
        </TabPanel>
      ))}
    </Tabs>
  );
}

export function TabsSpecimen() {
  return (
    <Specimen
      title="Tabs"
      description="Underlined tabs are for a page, pill tabs for inside a panel or a card. The mark slides to the tab you choose and the new content fades in."
      motion="line and pill: spring slide 300ms · panel fades 150ms ease-soft · from the keyboard: at once"
      layout="block"
    >
      <BothThemes>
        <CampaignTabs />
        <div className={styles.sheet}>
          <PeopleTabs />
        </div>
      </BothThemes>
      <States>
        <State label="With icons">
          <Tabs defaultValue="email">
            <TabsList label="Preview">
              <Tab value="email" icon={<Mail />}>
                Email
              </Tab>
              <Tab value="phone" icon={<Smartphone />}>
                Phone
              </Tab>
              <Tab value="code" icon={<Code />}>
                HTML
              </Tab>
            </TabsList>
          </Tabs>
        </State>
        <State label="Hover" force="hover">
          <Tabs>
            <TabsList label="Hover">
              <Tab value="one">Overview</Tab>
            </TabsList>
          </Tabs>
        </State>
        <State label="Focus">
          <Tabs defaultValue="one">
            <TabsList label="Focus">
              <Tab value="one" data-force="focus-visible">
                Overview
              </Tab>
            </TabsList>
          </Tabs>
        </State>
        <State label="Pill, hover" force="hover">
          <Tabs variant="pill">
            <TabsList label="Pill, hover">
              <Tab value="one" count={74}>
                Opened
              </Tab>
            </TabsList>
          </Tabs>
        </State>
        <State label="Pill, focus">
          <Tabs defaultValue="one" variant="pill">
            <TabsList label="Pill, focus">
              <Tab value="one" count={2} data-force="focus-visible">
                Bounced
              </Tab>
            </TabsList>
          </Tabs>
        </State>
        <State label="Disabled">
          <Tabs>
            <TabsList label="Disabled">
              <Tab value="one" disabled>
                Overview
              </Tab>
            </TabsList>
          </Tabs>
        </State>
      </States>
    </Specimen>
  );
}
