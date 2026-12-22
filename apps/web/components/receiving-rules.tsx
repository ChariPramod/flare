'use client';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, CircleX, Ellipsis, FlaskConical, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { api, useAction, useApi } from '../lib/api';
import {
  conditionText,
  rawMessage,
  recipientText,
  rulePattern,
  targetText,
  type ReceivingRule,
  type ReceivingWebhook,
  type RuleCondition,
} from '../lib/receiving';
import { Banner } from './ds/banner';
import { Button, IconButton } from './ds/button';
import { TableTitle } from './ds/data-table';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { EmptyPicture } from './ds/empty-picture';
import { EmptyState } from './ds/empty-state';
import { Menu, MenuContent, MenuItem, MenuTrigger } from './ds/menu';
import { Segment, Segmented } from './ds/segmented';
import { Select, SelectItem } from './ds/select';
import { Switch } from './ds/switch';
import { TagInput } from './ds/tag-input';
import { emailProblem } from './ds/tags';
import { Field, Input } from './ds/text-field';
import { toast } from './ds/toast';
import { ListTable, type ListColumn } from './sending-list';
import { message, ProblemBanner } from './sending-parts';
import styles from './sending.module.css';

const rulesPath = 'platform/emails/receiving/rules';
const webhooksPath = 'platform/webhooks?limit=100';
type Listed<Row> = { data: Row[] };
type Domain = { id: string; name: string };
const ruleId = ({ id }: ReceivingRule) => id;

function useWebhooks() {
  return useApi<Listed<ReceivingWebhook>>(webhooksPath);
}

export function ReceivingRules({ writable, onAdd }: { writable: boolean; onAdd: () => void }) {
  const client = useQueryClient();
  const query = useApi<Listed<ReceivingRule>>(rulesPath);
  const webhooks = useWebhooks().data?.data;
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<unknown>();
  const [testing, setTesting] = useState<ReceivingRule>();
  const [testOpen, setTestOpen] = useState(false);
  const [removing, setRemoving] = useState<ReceivingRule>();
  const [removeOpen, setRemoveOpen] = useState(false);
  const change = async (rule: ReceivingRule) => {
    setBusy(rule.id);
    setError(undefined);
    try {
      await api(`${rulesPath}/${rule.id}`, 'PATCH', { enabled: !rule.enabled });
      await query.refetch();
    } catch (problem) {
      setError(problem);
    } finally {
      setBusy('');
    }
  };
  const target = (rule: ReceivingRule) => targetText(rule, webhooks);
  const columns: ListColumn<ReceivingRule>[] = [
    {
      id: 'recipient',
      header: 'Sent to',
      sortable: true,
      read: recipientText,
      cell: (rule) => <TableTitle title={recipientText(rule)} />,
    },
    {
      id: 'target',
      header: 'Goes to',
      width: 300,
      sortable: true,
      read: target,
      cell: (rule) => (
        <TableTitle
          title={target(rule)}
          detail={rule.forward ? `From ${rule.forward.from}` : undefined}
        />
      ),
    },
    {
      id: 'enabled',
      header: 'State',
      width: 130,
      sortable: true,
      read: (rule) => (rule.enabled ? 'Enabled' : 'Disabled'),
      cell: (rule) => (
        <span className={styles.state}>
          {writable && (
            <Switch
              size="sm"
              aria-label={`Forward ${recipientText(rule)}`}
              checked={rule.enabled}
              disabled={busy === rule.id}
              onCheckedChange={() => void change(rule)}
            />
          )}
          {rule.enabled ? 'Enabled' : 'Disabled'}
        </span>
      ),
    },
    ...(writable
      ? [
          {
            id: 'actions',
            header: 'Actions',
            kind: 'actions' as const,
            width: 64,
            cell: (rule: ReceivingRule) => (
              <Menu>
                <MenuTrigger asChild>
                  <IconButton label={`Actions for ${recipientText(rule)}`} size="sm">
                    <Ellipsis aria-hidden="true" />
                  </IconButton>
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem
                    icon={<FlaskConical size={16} />}
                    onSelect={() => {
                      setTesting(rule);
                      setTestOpen(true);
                    }}
                  >
                    Test rule
                  </MenuItem>
                  <MenuItem
                    icon={<Trash2 size={16} />}
                    tone="danger"
                    onSelect={() => {
                      setRemoving(rule);
                      setRemoveOpen(true);
                    }}
                  >
                    Delete
                  </MenuItem>
                </MenuContent>
              </Menu>
            ),
          },
        ]
      : []),
  ];
  return (
    <>
      <ProblemBanner title="The rule was not changed" error={error} />
      <ListTable
        label="Forwarding rules"
        noun="rules"
        query={query}
        rows={query.data?.data}
        columns={columns}
        rowId={ruleId}
        rowName={recipientText}
        lines={2}
        prefix="forwarding"
        shortcut={null}
        searchLabel="Search forwarding rules…"
        searchText={(rule) => `${rule.recipient} ${target(rule)} ${rule.forward?.from ?? ''}`}
        empty={
          <EmptyState
            picture={<EmptyPicture name="domains" />}
            title="No forwarding rule yet"
            action={
              writable && (
                <Button size="sm" variant="outline" onClick={onAdd}>
                  Add your first rule
                </Button>
              )
            }
          >
            A rule sends received mail on to the addresses or the webhook you choose.
          </EmptyState>
        }
      />
      <Dialog open={testOpen} onOpenChange={setTestOpen}>
        <DialogContent>{testing && <TestRule rule={testing} />}</DialogContent>
      </Dialog>
      <ConfirmDialog
        open={removeOpen}
        onOpenChange={setRemoveOpen}
        title="Delete this rule?"
        description={
          removing &&
          `Mail for ${recipientText(removing)} is no longer sent on to ${target(removing)}. It still arrives here.`
        }
        confirmLabel="Delete rule"
        onConfirm={async () => {
          await api(`${rulesPath}/${removing!.id}`, 'DELETE');
          toast.success('Rule deleted');
          await client.invalidateQueries({ queryKey: ['api', rulesPath] });
        }}
      />
    </>
  );
}

type Received = { id: string; subject: string; rcpt_to: string; status: string };

function TestRule({ rule }: { rule: ReceivingRule }) {
  const recent = useApi<Listed<Received>>('inbound?page=1');
  const emails = recent.data?.data.filter(({ status }) => status === 'parsed').slice(0, 20) ?? [];
  const [chosen, setChosen] = useState('new');
  const [from, setFrom] = useState('customer@example.com');
  const [to, setTo] = useState(rule.recipient.replace(/\*/g, 'test'));
  const [problems, setProblems] = useState({ from: '', to: '' });
  const test = useAction<{ matched: boolean; conditions: RuleCondition[] }>(
    `${rulesPath}/${rule.id}/test`,
    'POST',
    false,
    { successMessage: false },
  );
  const written = chosen === 'new';
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (test.isPending) return;
    if (!written) return test.mutate({ email_id: chosen });
    const sentence = (problem: string | null) => (problem ? `${problem}.` : '');
    const found = {
      from: sentence(emailProblem(from.trim())),
      to: sentence(emailProblem(to.trim())),
    };
    setProblems(found);
    if (found.from || found.to) return;
    test.mutate({ raw: rawMessage(from, to), from: from.trim(), to: to.trim() });
  };
  const edit = (change: (value: string) => void) => (value: string) => {
    change(value);
    test.reset();
  };
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Test rule"
        description={`Find out if the rule for ${recipientText(rule)} runs. Nothing is sent.`}
      />
      <DialogBody>
        <div className={styles.fields}>
          {emails.length > 0 && (
            <Field label="Email">
              <Select value={chosen} onValueChange={edit(setChosen)}>
                <SelectItem value="new">One I describe</SelectItem>
                {emails.map(({ id, subject, rcpt_to }) => (
                  <SelectItem key={id} value={id} hint={rcpt_to}>
                    {subject || '(No subject)'}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          )}
          {written && (
            <>
              <Field label="From" error={problems.from}>
                <Input
                  type="email"
                  autoComplete="off"
                  value={from}
                  onChange={(event) => edit(setFrom)(event.target.value)}
                />
              </Field>
              <Field label="To" error={problems.to}>
                <Input
                  type="email"
                  autoComplete="off"
                  value={to}
                  onChange={(event) => edit(setTo)(event.target.value)}
                />
              </Field>
            </>
          )}
          {test.data && (
            <div className={styles.fields}>
              <Banner
                tone={test.data.matched ? 'sage' : 'amber'}
                title={test.data.matched ? 'The rule runs' : 'The rule does not run'}
              />
              <ul aria-label="Conditions" className={styles.checks}>
                {test.data.conditions.map((condition) => (
                  <li key={condition.condition} data-tone={condition.matched ? 'sage' : 'red'}>
                    {condition.matched ? (
                      <CircleCheck size={16} aria-hidden="true" />
                    ) : (
                      <CircleX size={16} aria-hidden="true" />
                    )}
                    {conditionText(condition)}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ProblemBanner title="The rule was not tested" error={test.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Close</Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={test.isPending}>
          Test
        </Button>
      </DialogFooter>
    </form>
  );
}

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
                  <SelectItem key={hook.id} value={hook.id}>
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
