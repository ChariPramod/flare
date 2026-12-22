'use client';

import { Plus, Upload } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '../../../components/ds/button';
import { Card } from '../../../components/ds/card';
import { EmptyPicture, type EmptyPictureName } from '../../../components/ds/empty-picture';
import { EmptyState } from '../../../components/ds/empty-state';
import { TextLink } from '../../../components/ds/text-link';
import { Specimen } from '../specimen';
import { Themes } from './patterns-parts';
import styles from './patterns.module.css';

const here = '/design-system/patterns';
const add = <Plus size={16} aria-hidden="true" />;

const states: {
  picture: EmptyPictureName;
  title: string;
  words: string;
  action: ReactNode;
  secondary?: ReactNode;
}[] = [
  {
    picture: 'campaigns',
    title: 'No campaigns yet',
    words: 'Write to a whole list at once and see who reads it.',
    action: (
      <Button variant="primary" leading={add}>
        New campaign
      </Button>
    ),
  },
  {
    picture: 'contacts',
    title: 'No contacts yet',
    words: 'Bring your people from a CSV file, or add the first one by hand.',
    action: (
      <Button variant="primary" leading={<Upload size={16} aria-hidden="true" />}>
        Import contacts
      </Button>
    ),
    secondary: <Button variant="ghost">Add one</Button>,
  },
  {
    picture: 'search',
    title: 'Nothing matches “autunm”',
    words: 'Check the spelling, or look through all 7 campaigns.',
    action: <Button>Clear search</Button>,
  },
  {
    picture: 'domains',
    title: 'No domains yet',
    words: 'Add the domain you send from. It takes two DNS records.',
    action: (
      <Button variant="primary" leading={add}>
        Add domain
      </Button>
    ),
    secondary: (
      <TextLink href={here} arrow>
        How it works
      </TextLink>
    ),
  },
  {
    picture: 'keys',
    title: 'No API keys yet',
    words: 'A key lets your code send through Flare. You see it once, so keep it safe.',
    action: (
      <Button variant="primary" leading={add}>
        Create API key
      </Button>
    ),
  },
  {
    picture: 'events',
    title: 'No events yet',
    words: 'Deliveries, opens and clicks show up here a moment after they happen.',
    action: <Button>Send a test email</Button>,
  },
];

export function EmptySpecimens() {
  return (
    <Specimen
      title="Empty-state pictures"
      description="Drawn from the product’s own parts, in the theme’s own colours. They say what will be here, and they stay still."
      layout="block"
    >
      <Themes stacked>
        {() => (
          <div className={styles.empties}>
            {states.map(({ picture, title, words, action, secondary }) => (
              <Card key={picture} className={styles.empty}>
                <EmptyState
                  kind={picture === 'search' ? 'no-results' : 'first'}
                  role={undefined}
                  picture={<EmptyPicture name={picture} />}
                  title={title}
                  action={action}
                  secondary={secondary}
                >
                  {words}
                </EmptyState>
              </Card>
            ))}
          </div>
        )}
      </Themes>
    </Specimen>
  );
}
