'use client';
import { KeyRound, Plus } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { api, useAction, useApi, type Session } from '../lib/api';
import { momentText } from './campaign-model';
import { Badge, StatusPill } from './ds/badge';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import { CodeBlock } from './ds/code-block';
import { CopyButton } from './ds/copy-button';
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
import { PageHeader } from './ds/page-header';
import { PageBody } from './ds/page-layout';
import { SecretOnce } from './ds/secret-once';
import { Segment, Segmented } from './ds/segmented';
import { Select, SelectItem } from './ds/select';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { Field, Input } from './ds/text-field';
import { toast } from './ds/toast';
import { ListTable, writeAddress, type ListColumn } from './sending-list';
import { ProblemBanner, ReadOnly, When } from './sending-parts';
import { firstRequest } from './settings-samples';
import { focusFirstField } from './first-field';
import styles from './settings.module.css';

type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  permission: string;
  domain_id: string | null;
  allow_publish?: boolean;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};
type NewKey = ApiKey & { token: string };
type Domain = { id: string; name: string; status?: string; sending?: boolean };

const access: Record<string, string> = {
  full_access: 'Full access',
  sending_access: 'Sending only',
};
const everyDomain = 'all';

export function ApiKeys({
  session,
  canManage,
  canPublish,
}: {
  session: Session;
  canManage: boolean;
  canPublish: boolean;
}) {
  const params = useSearchParams();
  const [opened, setOpened] = useState(false);
  const creating = canManage && (opened || params.get('create') === '1');
  const change = (open: boolean) => {
    setOpened(open);
    if (!open) writeAddress('', { create: '' });
  };
  return (
    <PageBody>
      <PageHeader
        title="API keys"
        description="Give your applications the access they need."
        primary={
          canManage
            ? {
                label: 'Create API key',
                icon: <Plus size={16} aria-hidden="true" />,
                onSelect: () => change(true),
              }
            : undefined
        }
      />
      {canManage ? (
        <KeyList onCreate={() => change(true)} />
      ) : (
        <ReadOnly>
          Viewers cannot see API keys. Ask an owner or admin for the editor role if you need one.
        </ReadOnly>
      )}
      <CreateKey session={session} canPublish={canPublish} open={creating} onOpenChange={change} />
    </PageBody>
  );
}

function KeyList({ onCreate }: { onCreate: () => void }) {
  const query = useApi<ApiKey[]>('api-keys');
  const domains = useApi<Domain[]>('domains');
  const [shown, setShown] = useState('active');
  const [revoking, setRevoking] = useState<ApiKey>();
  const [asking, setAsking] = useState(false);
  const domainName = ({ domain_id }: ApiKey) =>
    domain_id
      ? (domains.data?.find(({ id }) => id === domain_id)?.name ?? 'One domain')
      : 'All domains';
  const rows = query.data;
  const active = (rows ?? []).filter(({ revoked_at }) => !revoked_at).length;
  const columns: ListColumn<ApiKey>[] = [
    {
      id: 'name',
      header: 'Name',
      sortable: true,
      read: ({ name }) => name,
      cell: (key) => (
        <TableTitle
          title={key.name}
          detail={<span className={styles.code}>{key.prefix}…</span>}
          leading={<KeyRound size={16} aria-hidden="true" className={styles.leading} />}
        />
      ),
    },
    {
      id: 'permission',
      header: 'Access',
      width: 200,
      cell: (key) => (
        <span className={styles.buttons}>
          {access[key.permission] ?? key.permission}
          {key.allow_publish && <Badge>Can publish</Badge>}
        </span>
      ),
    },
    { id: 'domain', header: 'Domain', width: 180, cell: domainName },
    {
      id: 'last_used_at',
      header: 'Last used',
      width: 132,
      sortable: true,
      firstSort: 'descending',
      read: ({ last_used_at }) => (last_used_at ? Date.parse(last_used_at) : 0),
      cell: ({ last_used_at }) => (last_used_at ? <When at={last_used_at} /> : 'Never'),
    },
    {
      id: 'created_at',
      header: 'Created',
      width: 132,
      sortable: true,
      firstSort: 'descending',
      read: ({ created_at }) => Date.parse(created_at),
      cell: ({ created_at }) => <When at={created_at} />,
    },
    {
      id: 'revoke',
      header: 'Revoke',
      kind: 'actions',
      width: 112,
      cell: (key) =>
        key.revoked_at ? (
          <StatusPill tone="neutral">Revoked</StatusPill>
        ) : (
          <Button
            size="xs"
            variant="danger-outline"
            aria-label={`Revoke ${key.name}`}
            onClick={() => {
              setRevoking(key);
              setAsking(true);
            }}
          >
            Revoke
          </Button>
        ),
    },
  ];
  return (
    <>
      <ListTable
        label="API keys"
        noun="keys"
        lines={2}
        query={query}
        rows={rows}
        columns={columns}
        rowId={({ id }) => id}
        rowName={({ name }) => name}
        searchLabel="Search API keys…"
        searchText={(key) =>
          `${key.name} ${key.prefix} ${access[key.permission] ?? key.permission} ${domainName(key)}`
        }
        filters={
          Boolean(rows?.length) && (
            <Segmented label="Keys to show" size="sm" value={shown} onValueChange={setShown}>
              <Segment value="active" count={active}>
                Active
              </Segment>
              <Segment value="revoked" count={(rows?.length ?? 0) - active}>
                Revoked
              </Segment>
            </Segmented>
          )
        }
        keep={({ revoked_at }) => Boolean(revoked_at) === (shown === 'revoked')}
        filtered
        onClearFilters={() => setShown('active')}
        empty={
          <EmptyState
            picture={<EmptyPicture name="keys" />}
            title="No API key yet"
            action={
              <Button size="sm" variant="primary" onClick={onCreate}>
                Create your first key
              </Button>
            }
          >
            An API key lets your application send email through Flare.
          </EmptyState>
        }
      />
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<KeyRound size={18} aria-hidden="true" />}
        title={`Revoke “${revoking?.name}”?`}
        description={
          <>
            Every application that uses this key ({revoking?.prefix}…) is refused from its next
            request, and a revoked key cannot be brought back.{' '}
            {revoking?.last_used_at
              ? `It was last used ${momentText(revoking.last_used_at)}.`
              : 'It has never been used.'}
          </>
        }
        confirmLabel="Revoke key"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await api(`api-keys/${revoking!.id}`, 'DELETE');
          await query.refetch();
          toast.success('API key revoked');
        }}
      />
    </>
  );
}

function CreateKey({
  session,
  canPublish,
  open,
  onOpenChange,
}: {
  session: Session;
  canPublish: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [created, setCreated] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        onOpenAutoFocus={focusFirstField}
        size={created ? 'wide' : 'default'}
        onInteractOutside={(event) => {
          if (created) event.preventDefault();
        }}
      >
        <KeyForm
          session={session}
          canPublish={canPublish}
          onBusy={setBusy}
          onCreated={setCreated}
        />
      </DialogContent>
    </Dialog>
  );
}

function KeyForm({
  session,
  canPublish,
  onBusy,
  onCreated,
}: {
  session: Session;
  canPublish: boolean;
  onBusy: (busy: boolean) => void;
  onCreated: (created: boolean) => void;
}) {
  const domains = useApi<Domain[]>('domains');
  const create = useAction<NewKey>('api-keys', 'POST', false, {
    successMessage: 'API key created',
  });
  const [name, setName] = useState('');
  const [problem, setProblem] = useState('');
  const [permission, setPermission] = useState('sending_access');
  const [domain, setDomain] = useState(everyDomain);
  const [publish, setPublish] = useState(false);
  const sending = permission === 'sending_access';
  const environment = session.organizations
    .find(({ id }) => id === session.principal.orgId)
    ?.environments.find(({ id }) => id === session.principal.environmentId);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    if (!name.trim()) return setProblem('Name the application that will use this key.');
    onBusy(true);
    create.mutate(
      {
        name: name.trim(),
        permission,
        domain_id: sending && domain !== everyDomain ? domain : undefined,
        allow_publish: !sending && publish,
      },
      { onSuccess: () => onCreated(true), onSettled: () => onBusy(false) },
    );
  };
  if (create.data)
    return (
      <SaveKey
        created={create.data}
        environment={environment?.name ?? 'this environment'}
        session={session}
        domains={domains.data ?? []}
        onLeave={() => onCreated(false)}
      />
    );
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Create an API key"
        description={`It works in ${environment?.name ?? 'this environment'} only. What it may do is fixed once it is created.`}
        closeDisabled={create.isPending}
      />
      <DialogBody>
        <div className={styles.fields}>
          <Field label="Name" error={problem}>
            <Input
              autoComplete="off"
              maxLength={120}
              placeholder="Production application"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setProblem('');
              }}
            />
          </Field>
          <Field
            label="Permission"
            help={
              sending
                ? 'Sends email and nothing else. Right for most applications.'
                : 'Reads and changes everything in this environment, contacts included.'
            }
          >
            <Select value={permission} onValueChange={setPermission}>
              <SelectItem value="sending_access">Sending only</SelectItem>
              <SelectItem value="full_access">Full access</SelectItem>
            </Select>
          </Field>
          {sending && (
            <Field label="Domain" help="Limit the key to one sending domain, if you can.">
              <Select value={domain} onValueChange={setDomain}>
                <SelectItem value={everyDomain}>All domains</SelectItem>
                {domains.data?.map(({ id, name: label }) => (
                  <SelectItem key={id} value={id}>
                    {label}
                  </SelectItem>
                ))}
              </Select>
            </Field>
          )}
          {!sending && canPublish && (
            <Checkbox
              label="Allow publication"
              description="Let this key publish changes from Development to Production."
              checked={publish}
              onCheckedChange={(checked) => setPublish(checked === true)}
            />
          )}
          <ProblemBanner title="The key was not created" error={create.error} />
        </div>
      </DialogBody>
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline" disabled={create.isPending}>
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" variant="primary" loading={create.isPending}>
          Create key
        </Button>
      </DialogFooter>
    </form>
  );
}

function SaveKey({
  created,
  environment,
  session,
  domains,
  onLeave,
}: {
  created: NewKey;
  environment: string;
  session: Session;
  domains: Domain[];
  onLeave: () => void;
}) {
  const domain =
    domains.find(({ id }) => id === created.domain_id) ??
    domains.find(({ status, sending }) => status === 'verified' && sending !== false);
  const samples = firstRequest({
    environment: session.principal.environmentId,
    from: `hello@${domain?.name ?? 'yourcompany.com'}`,
    to: session.user.email,
  });
  return (
    <>
      <DialogHeader
        title="Save your API key"
        description={`“${created.name}” is ready in ${environment}. This is the only time the full key is shown.`}
      />
      <DialogBody>
        <div className={styles.stack}>
          <SecretOnce label="API key" value={created.token} prefix={created.prefix} />
          <section aria-label="Send your first email" className={styles.samples}>
            <Tabs variant="pill" defaultValue="Node" className={styles.samples}>
              <div className={styles.samplesHead}>
                <div>
                  <h3>Send your first email</h3>
                  <p className={styles.quiet}>
                    Set <code className={styles.code}>FLARE_API_KEY</code> to this key and{' '}
                    <code className={styles.code}>FLARE_API_URL</code> to your Flare API address,
                    then run it.
                    {!domain && ' Change the sender to an address on a domain you have verified.'}
                  </p>
                </div>
                <TabsList label="Language">
                  {samples.map(({ name }) => (
                    <Tab key={name} value={name}>
                      {name}
                    </Tab>
                  ))}
                </TabsList>
              </div>
              {samples.map(({ name, code }) => (
                <TabPanel key={name} value={name}>
                  <CodeBlock code={code} language={name} className={styles.sample} />
                </TabPanel>
              ))}
            </Tabs>
          </section>
        </div>
      </DialogBody>
      <DialogFooter>
        <CopyButton
          labelled
          variant="outline"
          label="Copy as .env lines"
          value={`FLARE_API_KEY=${created.token}\nFLARE_ENVIRONMENT_ID=${session.principal.environmentId}\n`}
        />
        <DialogClose asChild>
          <Button variant="primary" onClick={onLeave}>
            I’ve saved my key
          </Button>
        </DialogClose>
      </DialogFooter>
    </>
  );
}
