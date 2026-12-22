import { Specimen } from '../specimen';
import { GroupLabels, NavRows, PersonCards, Rail, SetupCards, TopParts } from './side-panel-parts';
import { SamplePanel, SampleSections } from './side-panel-workspace';
import styles from './side-panel.module.css';

const themes = ['dark', 'light'] as const;
const campaignPages = [
  ['home', 'Home'],
  ['broadcasts', 'Campaigns', 'welcome'],
  ['audience', 'Contacts'],
  ['templates', 'Templates'],
  ['automations', 'Automations'],
  ['metrics', 'Results'],
  ['domains', 'Domains', 'mail'],
  ['emails', 'Sent emails'],
  ['suppressions', 'Suppressions'],
  ['test-inbox', 'Test inbox'],
  ['team', 'Team'],
  ['settings', 'Settings'],
] as const;
const developerPages = [
  ['monitoring', 'Monitoring'],
  ['logs', 'Logs'],
  ['api-keys', 'API keys'],
  ['webhooks', 'Webhooks'],
  ['emails', 'Emails'],
  ['workflows', 'Workflows'],
] as const;

export default function SidePanel() {
  return (
    <>
      <Specimen
        title="The whole panel"
        description="Campaigns, Developer and collapsed. They work: change pages, switch views, collapse and open them."
        motion="Row slides with slide · words fade 120ms, then the width moves with snap · icons 600ms, once"
        layout="block"
      >
        <div className={styles.themes}>
          {themes.map((theme) => (
            <div key={theme} data-theme={theme} className={styles.theme}>
              <SamplePanel id={`gallery-${theme}-one`} start="campaigns" startSection="home" />
              <SamplePanel
                id={`gallery-${theme}-two`}
                start="developer"
                startSection="monitoring"
              />
              <SamplePanel
                id={`gallery-${theme}-three`}
                start="campaigns"
                startSection="home"
                startCollapsed
              />
            </div>
          ))}
        </div>
      </Specimen>
      <NavRows />
      <GroupLabels />
      <TopParts />
      <SetupCards />
      <PersonCards />
      <Rail />
      <Specimen
        title="Page sections, Campaigns view"
        description="Under the menu, each page shows its own useful things."
        layout="block"
      >
        <SampleSections id="gallery-sections-one" view="campaigns" pages={campaignPages} />
      </Specimen>
      <Specimen
        title="Page sections, Developer view"
        description="The same idea for the API: health, errors, keys, endpoints and runs."
        layout="block"
      >
        <SampleSections id="gallery-sections-two" view="developer" pages={developerPages} />
      </Specimen>
    </>
  );
}
