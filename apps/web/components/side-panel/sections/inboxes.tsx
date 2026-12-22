'use client';
import type { InboxRow, Listed } from '../../inboxes/data';
import { Count } from '../../ds/count';
import { useQuiet } from './data';
import { QuerySection, Row, Rows } from './parts';
import type { SectionProps } from './types';

export function InboxesSection({ id }: SectionProps) {
  const inboxes = useQuiet<Listed<InboxRow>>('platform/inboxes?limit=100', 30);
  return (
    <QuerySection
      query={inboxes}
      label="Your inboxes"
      empty="No inbox yet."
      isEmpty={({ data }) => data.length === 0}
    >
      {({ data }) => (
        <Rows>
          {[...data]
            .sort((one, other) => one.name.localeCompare(other.name))
            .slice(0, 8)
            .map((inbox) => (
              <Row
                key={inbox.id}
                title={inbox.name}
                href={`/inboxes/${inbox.id}`}
                selected={inbox.id === id}
                trailing={
                  inbox.unread ? (
                    <Count value={inbox.unread} variant="soft" label="unread" />
                  ) : undefined
                }
              />
            ))}
        </Rows>
      )}
    </QuerySection>
  );
}
