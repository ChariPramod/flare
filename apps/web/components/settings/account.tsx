'use client';
import { useState, useSyncExternalStore } from 'react';
import type { Session } from '../../lib/api';
import { codeLanguages, setCodeLanguage, useCodeLanguage } from '../../lib/code-language';
import { Button } from '../ds/button';
import { SettingList, SettingRow } from '../ds/form-layout';
import { Kbd } from '../ds/kbd';
import { SectionCard } from '../ds/page-layout';
import { Segment, Segmented } from '../ds/segmented';
import { savedView, saveView, type WorkspaceView } from '../navigation';
import { Profile } from '../settings-profile';
import { useTheme } from '../theme-provider';
import { startTour } from '../tour/start';
import shared from '../settings.module.css';
import styles from './settings-parts.module.css';

const never = () => () => {};
const apple = () => /Mac|iPhone|iPad/.test(navigator.platform);

export function AccountPart({ session }: { session: Session }) {
  return (
    <>
      <Profile session={session} />
      <Preferences userId={session.user.id} />
      <Shortcuts />
    </>
  );
}

function Preferences({ userId }: { userId: string }) {
  const { theme, toggleTheme } = useTheme();
  const language = useCodeLanguage();
  const [view, setView] = useState<WorkspaceView>(() => savedView(userId));
  return (
    <SectionCard
      title="How Flare looks and opens"
      description="Kept in this browser, for you only. Each choice works at once."
      role="region"
      aria-label="How Flare looks and opens"
      data-tour="settings-preferences"
    >
      <SettingList className={shared.rows}>
        <SettingRow label="Theme" description="Light or dark, on every page.">
          <Segmented
            label="Theme"
            value={theme}
            onValueChange={(next) => next !== theme && toggleTheme()}
          >
            <Segment value="light">Light</Segment>
            <Segment value="dark">Dark</Segment>
          </Segmented>
        </SettingRow>
        <SettingRow
          label="View that opens first"
          description="Campaigns starts on Home, Developer on Overview. Switching the view in the side panel changes this too."
        >
          <Segmented
            label="View that opens first"
            value={view}
            onValueChange={(next) => {
              if (!next) return;
              saveView(userId, next as WorkspaceView);
              setView(next as WorkspaceView);
            }}
          >
            <Segment value="campaigns">Campaigns</Segment>
            <Segment value="developer">Developer</Segment>
          </Segmented>
        </SettingRow>
        <SettingRow label="Code language" description="Every code sample in Flare opens in it.">
          <Segmented
            label="Code language"
            value={language}
            onValueChange={(next) => next && setCodeLanguage(next)}
          >
            {codeLanguages.map((name) => (
              <Segment key={name} value={name}>
                {name}
              </Segment>
            ))}
          </Segmented>
        </SettingRow>
        <SettingRow label="Tour" description="A short walk through Flare, from the first page.">
          <Button variant="outline" onClick={() => startTour('welcome')}>
            Take the tour again
          </Button>
        </SettingRow>
      </SettingList>
    </SectionCard>
  );
}

function Shortcuts() {
  const mac = useSyncExternalStore(never, apple, () => false);
  const held = mac ? '⌘' : 'Ctrl';
  const shortcuts: [string, string[]][] = [
    ['Search pages and actions', [held, 'K']],
    ['Main action of the side panel', ['C']],
    ['Search the list on this page', ['/']],
    ['Save the changes on this page', [held, 'S']],
    ['Close a panel, a menu or a dialog', ['Esc']],
  ];
  return (
    <SectionCard title="Keyboard shortcuts" role="region" aria-label="Keyboard shortcuts">
      <dl className={styles.shortcuts}>
        {shortcuts.map(([name, keys]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>
              <Kbd keys={keys} />
            </dd>
          </div>
        ))}
      </dl>
    </SectionCard>
  );
}
