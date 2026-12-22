'use client';

import { ContactDetail } from './contact-detail';
import { Contacts } from './contacts-page';
import { PageBody } from './ds/page-layout';
import { CustomFields } from './audience-fields';
import { Lists } from './audience-lists';
import { Segments } from './audience-segments';
import { Topics } from './audience-topics';
export { BroadcastsPage } from './campaign-pages';
export { TemplatesPage, SafeEmailPreview } from './template-pages';

const sections = { lists: Lists, segments: Segments, topics: Topics, properties: CustomFields };

export function AudiencePage({ id, writable }: { id?: string; writable: boolean }) {
  const [section = 'contacts', contact] = id?.split('/') ?? [];
  if (contact) return <ContactDetail key={contact} id={contact} writable={writable} />;
  const Section = Object.hasOwn(sections, section)
    ? sections[section as keyof typeof sections]
    : Contacts;
  return (
    <PageBody>
      <Section writable={writable} />
    </PageBody>
  );
}
