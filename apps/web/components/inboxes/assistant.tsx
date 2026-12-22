'use client';
import { useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { api, useApi, type Session } from '../../lib/api';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { Checkbox, CheckboxGroup } from '../ds/checkbox';
import { CodeBlock } from '../ds/code-block';
import { ConfirmDialog } from '../ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { Select, SelectItem } from '../ds/select';
import { Switch } from '../ds/switch';
import { Tab, TabPanel, Tabs, TabsList } from '../ds/tabs';
import { Field } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import { toast } from '../ds/toast';
import { ProblemBanner, ReadOnly, Waiting } from '../sending-parts';
import { answerSamples } from './assistant-samples';
import styles from './assistant.module.css';
import { inboxPath, type Inbox } from './data';
import type { AppliedLabel } from './labels';

const tones = [
  ['concise_professional', 'Short and professional'],
  ['concise_casual', 'Short and casual'],
  ['expanded_professional', 'Detailed and professional'],
  ['expanded_casual', 'Detailed and casual'],
] as const;
const actions = [
  ['draft_reply', 'Write answers'],
  ['add_labels', 'Add labels'],
  ['assign_thread', 'Assign conversations'],
  ['mark_as_spam', 'Move to spam'],
  ['archive', 'Archive'],
  ['move_to_trash', 'Move to the trash'],
] as const;

type Agent = {
  instructions: string | null;
  tone: string | null;
  actions: string[];
  auto_send: boolean;
  include_read: boolean;
};

export function Assistant({
  inbox,
  labels,
  writable,
  open,
  onOpenChange,
}: {
  inbox: Inbox;
  labels: AppliedLabel[];
  writable: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className={styles.drawer}>
        <DrawerHeader
          title="Assistant"
          description="Flare has no AI model of its own. A program you run takes new mail, writes an answer and hands it in here."
        />
        <Loaded
          inbox={inbox}
          labels={labels}
          writable={writable}
          done={() => onOpenChange(false)}
        />
      </DrawerContent>
    </Drawer>
  );
}

function Loaded({
  inbox,
  labels,
  writable,
  done,
}: {
  inbox: Inbox;
  labels: AppliedLabel[];
  writable: boolean;
  done: () => void;
}) {
  const agent = useApi<Agent>(`${inboxPath(inbox.id)}/agent`);
  if (agent.data)
    return (
      <Settings inbox={inbox} labels={labels} agent={agent.data} writable={writable} done={done} />
    );
  return (
    <DrawerBody>
      {agent.error ? (
        <ProblemBanner
          title="The assistant could not be loaded"
          error={agent.error}
          busy={agent.isFetching}
          onRetry={() => void agent.refetch()}
        />
      ) : (
        <Waiting>Loading the assistant…</Waiting>
      )}
    </DrawerBody>
  );
}

function Settings({
  inbox,
  labels,
  agent,
  writable,
  done,
}: {
  inbox: Inbox;
  labels: AppliedLabel[];
  agent: Agent;
  writable: boolean;
  done: () => void;
}) {
  const client = useQueryClient();
  const path = `${inboxPath(inbox.id)}/agent`;
  const [instructions, setInstructions] = useState(agent.instructions ?? '');
  const [tone, setTone] = useState(agent.tone ?? 'any');
  const [allowed, setAllowed] = useState(() =>
    agent.actions.filter((action) => actions.some(([known]) => known === action)),
  );
  const [includeRead, setIncludeRead] = useState(agent.include_read);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>();
  const change = async (values: Partial<Agent>) => {
    await api(path, 'PATCH', values);
    await client.invalidateQueries({ queryKey: ['api'] });
  };
  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await change({
        instructions: instructions.trim() || null,
        tone: tone === 'any' ? null : tone,
        actions: allowed,
        include_read: includeRead,
      });
      toast.success('Assistant saved');
      done();
    } catch (reason) {
      setError(reason);
      setSaving(false);
    }
  };
  const sendAlone = async (on: boolean) => {
    await change({ auto_send: on });
    toast.success(on ? 'Answers now go out without approval' : 'Answers wait for your approval');
  };
  const writes = allowed.includes('draft_reply');
  return (
    <>
      <DrawerBody>
        <div className={styles.stack}>
          {!writable && <ReadOnly>Your role can look at the assistant, not change it.</ReadOnly>}
          <section aria-label="Approval" className={styles.approval} data-alone={agent.auto_send}>
            <Switch
              label="Send without approval"
              description={
                agent.auto_send
                  ? 'Every answer goes to the customer at once. Nobody reads it first.'
                  : 'Off: each answer waits under “To approve” until a person sends it.'
              }
              checked={agent.auto_send}
              disabled={!writable}
              onCheckedChange={(on) => {
                if (on) return setAsking(true);
                setError(undefined);
                sendAlone(false).catch(setError);
              }}
            />
          </section>
          <Field
            label="Instructions"
            help="Your program reads this text before it writes. For example what you promise about refunds."
          >
            <Textarea
              rows={6}
              maxLength={4000}
              disabled={!writable}
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
            />
          </Field>
          <Field label="Tone">
            <Select value={tone} onValueChange={setTone} disabled={!writable}>
              <SelectItem value="any">No preference</SelectItem>
              {tones.map(([value, name]) => (
                <SelectItem key={value} value={value}>
                  {name}
                </SelectItem>
              ))}
            </Select>
          </Field>
          <CheckboxGroup
            legend="What it may do"
            help="Flare refuses whatever is not ticked here, and tells your program what is missing."
          >
            <div className={styles.actions}>
              {actions.map(([value, name]) => (
                <Checkbox
                  key={value}
                  label={name}
                  disabled={!writable}
                  checked={allowed.includes(value)}
                  onCheckedChange={(on) =>
                    setAllowed(
                      on === true ? [...allowed, value] : allowed.filter((item) => item !== value),
                    )
                  }
                />
              ))}
            </div>
          </CheckboxGroup>
          {!writes && (
            <Banner tone="amber" title="It cannot write answers">
              With “Write answers” off, every text your program hands in is refused. The other
              ticked actions still work.
            </Banner>
          )}
          <Checkbox
            label="Also hand over mail that somebody has read"
            description="Your program then also gets read mail that nobody has answered, even if a person is about to answer it."
            disabled={!writable}
            checked={includeRead}
            onCheckedChange={(on) => setIncludeRead(on === true)}
          />
          <Connect inbox={inbox.id} label={labels[0]} includeRead={agent.include_read} />
          <ProblemBanner title="The change was not saved" error={error} />
        </div>
      </DrawerBody>
      {writable && (
        <DrawerFooter>
          <Button variant="outline" disabled={saving} onClick={done}>
            Cancel
          </Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            Save assistant
          </Button>
        </DrawerFooter>
      )}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<Send size={18} aria-hidden="true" />}
        confirmVariant="primary"
        title="Send answers without approval?"
        description={`Whatever your program writes goes to the customer at once, from ${inbox.email_address}. Nobody reads it first and a sent email cannot be taken back. Answers to automatic mail still wait for you, and so does an answer that could not be sent.`}
        confirmLabel="Send without approval"
        cancelLabel="Keep approval"
        onConfirm={() => sendAlone(true)}
      />
    </>
  );
}

function Connect({
  inbox,
  label,
  includeRead,
}: {
  inbox: string;
  label: AppliedLabel | undefined;
  includeRead: boolean;
}) {
  const identity = useApi<{ api_url: string }>('platform/me');
  const session = useApi<Session>('session');
  if (!session.data || (!identity.data && !identity.error)) return null;
  const samples = answerSamples({
    address: identity.data?.api_url ?? '$FLARE_API_URL',
    environment: session.data.principal.environmentId,
    inbox,
    label: label?.id ?? '<label_id>',
  });
  return (
    <section aria-label="Connect your program" className={styles.connect}>
      <Tabs variant="pill" defaultValue="Node" className={styles.connect}>
        <div className={styles.connectHead}>
          <h3>Connect your program</h3>
          <TabsList label="Language">
            {samples.map(({ name }) => (
              <Tab key={name} value={name}>
                {name}
              </Tab>
            ))}
          </TabsList>
        </div>
        <p>
          <code>claim</code> gives it the oldest {includeRead ? 'unanswered' : 'unread'} mail with
          these settings and reserves it for ten minutes. <code>drafts</code> hands in the answer.
          Here <code>labels</code> also adds {label ? `“${label.name}”` : 'one of your labels'},
          which needs “Add labels”.
        </p>
        {samples.map(({ name, code }) => (
          <TabPanel key={name} value={name}>
            <CodeBlock code={code} language={name} />
          </TabPanel>
        ))}
      </Tabs>
    </section>
  );
}
