'use client';
import { Mail } from 'lucide-react';
import { useState } from 'react';
import { api, useApi } from '../lib/api';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import { Skeleton, SkeletonSwap } from './ds/skeleton';
import { EntryPage } from './public-entry';
import entry from './public-entry.module.css';

type Preferences = {
  email: string;
  unsubscribed: boolean;
  topics: { id: string; name: string; description: string; enabled: boolean }[];
};
type Choices = { unsubscribed: boolean; topics: Record<string, boolean> };

const words = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function PreferencePage({ token }: { token: string }) {
  return <Preferences key={token} path={`preferences/${encodeURIComponent(token)}`} />;
}

function Preferences({ path }: { path: string }) {
  const query = useApi<Preferences>(path);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [draft, setDraft] = useState<Choices>();
  const { data } = query;
  const choices =
    draft ??
    (data && {
      unsubscribed: data.unsubscribed,
      topics: Object.fromEntries(data.topics.map((topic) => [topic.id, topic.enabled])),
    });
  const change = (next: Choices) => {
    setSaved(false);
    setDraft(next);
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setSaved(false);
    setError(undefined);
    setDraft(choices);
    try {
      await api(path, 'PATCH', choices);
      setSaved(true);
      await query.refetch();
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy(false);
    }
  };
  const problem = error || (!saved && query.error);
  return (
    <EntryPage
      home={false}
      size="wide"
      icon={<Mail size={18} />}
      title="Email preferences"
      description={
        data ? (
          <>
            Choose the updates you want at <strong>{data.email}</strong>.
          </>
        ) : (
          'Choose the updates you want to receive.'
        )
      }
    >
      <SkeletonSwap
        loading={query.isPending}
        label="Loading your preferences"
        skeleton={
          <div className={entry.form}>
            <Skeleton height={44} />
            <Skeleton height={44} />
            <Skeleton shape="pill" height={44} />
          </div>
        }
      >
        {data && choices ? (
          <form
            method="post"
            className={entry.form}
            aria-busy={busy || undefined}
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className={entry.choices}>
              {data.topics.map((topic) => (
                <Checkbox
                  key={topic.id}
                  name={topic.id}
                  label={topic.name}
                  description={topic.description || undefined}
                  disabled={busy}
                  checked={choices.topics[topic.id] ?? false}
                  onCheckedChange={(checked) =>
                    change({
                      ...choices,
                      topics: { ...choices.topics, [topic.id]: checked === true },
                    })
                  }
                />
              ))}
              <Checkbox
                name="unsubscribed"
                label="Unsubscribe from all marketing emails"
                description="You receive none of the topics above. Account emails, such as receipts, still arrive."
                disabled={busy}
                checked={choices.unsubscribed}
                onCheckedChange={(checked) =>
                  change({ ...choices, unsubscribed: checked === true })
                }
              />
            </div>
            {Boolean(problem) && <Banner tone="red">{words(problem)}</Banner>}
            {saved && (
              <Banner tone="sage">
                Your preferences have been saved.
                {query.error &&
                  ' The latest view could not be refreshed; your submitted choices are retained.'}
              </Banner>
            )}
            <Button type="submit" variant="primary" size="lg" className={entry.wide} loading={busy}>
              Save preferences
            </Button>
          </form>
        ) : (
          <div className={entry.form}>
            {Boolean(problem) && <Banner tone="red">{words(problem)}</Banner>}
            <Button
              variant="outline"
              size="lg"
              className={entry.wide}
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              Retry preferences
            </Button>
          </div>
        )}
      </SkeletonSwap>
    </EntryPage>
  );
}
