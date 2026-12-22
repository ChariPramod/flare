'use client';

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { emailPreview } from '../../lib/email-preview';
import { useApi, type WorkflowRow } from '../../lib/api';
import { base, localeName, type Entries } from '../content-names';
import styles from '../content-pages.module.css';
import { SectionCard } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { ProblemBanner } from '../sending-parts';
import { compile, fillSample } from '../workflows/compiled';
import { samplePayload } from '../workflows/steps';
import { inFrame, samplePerson, translated, withoutLayouts, type LayoutUse } from './layout-model';

const placeholder = '<p>Your email content appears here.</p>';
const none = 'none';
export const framed = (html: string, body = placeholder) => emailPreview(inFrame(html, body));

function Paper({ document, tall }: { document: string; tall?: boolean }) {
  return (
    <div className={`${styles.paper} ${tall ? styles.tallPaper : ''}`}>
      <iframe title="Layout preview" sandbox="" srcDoc={document} />
    </div>
  );
}

export function LayoutPreview({
  id,
  html,
  translations,
  users,
}: {
  id: string;
  html: string;
  translations: boolean;
  users: LayoutUse[];
}) {
  const query = useApi<{ data: WorkflowRow[] }>('workflows?limit=100');
  const [picked, setPicked] = useState<string>();
  const using = new Set(users.map((row) => row.id));
  const rows = (query.data?.data ?? [])
    .filter(({ definition }) => definition.steps.some(({ type }) => type === 'email'))
    .toSorted(
      (one, other) => Number(using.has(other.identifier)) - Number(using.has(one.identifier)),
    );
  const chosen = picked ?? users[0]?.id ?? none;
  const picker = rows.length > 0 && (
    <Select
      size="sm"
      aria-label="Content of the preview"
      value={rows.some(({ identifier }) => identifier === chosen) ? chosen : none}
      onValueChange={setPicked}
    >
      <SelectItem value={none}>No content</SelectItem>
      {rows.map(({ identifier, definition }) => (
        <SelectItem
          key={identifier}
          value={identifier}
          hint={using.has(identifier) ? 'Uses it' : undefined}
        >
          {definition.name}
        </SelectItem>
      ))}
    </Select>
  );
  return (
    <SectionCard
      title="Preview"
      description="Your changes, before you save them."
      data-tour="layouts-preview"
    >
      {chosen === none ? (
        <div className={styles.stack}>
          <div className={styles.picks}>{picker}</div>
          <Paper document={framed(html)} />
        </div>
      ) : (
        <RealContent
          key={`${id}/${chosen}`}
          workflow={chosen}
          html={html}
          translations={translations}
          layout={id}
          picker={picker}
        />
      )}
    </SectionCard>
  );
}

function RealContent({
  workflow,
  layout,
  html,
  translations,
  picker,
}: {
  picker: React.ReactNode;
  workflow: string;
  layout: string;
  html: string;
  translations: boolean;
}) {
  const place = encodeURIComponent(workflow);
  const row = useApi<WorkflowRow>(`workflows/${place}`).data;
  const texts = useApi<{ locale: string; entries: Entries }[]>(`translations/${place}`).data ?? [];
  const [locale, setLocale] = useState(base);
  const source = row && (row.source_definition ?? row.definition);
  const compiled = useQuery({
    queryKey: ['content-preview', workflow, row?.revision, locale],
    queryFn: () => compile(withoutLayouts(source!), locale),
    enabled: Boolean(source),
    placeholderData: (before) => before,
    retry: false,
  });
  const steps = source?.steps.filter(({ type }) => type === 'email') ?? [];
  const step =
    steps.find(({ controlValues }) => controlValues.layoutIdentifier === layout) ?? steps[0];
  const values = compiled.data?.steps.find(({ stepId }) => stepId === step?.stepId)?.controlValues;
  const sample = { payload: samplePayload(source?.payloadSchema), subscriber: samplePerson };
  const words = Object.assign(
    {},
    ...[base, locale].map((name) => texts.find((item) => item.locale === name)?.entries),
  ) as Entries;
  const locales = [...new Set([base, ...texts.map((item) => item.locale)])];
  return (
    <div className={styles.stack}>
      <ProblemBanner title="The content could not be loaded" error={compiled.error} />
      <div className={styles.picks}>
        {picker}
        {locales.length > 1 && (
          <Select
            size="sm"
            aria-label="Language of the preview"
            value={locale}
            onValueChange={setLocale}
          >
            {locales.map((name) => (
              <SelectItem key={name} value={name} hint={name}>
                {localeName(name)}
              </SelectItem>
            ))}
          </Select>
        )}
      </div>
      <Paper
        tall
        document={framed(
          translations ? translated(html, words) : html,
          values ? fillSample(String(values.body ?? ''), sample) : undefined,
        )}
      />
    </div>
  );
}
