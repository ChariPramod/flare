'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useApi } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { localeName } from '../content-names';
import { CursorPages, Failure } from '../content-parts';
import styles from '../content-translations.module.css';
import { Badge } from '../ds/badge';
import { Button } from '../ds/button';
import { DataTable, TableNumber, TableTitle, type TableColumn } from '../ds/data-table';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { PageHeader } from '../ds/page-header';
import { PageBody, SectionCard } from '../ds/page-layout';
import { TextLink } from '../ds/text-link';
import { readOnlyWords } from '../read-only-words';
import { writeAddress, type CursorPage } from '../sending-list';
import { ReadOnly } from '../sending-parts';
import { gapsOf, languageHref } from './gaps';
import { about, type Rights, type Translated } from './types';

const columns: TableColumn<Translated>[] = [
  {
    id: 'workflow',
    header: 'Workflow',
    cell: (row) => (
      <TableTitle title={<span title={row.name}>{row.name}</span>} detail={row.workflow} />
    ),
  },
  {
    id: 'languages',
    header: 'Languages',
    width: 420,
    cell: (row) =>
      row.languages.length ? (
        <span className={styles.badges}>
          {row.languages.slice(0, 4).map(({ locale, missing_keys }) => (
            <Link
              key={locale}
              href={languageHref(row.workflow, locale, missing_keys.length > 0)}
              title={localeName(locale)}
            >
              <Badge tone={missing_keys.length ? 'amber' : 'neutral'}>
                {locale}
                {missing_keys.length > 0 && ` · ${missing_keys.length} missing`}
              </Badge>
            </Link>
          ))}
          {row.languages.length > 4 && <Badge>+{row.languages.length - 4}</Badge>}
        </span>
      ) : (
        'No language yet'
      ),
  },
  {
    id: 'keys',
    header: 'Texts',
    kind: 'number',
    width: 104,
    cell: (row) => <TableNumber value={row.keys} />,
  },
];

export function Overview({
  picker,
  none,
  writable,
  editable,
}: Rights & { picker: React.ReactNode; none: boolean }) {
  const after = useSearchParams().get('after') ?? '';
  const query = useApi<CursorPage<Translated>>(
    `platform/translations?limit=25${after ? `&after=${after}` : ''}`,
    undefined,
    true,
  );
  const rows = query.data?.data ?? [];
  return (
    <PageBody>
      <PageHeader title="Translations" description={about} controls={picker} />
      {!editable && <ReadOnly>{readOnlyWords('translations', writable)}</ReadOnly>}
      <Gaps />
      <div data-tour="translations-list">
        <DataTable
          label="Translated workflows"
          noun="workflows"
          lines={2}
          loading={query.isPending}
          refreshing={query.isPlaceholderData}
          columns={columns}
          rows={rows}
          rowId={(row) => row.id}
          rowName={(row) => row.name}
          rowHref={(row) => hrefOf('translation', { filter: { workflow: row.workflow } })}
          empty={
            query.error ? (
              <Failure
                error={query.error}
                what="Your translations"
                onRetry={() => void query.refetch()}
              />
            ) : (
              <EmptyState
                headingLevel={2}
                picture={<EmptyPicture name={none ? 'events' : 'search'} />}
                title={
                  !editable
                    ? 'No translations here yet'
                    : none
                      ? 'Translations belong to a workflow'
                      : 'Send every person their own language'
                }
                action={
                  none &&
                  editable && (
                    <Button variant="primary" href="/workflows">
                      Go to workflows
                    </Button>
                  )
                }
              >
                {!editable
                  ? 'The languages of each workflow show up here.'
                  : none
                    ? 'Make a workflow first. Then add its words here in each language.'
                    : 'Choose a workflow above and write its words. Then use them in its content as {{t.key}}.'}
              </EmptyState>
            )
          }
          footer={
            (after || query.data?.has_more) && (
              <CursorPages
                noun="workflows"
                after={after}
                last={rows.at(-1)?.id}
                hasMore={Boolean(query.data?.has_more) && !query.isPlaceholderData}
                onTurn={(next) => writeAddress('', { after: next }, 'push')}
              />
            )
          }
        />
      </div>
    </PageBody>
  );
}

function Gaps() {
  const query = useApi<CursorPage<Translated>>('platform/translations?limit=100');
  const gaps = gapsOf(query.data?.data ?? []);
  const total = gaps.reduce((sum, { missing }) => sum + missing, 0);
  if (!gaps.length) return null;
  return (
    <SectionCard
      title={
        total
          ? `${total} ${total === 1 ? 'text is' : 'texts are'} not translated yet`
          : 'Every text is translated'
      }
      description={
        total ? 'People who read these languages get the English text instead.' : undefined
      }
      note={query.data?.has_more ? 'Counted over the first 100 workflows.' : undefined}
      data-tour="translations-missing"
    >
      <ul className={styles.gaps}>
        {gaps.map(({ locale, missing, workflows }) => (
          <li key={locale}>
            <span className={styles.gapName}>
              {localeName(locale)} <code>{locale}</code>
            </span>
            <span className={styles.gapPlaces}>
              {missing === 0
                ? 'Complete'
                : workflows.map((row) => (
                    <TextLink key={row.id} href={languageHref(row.id, locale, true)}>
                      {`${row.missing} in ${row.name}`}
                    </TextLink>
                  ))}
            </span>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
