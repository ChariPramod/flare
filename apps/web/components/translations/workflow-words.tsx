'use client';

import { Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { useApi } from '../../lib/api';
import { FormDialog } from '../audience-parts';
import { base, isLocale, localeName } from '../content-names';
import { EditorSkeleton, Failure, Waiting } from '../content-parts';
import styles from '../content-translations.module.css';
import { useDrafts } from '../drafts';
import { FilterChip, FilterChips } from '../ds/filter-chip';
import { PageHeader, type PageAction } from '../ds/page-header';
import { PageBody } from '../ds/page-layout';
import { Field, Input } from '../ds/text-field';
import { writeAddress } from '../sending-list';
import { ProblemBanner } from '../sending-parts';
import { LanguageEditor } from './language-editor';
import { about, missingText, type Dictionary, type Rights } from './types';

export function WorkflowWords({
  workflow,
  picker,
  writable,
  editable,
}: Rights & { workflow: string; picker: React.ReactNode }) {
  const params = useSearchParams();
  const { confirmNavigation } = useDrafts();
  const query = useApi<Dictionary[]>(`translations/${workflow}`);
  const [adding, setAdding] = useState(false);
  const [localeError, setLocaleError] = useState<string>();
  const dictionaries = query.data ?? [];
  const wanted = params.get('locale') ?? '';
  const other = dictionaries.find((item) => item.locale !== base)?.locale;
  const locale = isLocale(wanted) ? wanted : (other ?? base);
  const baseEntries = dictionaries.find((item) => item.locale === base)?.entries ?? {};
  const locales = [
    base,
    ...dictionaries.map((item) => item.locale).filter((name) => name !== base),
  ];
  if (!locales.includes(locale)) locales.push(locale);
  const show = (next: string) => {
    if (next === locale || !confirmNavigation()) return false;
    writeAddress('', { locale: next, missing: '' }, 'push');
    return true;
  };
  const add: PageAction = {
    label: 'Add a language',
    icon: <Plus size={16} aria-hidden="true" />,
    onSelect: () => setAdding(true),
  };
  const chips = (
    <FilterChips label="Languages">
      {locales.map((name) => {
        const entries = dictionaries.find((item) => item.locale === name)?.entries;
        const missing = Object.keys(baseEntries).filter((key) => !entries?.[key]).length;
        return (
          <FilterChip
            key={name}
            selected={name === locale}
            title={name}
            onSelectedChange={() => show(name)}
          >
            {localeName(name)}
            {name !== base && missing > 0 && (
              <span className={styles.missing}> {missingText(missing)}</span>
            )}
          </FilterChip>
        );
      })}
    </FilterChips>
  );
  return (
    <PageBody>
      {!query.data ? (
        <>
          <PageHeader
            back={{ label: 'All translations', href: '/translations' }}
            title="Translations"
            description={about}
            controls={picker}
          />
          {query.error ? (
            <div className={styles.empty}>
              <Failure
                error={query.error}
                what="These translations"
                onRetry={() => void query.refetch()}
              />
            </div>
          ) : (
            <Waiting>
              <EditorSkeleton height={420} />
            </Waiting>
          )}
        </>
      ) : (
        <LanguageEditor
          key={locale}
          workflow={workflow}
          locale={locale}
          saved={dictionaries.find((item) => item.locale === locale)}
          baseEntries={baseEntries}
          readFailed={query.isError}
          problem={
            <ProblemBanner
              error={query.error}
              title="This may be out of date"
              onRetry={() => void query.refetch()}
            />
          }
          picker={picker}
          chips={chips}
          add={add}
          writable={writable}
          editable={editable}
        />
      )}
      <FormDialog
        open={adding}
        onClose={() => {
          setAdding(false);
          setLocaleError(undefined);
        }}
        title="Add a language"
        description="Write its texts next to English, or import a file. It is saved with its first text."
        submitLabel="Add language"
        submit={(form) => {
          const next = String(form.get('locale')).trim();
          const wrong = isLocale(next)
            ? undefined
            : 'Write a language and a country, such as fr_FR or pt_BR.';
          setLocaleError(wrong);
          if (wrong) return undefined;
          show(next);
          return Promise.resolve();
        }}
      >
        <Field
          label="Language"
          help="Language and country, such as fr_FR for French in France."
          error={localeError}
        >
          <Input
            mono
            name="locale"
            list="common-locales"
            spellCheck={false}
            autoCapitalize="none"
            placeholder="fr_FR"
          />
        </Field>
        <datalist id="common-locales">
          {['fr_FR', 'es_ES', 'pt_BR', 'de_DE', 'it_IT', 'ar_SA', 'nl_NL', 'ja_JP']
            .filter((name) => !locales.includes(name))
            .map((name) => (
              <option key={name} value={name}>
                {localeName(name)}
              </option>
            ))}
        </datalist>
      </FormDialog>
    </PageBody>
  );
}
