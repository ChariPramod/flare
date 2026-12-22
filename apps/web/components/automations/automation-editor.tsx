'use client';

import { CircleStop, Code, Copy, Eye, FlaskConical, Power, Zap } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useAction, useApi } from '../../lib/api';
import { MissingPage, WaitingPage } from '../content-parts';
import { useDrafts } from '../drafts';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { ConfirmDialog } from '../ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from '../ds/drawer';
import { PageHeader } from '../ds/page-header';
import { Tab, TabPanel, Tabs, TabsList } from '../ds/tabs';
import { PageTrail } from '../page-trail';
import { writeAddress } from '../sending-list';
import { ProblemBanner } from '../sending-parts';
import { StepIcon } from '../workflows/step-icon';
import { StepPicker } from '../workflows/step-picker';
import { kindName } from '../workflows/steps';
import { useWide } from '../workflows/use-wide';
import styles from '../workflows/workflow-editor.module.css';
import { AutomationResults } from './automation-results';
import { AutomationRuns } from './automation-runs';
import { AutomationSettings } from './automation-settings';
import { AutomationTest } from './automation-test';
import {
  copyStep,
  insertStep,
  isPlain,
  maxSteps,
  newStep,
  sequenceKinds,
  stepAbove,
  stepBelow,
  triggerId,
  type Place,
} from './sequence';
import { SequenceCanvas } from './sequence-canvas';
import { SequenceMenu, type SequenceActions, type SequenceView } from './sequence-card';
import { SequenceForm, TriggerForm, type TemplateRow } from './sequence-form';
import { SequenceList } from './sequence-list';
import { AutomationStatus } from './status';
import { StartFromCode } from './start-from-code';
import { StopDialog } from './stop-dialog';
import { useAutomationDraft } from './use-automation-draft';

const tabs = ['steps', 'runs', 'results', 'settings'] as const;

export function AutomationEditor({
  id,
  editable: allowed,
  writable,
}: {
  id: string;
  editable: boolean;
  writable: boolean;
}) {
  const draft = useAutomationDraft(id);
  const drafts = useDrafts();
  const router = useRouter();
  const params = useSearchParams();
  const wide = useWide();
  const templates = useApi<TemplateRow[]>('templates');
  const duplicate = useAction<{ id: string }>(
    `platform/automations/${id}/duplicate`,
    'POST',
    false,
    {
      successMessage: 'Copy made. It is paused.',
    },
  );
  const remove = useAction(`platform/automations/${id}`, 'DELETE', false, {
    successMessage: 'Automation deleted',
  });
  const tab = tabs.find((name) => name === params.get('tab')) ?? 'steps';
  const [chosen, setChosen] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState<Place | null>(null);
  const [testing, setTesting] = useState(false);
  const [coding, setCoding] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const wanted = useRef<string | null>(null);
  const { query, row, definition, problems, dirty, saving, invalid } = draft;

  useEffect(() => {
    if (wanted.current === null) return;
    const selector = `[data-step="${CSS.escape(wanted.current)}"]`;
    const frame = requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(selector);
      if (!target) return;
      wanted.current = null;
      target.focus({ preventScroll: wide });
    });
    return () => cancelAnimationFrame(frame);
  });

  if (query.isPending) return <WaitingPage />;
  if (!row || !definition)
    return (
      <MissingPage
        error={query.error}
        what="automation"
        list={{ label: 'All automations', href: '/automations' }}
        onRetry={() => void query.refetch()}
      />
    );

  const plain = isPlain(definition);
  const editable = allowed && plain;
  const canEdit = editable && !saving;
  const { steps } = definition;
  const known = chosen === triggerId || steps.some((step) => step.id === chosen);
  const selected = known ? chosen : (definition.entry ?? triggerId);
  const step = steps.find((item) => item.id === selected);
  const rows = templates.data ?? [];
  const land = (stepId: string) => {
    wanted.current = stepId;
    setFocused(stepId);
    setChosen(stepId);
  };
  const showTab = (next: string) =>
    writeAddress('', {
      tab: next === 'steps' ? '' : next,
      ...(next === 'runs' ? {} : { run: '', status: '', contact_id: '' }),
    });
  const actions: SequenceActions = {
    select: (stepId) => {
      setChosen(stepId);
      setFocused(null);
      setEditing(true);
    },
    focus: (stepId) => {
      wanted.current = stepId;
      setFocused(stepId);
    },
    add: setAdding,
    up: (stepId) => {
      if (!canEdit || !stepAbove(definition, stepId)) return;
      draft.moveUp(stepId);
      land(stepId);
    },
    down: (stepId) => {
      const below = canEdit && stepBelow(definition, stepId);
      if (!below) return;
      draft.moveUp(below.id);
      land(stepId);
    },
    copy: (stepId) => {
      const copy = canEdit && steps.length < maxSteps && copyStep(definition, stepId);
      if (!copy) return;
      draft.replace(copy.definition);
      land(copy.id);
    },
    remove: (stepId) => {
      if (!canEdit || steps.length === 1) return;
      const before = steps.find((item) =>
        [item.next, item.then, item.else, item.on_timeout].includes(stepId),
      );
      draft.remove(stepId);
      setEditing(false);
      land(before?.id ?? triggerId);
    },
  };
  const view: SequenceView = {
    definition,
    problems,
    templates: new Map(rows.map((template) => [template.id, template.name])),
    selected: wide ? selected : null,
    editable: canEdit,
    canAdd: canEdit && steps.length < maxSteps,
  };
  const form = step ? (
    <SequenceForm key={step.id} step={step} draft={draft} templates={rows} disabled={!canEdit} />
  ) : (
    <TriggerForm draft={draft} disabled={!canEdit} />
  );
  const heading = step ? step.name || 'No name yet' : 'What starts it';
  const menu = step && <SequenceMenu id={step.id} view={view} actions={actions} />;
  const problem = draft.error ?? query.error;
  const missing = problems.size;

  return (
    <div className={styles.editor}>
      <PageTrail items={[{ label: draft.name || row.identifier }]} />
      <Tabs value={tab} onValueChange={showTab} className={styles.tabs}>
        <div className={styles.head}>
          <PageHeader
            title={draft.name || 'No name yet'}
            description={
              <span className={styles.about}>
                <code>{row.identifier}</code>
                {dirty ? (
                  <>
                    <span>
                      {missing
                        ? `Unsaved changes, ${missing} ${missing === 1 ? 'step' : 'steps'} to finish`
                        : 'Unsaved changes'}
                    </span>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={saving}
                      onClick={() => setDiscarding(true)}
                    >
                      Discard changes
                    </Button>
                  </>
                ) : (
                  <span>Revision {row.revision}</span>
                )}
              </span>
            }
            status={<AutomationStatus automation={row} />}
            actions={[
              {
                label: 'Test',
                icon: <FlaskConical size={16} aria-hidden="true" />,
                onSelect: () => setTesting(true),
              },
              ...(row.enabled
                ? [
                    {
                      label: 'Stop',
                      icon: <CircleStop size={16} aria-hidden="true" />,
                      disabled: !writable || saving,
                      onSelect: () => setStopping(true),
                    },
                  ]
                : [
                    {
                      label: dirty ? 'Save and turn on' : 'Turn on',
                      icon: <Power size={16} aria-hidden="true" />,
                      disabled: !canEdit || invalid,
                      onSelect: () => void draft.save(true),
                    },
                  ]),
              {
                label: 'Start from code',
                icon: <Code size={16} aria-hidden="true" />,
                onSelect: () => setCoding(true),
              },
              {
                label: 'Duplicate',
                icon: <Copy size={16} aria-hidden="true" />,
                disabled: !allowed,
                loading: duplicate.isPending,
                onSelect: () => {
                  if (!drafts.confirmNavigation()) return;
                  duplicate.mutate(
                    {},
                    { onSuccess: (copy) => router.push(`/automations/${copy.id}`) },
                  );
                },
              },
            ]}
            primary={{
              label: 'Save changes',
              disabled: !editable || !dirty || invalid,
              loading: saving,
              onSelect: () => void draft.save(),
            }}
            tabs={
              <TabsList label="Parts of this automation" data-tour="automations-parts">
                <Tab value="steps" count={steps.length}>
                  Steps
                </Tab>
                <Tab value="runs">Runs</Tab>
                <Tab value="results">Results</Tab>
                <Tab value="settings">Settings</Tab>
              </TabsList>
            }
          />
          {problem ? (
            <ProblemBanner
              title={draft.error ? 'Your changes are not saved' : 'This may be out of date'}
              error={problem}
              onRetry={() => void (draft.error ? draft.save() : query.refetch())}
              busy={saving || query.isFetching}
            />
          ) : null}
          {duplicate.error && (
            <ProblemBanner title="The copy was not made" error={duplicate.error} />
          )}
          {!allowed ? (
            <Banner tone="neutral" icon={<Eye size={18} />}>
              This automation is read-only. Make changes in Development and publish them to
              Production.
            </Banner>
          ) : (
            !plain && (
              <Banner tone="neutral" icon={<Eye size={18} />}>
                This automation has steps that only the API can change. You can look at it, test it
                and stop it here.
              </Banner>
            )
          )}
        </div>
        <TabPanel value="steps" className={styles.steps}>
          {wide ? (
            <div className={styles.workspace}>
              <SequenceCanvas view={view} focused={focused} actions={actions} />
              <aside
                className={styles.side}
                aria-label="Selected step"
                data-tour="automations-step"
              >
                <div className={styles.sideHead}>
                  {step ? <StepIcon type={step.type} /> : <Zap size={16} aria-hidden="true" />}
                  <div className={styles.sideWords}>
                    <h2>{heading}</h2>
                    <p>{step ? kindName(step.type) : 'Trigger'}</p>
                  </div>
                  {menu}
                </div>
                <div className={styles.sideBody}>{form}</div>
              </aside>
            </div>
          ) : (
            <div className={styles.phone}>
              <SequenceList view={view} actions={actions} />
              <Drawer open={editing} onOpenChange={setEditing}>
                <DrawerContent aria-describedby={undefined}>
                  <DrawerHeader title={heading} actions={menu} />
                  <DrawerBody>{form}</DrawerBody>
                </DrawerContent>
              </Drawer>
            </div>
          )}
        </TabPanel>
        <TabPanel value="runs" className={styles.scroll}>
          <div className={styles.inner}>
            <AutomationRuns
              id={id}
              definition={row.definition}
              writable={writable}
              onTest={() => setTesting(true)}
            />
          </div>
        </TabPanel>
        <TabPanel value="results" className={styles.scroll}>
          <div className={styles.inner}>
            <AutomationResults id={id} definition={row.definition} />
          </div>
        </TabPanel>
        <TabPanel value="settings" className={styles.scroll}>
          <div className={styles.inner}>
            <AutomationSettings
              draft={draft}
              disabled={!canEdit}
              onDelete={allowed ? () => setDeleting(true) : undefined}
            />
          </div>
        </TabPanel>
      </Tabs>
      <StepPicker
        open={adding !== null}
        kinds={sequenceKinds}
        description="Choose what happens at this point of the automation."
        onClose={() => setAdding(null)}
        onPick={(type) => {
          const added = newStep(type, {
            from: steps.find((item) => item.from)?.from,
            template: rows.find((template) => !template.archived),
          });
          draft.replace(insertStep(definition, adding ?? { from: null, branch: 'next' }, added));
          setAdding(null);
          setChosen(added.id);
          setFocused(null);
          setEditing(true);
        }}
      />
      <AutomationTest
        open={testing}
        id={id}
        definition={row.definition}
        enabled={row.enabled}
        writable={writable}
        dirty={dirty}
        saving={saving}
        invalid={invalid}
        onSave={() => void draft.save()}
        onEdit={(stepId) => {
          setTesting(false);
          showTab('steps');
          actions.select(stepId);
        }}
        onOpenRun={(run) => {
          setTesting(false);
          writeAddress('', { tab: 'runs', run });
        }}
        onClose={() => setTesting(false)}
      />
      <StartFromCode
        definition={row.definition}
        enabled={row.enabled}
        open={coding}
        onOpenChange={setCoding}
      />
      {stopping && <StopDialog id={id} onClose={() => setStopping(false)} />}
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title="Discard your changes?"
        description="This brings back the saved automation. What you changed since then is gone."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={draft.discard}
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this automation?"
        description="Its runs stop, and its history and results are deleted. This cannot be undone."
        confirmLabel="Delete automation"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await remove.mutateAsync(undefined);
          draft.discard();
          router.push('/automations');
        }}
      />
    </div>
  );
}
