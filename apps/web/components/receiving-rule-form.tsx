'use client';
import { useState, type FormEvent } from 'react';
import { useAction } from '../lib/api';
import { rulePattern } from '../lib/receiving';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { Segment, Segmented } from './ds/segmented';
import { Select, SelectItem } from './ds/select';
import { TagInput } from './ds/tag-input';
import { emailProblem } from './ds/tags';
import { Field, Input } from './ds/text-field';
import { rulesPath, useWebhooks } from './receiving-rule-data';
import { message, ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

type Domain = { id: string; name: string };

export function AddRule({
  open,
  onOpenChange,
  domains,
  loaded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  domains: Domain[];
  loaded: boolean;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <DialogContent>
        <RuleForm
          domains={domains}
          loaded={loaded}
          onPending={setPending}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

const noProblems = { recipient: '', sender: '', destinations: '', webhook: '' };

function RuleForm({
  domains,
  loaded,
  onPending,
  onDone,
}: {
  domains: Domain[];
  loaded: boolean;
  onPending: (pending: boolean) => void;
  onDone: () => void;
}) {
  const create = useAction(rulesPath, 'POST', false, { successMessage: 'Forwarding rule created' });
  const webhooks = useWebhooks();
  const [chosen, setChosen] = useState('');
  const [recipient, setRecipient] = useState('');
  const [kind, setKind] = useState('forward');
  const [sender, setSender] = useState('');
  const [destinations, setDestinations] = useState<string[]>([]);
  const [webhook, setWebhook] = useState('');
  const [problems, setProblems] = useState(noProblems);
  const domain = chosen || domains[0]?.name || '';
  const forwards = kind === 'forward';
  const hooks = webhooks.data?.data ?? [];
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending || !domain) return;
    const { pattern, problem } = rulePattern(recipient, domain);
    const wrongSender = sender.trim() ? emailProblem(sender.trim()) : 'Enter a verified sender';
    const found = {
      recipient: problem,
      sender: forwards && wrongSender ? `${wrongSender}.` : '',
      destinations: !forwards
        ? ''
        : !destinations.length
          ? 'Add at least one address.'
          : destinations.some(emailProblem)
            ? 'Correct the addresses in red.'
            : '',
      webhook: forwards || webhook ? '' : 'Choose a webhook.',
    };
    setProblems(found);
    if (Object.values(found).some(Boolean)) return;
    onPending(true);
    try {
      await create.mutateAsync({
        recipient: pattern,
        ...(forwards
          ? { forward: { from: sender.trim(), to: destinations } }
          : { webhook_id: webhook }),
      });
      onDone();
    } catch {
      return;
    } finally {
      onPending(false);
    }
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Add forwarding rule"
        description="Received mail still arrives here. The rule also sends it on."
        closeDisabled={create.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          {loaded && !domains.length && (
            <Banner
              tone="amber"
              title="No domain receives email yet"
              action={
                <Button size="sm" variant="outline" href="/domains">
                  Open domains
                </Button>
              }
            >
              Enable receiving on a domain before adding a rule.
            </Banner>
          )}
          {domains.length > 1 && (
            <Field label="Receiving domain">
              <Select value={domain} onValueChange={setChosen}>
                {domains.map(({ id, name }) => (
                  <SelectItem key={id} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          )}
          <Field
            label="Sent to"
            help="Leave it empty for every address. A * stands for any text, as in ticket-*."
            error={problems.recipient}
          >
            <Input
              name="recipient"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              placeholder="support"
              value={recipient}
              suffix={domain && `@${domain}`}
              onChange={(event) => setRecipient(event.target.value)}
            />
          </Field>
          <Segmented block label="Goes to" value={kind} onValueChange={setKind}>
            <Segment value="forward">Email addresses</Segment>
            <Segment value="webhook">A webhook</Segment>
          </Segmented>
          {forwards ? (
            <>
              <Field label="Destinations" error={problems.destinations}>
                <TagInput
                  label="Destinations"
                  values={destinations}
                  onValuesChange={setDestinations}
                />
              </Field>
              <Field
                label="Forward as"
                help="An address on a domain you verified for sending. Automatic messages are not forwarded, to avoid loops."
                error={problems.sender}
              >
                <Input
                  name="sender"
                  type="email"
                  autoComplete="off"
                  value={sender}
                  onChange={(event) => setSender(event.target.value)}
                />
              </Field>
            </>
          ) : hooks.length || webhooks.isPending ? (
            <Field
              label="Webhook"
              help="It gets an email.received event for each message."
              error={problems.webhook}
            >
              <Select value={webhook} onValueChange={setWebhook}>
                {hooks.map((hook) => (
                  <SelectItem
                    key={hook.id}
                    value={hook.id}
                    hint={hook.name ? hook.endpoint.replace(/^https?:\/\//, '') : undefined}
                  >
                    {hook.name || hook.endpoint}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          ) : (
            <Banner
              tone={webhooks.error ? 'red' : 'amber'}
              title={
                webhooks.error ? 'The webhooks could not be loaded' : 'You have no webhook yet'
              }
              action={
                <Button size="sm" variant="outline" href="/webhooks">
                  Open webhooks
                </Button>
              }
            >
              {webhooks.error
                ? message(webhooks.error)
                : 'Create one, then come back to this rule.'}
            </Banner>
          )}
          <ProblemBanner title="The rule was not created" error={create.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={create.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={create.isPending} disabled={!domain}>
          Create rule
        </Button>
      </DialogFooter>
    </form>
  );
}
