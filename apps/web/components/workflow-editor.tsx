'use client';

import { Eye, MousePointerClick, Play } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { MissingPage, WaitingPage } from './content-parts';
import { StatusPill } from './ds/badge';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { ConfirmDialog } from './ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from './ds/drawer';
import { EmptyState } from './ds/empty-state';
import { PageHeader } from './ds/page-header';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { PageTrail } from './page-trail';
import { writeAddress } from './sending-list';
import { ProblemBanner } from './sending-parts';
import { RunsPanel } from './workflows/runs-panel';
import { StepForm, type StepTab } from './workflows/step-form';
import { StepIcon } from './workflows/step-icon';
import { StepList } from './workflows/step-list';
import { StepMenu, type StepActions } from './workflows/step-card';
import { StepPicker } from './workflows/step-picker';
import { kindName, newStep, stepKinds } from './workflows/steps';
import { TestPanel } from './workflows/test-panel';
import { useWide } from './workflows/use-wide';
import { TriggerPanel } from './workflows/trigger-panel';
import { maxSteps, useWorkflowDraft } from './workflows/use-workflow-draft';
import { WorkflowCanvas } from './workflows/workflow-canvas';
import { WorkflowSettings } from './workflows/workflow-settings';
import styles from './workflows/workflow-editor.module.css';

const tabs = ['steps', 'trigger', 'runs', 'settings'] as const;

export function WorkflowEditor({
  id,
  editable,
  writable = editable,
}: {
  id: string;
  editable: boolean;
  writable?: boolean;
}) {
  const draft = useWorkflowDraft(id);
  const params = useSearchParams();
  const wide = useWide();
  const tab = tabs.find((name) => name === params.get('tab')) ?? 'steps';
  const [selected, setSelected] = useState<number | null>(0);
  const [focused, setFocused] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);
  const [stepTab, setStepTab] = useState<StepTab>('configure');
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [testing, setTesting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [opened, setOpened] = useState('');
  const wanted = useRef<number | null>(null);
  const { query, workflow, saving, dirty, invalid } = draft;
  const asked = params.get('step') ?? '';
  if (workflow && asked !== opened) {
    setOpened(asked);
    const index = workflow.steps.findIndex((item) => item.stepId === asked);
    if (index >= 0) {
      setSelected(index);
      setFocused(index);
      setStepTab('content');
      setEditing(true);
    }
  }

  useEffect(() => {
    if (wanted.current === null) return;
    const frame = requestAnimationFrame(() => {
      const target = document.querySelector<HTMLElement>(`[data-step="${wanted.current}"]`);
      if (!target) return;
      wanted.current = null;
      target.focus({ preventScroll: wide });
    });
    return () => cancelAnimationFrame(frame);
  });

  if (query.isPending) return <WaitingPage />;
  if (!workflow)
    return (
      <MissingPage
        error={query.error}
        what="workflow"
        list={{ label: 'All workflows', href: '/workflows' }}
        onRetry={() => void query.refetch()}
      />
    );

  const { steps } = workflow;
  const canEdit = editable && !saving;
  const full = steps.length >= maxSteps;
  const at = selected === null || !steps.length ? null : Math.min(selected, steps.length - 1);
  const step = at === null ? undefined : steps[at];
  const land = (index: number) => {
    wanted.current = index;
    setFocused(index);
    setSelected(index);
  };
  const showTab = (next: string) =>
    writeAddress('', {
      tab: next === 'steps' ? '' : next,
      step: '',
      ...(next === 'runs' ? {} : { run: '', status: '', person: '', trigger: '', after: '' }),
    });
  const actions: StepActions = {
    select: (index) => {
      setSelected(index);
      setFocused(null);
      setEditing(true);
    },
    focus: (index) => {
      wanted.current = index;
      setFocused(index);
    },
    add: setInsertAt,
    move: (from, to) => {
      if (!canEdit) return;
      draft.moveStep(from, to);
      land(to);
    },
    copy: (index) => {
      if (!canEdit || full) return;
      draft.copyStep(index);
      land(index + 1);
    },
    remove: (index) => {
      if (!canEdit) return;
      draft.removeStep(index);
      setEditing(false);
      land(Math.max(0, Math.min(index, steps.length - 2)));
    },
  };
  const editStep = (stepId: string) => {
    const index = steps.findIndex((item) => item.stepId === stepId);
    if (index < 0) return;
    setTesting(false);
    showTab('steps');
    setStepTab('content');
    actions.select(index);
  };
  const form = step && at !== null && (
    <StepForm
      step={step}
      index={at}
      draft={draft}
      tab={stepTab}
      onTabChange={setStepTab}
      disabled={!canEdit}
    />
  );
  const problem = draft.error ?? query.error;

  return (
    <div className={styles.editor}>
      <PageTrail items={[{ label: workflow.name || id }]} />
      <Tabs value={tab} onValueChange={showTab} className={styles.tabs}>
        <div className={styles.head}>
          <PageHeader
            title={workflow.name || 'No name yet'}
            description={
              <span className={styles.about}>
                <code>{workflow.workflowId}</code>
                {dirty ? (
                  <>
                    <span>Unsaved changes</span>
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
                  <span>Revision {query.data?.revision ?? 1}</span>
                )}
              </span>
            }
            status={
              <StatusPill tone={workflow.active ? 'sage' : 'neutral'}>
                {workflow.active ? 'Active' : 'Inactive'}
              </StatusPill>
            }
            actions={[
              {
                label: 'Test workflow',
                icon: <Play size={16} aria-hidden="true" />,
                onSelect: () => setTesting(true),
              },
            ]}
            primary={{
              label: 'Save changes',
              disabled: !editable || !dirty || invalid,
              loading: saving,
              onSelect: () => void draft.save(),
            }}
            tabs={
              <TabsList label="Parts of this workflow">
                <Tab value="steps" count={steps.length}>
                  Steps
                </Tab>
                <Tab value="trigger" data-tour="workflows-trigger">
                  Trigger
                </Tab>
                <Tab value="runs" data-tour="workflows-runs">
                  Runs
                </Tab>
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
          {!editable && (
            <Banner tone="neutral" icon={<Eye size={18} />}>
              This workflow is read-only. Make changes in Development and publish them to
              Production.
            </Banner>
          )}
        </div>
        <TabPanel value="steps" className={styles.steps}>
          {wide ? (
            <div className={styles.workspace}>
              <WorkflowCanvas
                id={workflow.workflowId}
                steps={steps}
                selected={at}
                focused={focused}
                editable={canEdit}
                full={full}
                actions={actions}
                onCode={() => showTab('trigger')}
              />
              <aside className={styles.side} aria-label="Selected step" data-tour="workflows-step">
                {step && at !== null ? (
                  <>
                    <div className={styles.sideHead}>
                      <StepIcon type={step.type} />
                      <div className={styles.sideWords}>
                        <h2>{step.name || 'No name yet'}</h2>
                        <p>
                          Step {at + 1} · {kindName(step.type)}
                        </p>
                      </div>
                      <StepMenu
                        step={step}
                        index={at}
                        count={steps.length}
                        editable={canEdit}
                        full={full}
                        actions={actions}
                      />
                    </div>
                    <div className={styles.sideBody}>{form}</div>
                  </>
                ) : (
                  <EmptyState
                    size="compact"
                    icon={<MousePointerClick />}
                    title="Build your first step"
                  >
                    Choose a message or an action to start this workflow.
                  </EmptyState>
                )}
              </aside>
            </div>
          ) : (
            <div className={styles.phone}>
              <StepList
                id={workflow.workflowId}
                steps={steps}
                editable={canEdit}
                full={full}
                actions={actions}
                onCode={() => showTab('trigger')}
              />
              <Drawer open={editing && Boolean(step)} onOpenChange={setEditing}>
                <DrawerContent aria-describedby={undefined}>
                  <DrawerHeader
                    title={step?.name || 'No name yet'}
                    actions={
                      step &&
                      at !== null && (
                        <StepMenu
                          step={step}
                          index={at}
                          count={steps.length}
                          editable={canEdit}
                          full={full}
                          actions={actions}
                        />
                      )
                    }
                  />
                  <DrawerBody>{form}</DrawerBody>
                </DrawerContent>
              </Drawer>
            </div>
          )}
        </TabPanel>
        <TabPanel value="trigger" className={styles.scroll}>
          <div className={styles.inner}>
            <TriggerPanel
              id={workflow.workflowId}
              workflow={workflow}
              revision={query.data?.revision ?? 1}
              onEdit={editStep}
              onTab={showTab}
            />
          </div>
        </TabPanel>
        <TabPanel value="runs" className={styles.scroll}>
          <div className={styles.inner}>
            <RunsPanel workflow={id} writable={writable} onTest={() => setTesting(true)} />
          </div>
        </TabPanel>
        <TabPanel value="settings" className={styles.scroll}>
          <div className={styles.inner}>
            <WorkflowSettings
              workflow={workflow}
              raw={draft.raw.schema}
              disabled={!canEdit}
              onChange={draft.change}
              onRawChange={(text) => draft.setRaw('schema', text)}
            />
          </div>
        </TabPanel>
      </Tabs>
      <StepPicker
        open={insertAt !== null}
        kinds={stepKinds}
        description="Choose what happens at this point of the workflow."
        onClose={() => setInsertAt(null)}
        onPick={(type) => {
          const index = insertAt ?? steps.length;
          draft.addStep(index, newStep(type));
          setInsertAt(null);
          setSelected(index);
          setFocused(null);
          setStepTab('content');
          setEditing(true);
        }}
      />
      <TestPanel
        open={testing}
        id={id}
        workflow={workflow}
        dirty={dirty || invalid}
        invalid={invalid}
        saving={saving}
        onSave={() => void draft.save()}
        onEdit={editStep}
        onOpenRun={(run) => {
          setTesting(false);
          writeAddress('', { tab: 'runs', run });
        }}
        onClose={() => setTesting(false)}
      />
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title="Discard your changes?"
        description="This brings back the saved workflow. What you changed since then is gone."
        confirmLabel="Discard changes"
        cancelLabel="Keep editing"
        onConfirm={draft.discard}
      />
    </div>
  );
}
