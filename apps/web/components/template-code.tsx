'use client';

import { useApi } from '../lib/api';
import { requestCode, type ApiCall } from '../lib/request-code';
import { consoleHref, useApiAddress } from './api-request';
import { CodeSamples } from './code-samples';
import { Failure, Waiting } from './content-parts';
import { SectionCard } from './ds/page-layout';
import { SkeletonText } from './ds/skeleton';
import { TextLink } from './ds/text-link';
import styles from './template-code.module.css';
import type { TemplateRecord, VariableList } from './template-model';

type Domain = { name: string; status: string };
type Needed = VariableList['data'][number];

const shown = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
const ruleOf = ({ required, fallback_value: fallback }: Needed) =>
  required ? 'required' : fallback ? `“${shown(fallback)}” when empty` : 'may stay empty';

export function templateCall(
  { id, alias, from }: Pick<TemplateRecord, 'id' | 'alias' | 'from'>,
  { data, example }: VariableList,
  sender: string,
): ApiCall {
  const own = data.filter(({ provided }) => !provided).map(({ key }) => [key, example[key]]);
  return {
    method: 'POST',
    path: '/emails',
    idempotent: true,
    body: {
      from: from ?? sender,
      to: 'ada@example.com',
      template: { id: alias ?? id, ...(own.length && { variables: Object.fromEntries(own) }) },
    },
  };
}

export function TemplateCode({
  template,
  published,
}: {
  template: TemplateRecord;
  published: boolean;
}) {
  const query = useApi<VariableList>(`platform/templates/${template.id}/variables`);
  const domains = useApi<Domain[]>('domains');
  const address = useApiAddress();
  const verified = domains.data?.find(({ status }) => status === 'verified')?.name;
  const list = query.data;
  if (!list)
    return (
      <SectionCard title="Send it from code" data-tour="templates-code">
        {query.error ? (
          <Failure error={query.error} what="The variables" onRetry={() => void query.refetch()} />
        ) : (
          <Waiting>
            <SkeletonText lines={4} />
          </Waiting>
        )}
      </SectionCard>
    );
  const own = list.data.filter(({ provided }) => !provided);
  const call = templateCall(template, list, `hello@${verified ?? 'example.com'}`);
  return (
    <SectionCard
      title="Send it from code"
      data-tour="templates-code"
      description={
        published
          ? 'One email to one person, such as a receipt. Campaigns and automations fill in the values by themselves.'
          : 'Publish this template first. Until then this request is refused.'
      }
      action={
        published && (
          <TextLink href={consoleHref(call)} arrow>
            Try it
          </TextLink>
        )
      }
    >
      <div className={styles.halves}>
        <div className={styles.needs}>
          <h3>What it needs</h3>
          {own.length ? (
            <ul>
              {own.map((variable) => (
                <li key={variable.key}>
                  <code>{variable.key}</code>
                  <span>
                    {variable.type}, {ruleOf(variable)}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p>Nothing. It has no variables of its own.</p>
          )}
          {list.data.length > own.length && (
            <p>
              Flare fills in{' '}
              {list.data
                .filter(({ provided }) => provided)
                .map(({ key }) => key)
                .join(', ')}
              .
            </p>
          )}
        </div>
        <CodeSamples samples={requestCode(call, address)} className={styles.code} />
      </div>
    </SectionCard>
  );
}
