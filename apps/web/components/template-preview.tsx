'use client';
import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Eye } from 'lucide-react';
import { api, pretty, useApi } from '../lib/api';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { SectionCard } from './ds/page-layout';
import { Segment, Segmented } from './ds/segmented';
import { Field } from './ds/text-field';
import { Textarea } from './ds/textarea';
import { SafeEmailPreview } from './email-builder/safe-email-preview';
import { words } from './save-dock';
import { useTyped } from './sending-list';
import { missingWords, type MissingVariable, type VariableList } from './template-model';
import { MissingList } from './template-test';
import styles from './template-pages.module.css';

type Rendered = { subject: string; html: string; missing_variables: MissingVariable[] };

function parsed(text: string) {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function TemplatePreview({
  id,
  version,
  stamp,
  unsaved,
  saving,
  onSave,
}: {
  id: string;
  version?: number;
  stamp: string;
  unsaved: boolean;
  saving: boolean;
  onSave?: () => void;
}) {
  const path = `platform/templates/${id}`;
  const [person, setPerson] = useState('example');
  const [own, setOwn] = useState<string>();
  const variables = useApi<VariableList>(
    `${path}/variables${version ? `?version=${version}` : ''}`,
    undefined,
    true,
  );
  const example = variables.data ? pretty(variables.data.example) : '';
  const [text, type] = useTyped(own ?? example, setOwn);
  const sample = own ?? example;
  const values = person === 'example' ? parsed(sample) : {};
  const body = { variables: values ?? {}, ...(version && { version }) };
  const query = useQuery({
    queryKey: ['api', `${path}/render`, stamp, body],
    queryFn: ({ signal }) => api<Rendered>(`${path}/render`, 'POST', body, undefined, signal),
    enabled: Boolean(values && (variables.data || variables.error)),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const missing = missingWords(query.data?.missing_variables ?? []);
  const count = missing.length === 1 ? 'One variable has' : `${missing.length} variables have`;
  return (
    <SectionCard
      title="Preview"
      action={
        unsaved &&
        onSave && (
          <Button
            variant="outline"
            size="sm"
            loading={saving}
            leading={<Eye size={16} aria-hidden="true" />}
            onClick={onSave}
          >
            Save and preview
          </Button>
        )
      }
    >
      <div className={styles.stack}>
        <Segmented block label="Preview with" value={person} onValueChange={setPerson}>
          <Segment value="example">Example values</Segment>
          <Segment value="empty">No values</Segment>
        </Segmented>
        {query.error ? (
          <Banner tone="red" title="This email cannot be shown">
            {words(query.error)}
          </Banner>
        ) : (
          <>
            <p className={styles.subject}>{query.data?.subject || ' '}</p>
            <div className={styles.paper}>
              <SafeEmailPreview html={query.data?.html ?? ''} height={480} scheme="light" />
            </div>
          </>
        )}
        <p className={styles.note}>
          {unsaved ? 'This is the last saved draft. Save to see your changes. ' : ''}
          Remote images and scripts are blocked in the preview.
        </p>
        {missing.length > 0 && (
          <Banner tone="amber" title={`${count} no value and shows as blank`}>
            <MissingList rows={missing} />
          </Banner>
        )}
        {person === 'example' && variables.data && (
          <Field
            label="Example values (JSON)"
            help="Only for this preview. They are never sent."
            error={parsed(text) ? undefined : 'Write one JSON object.'}
          >
            <Textarea
              name="sample"
              spellCheck={false}
              maxHeight={320}
              className={styles.code}
              value={text}
              onChange={(event) => type(event.target.value)}
            />
          </Field>
        )}
      </div>
    </SectionCard>
  );
}
