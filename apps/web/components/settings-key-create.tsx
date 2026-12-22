'use client';
import { useState, type FormEvent } from 'react';
import { useAction, useApi, type Session } from '../lib/api';
import { momentText } from './campaign-model';
import { Button } from './ds/button';
import { Checkbox } from './ds/checkbox';
import { CodeBlock } from './ds/code-block';
import { CopyButton } from './ds/copy-button';
import { DatePicker } from './ds/date-picker';
import { addDays, localToday } from './ds/dates';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { SecretOnce } from './ds/secret-once';
import { Select, SelectItem } from './ds/select';
import { Tab, TabPanel, Tabs, TabsList } from './ds/tabs';
import { TagInput } from './ds/tag-input';
import { Field, Input } from './ds/text-field';
import { focusFirstField } from './first-field';
import { ProblemBanner } from './sending-parts';
import {
  accessName,
  addressProblem,
  everyDomain,
  expiryOf,
  lifetimes,
  type NewKey,
} from './settings-key-parts';
import { firstRead, firstRequest } from './settings-samples';
import styles from './settings.module.css';

export type Domain = { id: string; name: string; status?: string; sending?: boolean };

const permissions = ['sending_access', 'read_only', 'full_access'];
const permissionHelp: Record<string, string> = {
  sending_access: 'Sends email and nothing else. Right for most applications.',
  read_only: 'Reads everything in this environment and changes nothing. Right for reports.',
  full_access: 'Reads and changes everything in this environment, contacts included.',
};
const environmentName = ({ organizations, principal }: Session) =>
  organizations
    .find(({ id }) => id === principal.orgId)
    ?.environments.find(({ id }) => id === principal.environmentId)?.name ?? 'this environment';

export function CreateKey({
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
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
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

export function AddressField({
  values,
  onValuesChange,
  problem,
}: {
  values: string[];
  onValuesChange: (values: string[]) => void;
  problem?: string;
}) {
  return (
    <Field
      label="Works from"
      help="Leave it empty to accept every address. Separate several with a comma."
      error={problem}
    >
      <TagInput
        label="Addresses"
        placeholder={values.length ? '' : 'Anywhere, or 203.0.113.0/24'}
        validate={addressProblem}
        values={values}
        onValuesChange={onValuesChange}
      />
    </Field>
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
  const [name, setName] = useState('');
  const [problem, setProblem] = useState('');
  const [permission, setPermission] = useState('sending_access');
  const [domain, setDomain] = useState(everyDomain);
  const [publish, setPublish] = useState(false);
  const [lifetime, setLifetime] = useState('never');
  const [day, setDay] = useState<string | null>(null);
  const [dayProblem, setDayProblem] = useState('');
  const [addresses, setAddresses] = useState<string[]>([]);
  const publishes = permission === 'full_access' && canPublish && publish;
  const create = useAction<NewKey>(publishes ? 'api-keys' : 'platform/api-keys', 'POST', false, {
    successMessage: false,
  });
  const wrong = addresses.find((address) => addressProblem(address));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (create.isPending) return;
    if (!name.trim()) return setProblem('Name the application that will use this key.');
    if (!publishes && wrong) return;
    if (!publishes && lifetime === 'date' && !day)
      return setDayProblem('Choose the last day of the key.');
    onBusy(true);
    create.mutate(
      publishes
        ? { name: name.trim(), permission, allow_publish: true }
        : {
            name: name.trim(),
            permission,
            ...(permission === 'sending_access' && domain !== everyDomain && { domain_id: domain }),
            ...(addresses.length && { allowed_ips: addresses }),
            ...(lifetime !== 'never' && { expires_at: expiryOf(lifetime, day, new Date()) }),
          },
      { onSuccess: () => onCreated(true), onSettled: () => onBusy(false) },
    );
  };
  const environment = environmentName(session);
  if (create.data)
    return (
      <SaveKey
        created={create.data}
        title="Save your API key"
        description={`“${create.data.name}” is ready in ${environment}. This is the only time the full key is shown.`}
        session={session}
        onLeave={() => onCreated(false)}
      />
    );
  return (
    <form noValidate className={styles.dialogForm} onSubmit={submit}>
      <DialogHeader
        title="Create an API key"
        description={`It works in ${environment} only. What it may do and when it ends are fixed once it is created.`}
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
          <Field label="Permission" help={permissionHelp[permission]}>
            <Select value={permission} onValueChange={setPermission}>
              {permissions.map((value) => (
                <SelectItem key={value} value={value}>
                  {accessName(value)}
                </SelectItem>
              ))}
            </Select>
          </Field>
          {permission === 'sending_access' && (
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
          {permission === 'full_access' && canPublish && (
            <Checkbox
              label="Allow publication"
              description="Let this key publish changes from Development to Production."
              checked={publish}
              onCheckedChange={(checked) => setPublish(checked === true)}
            />
          )}
          {publishes ? (
            <p className={styles.quiet}>
              A key that publishes does not expire. You can limit its addresses once it is created.
            </p>
          ) : (
            <>
              <Field label="Expires">
                <Select value={lifetime} onValueChange={setLifetime}>
                  {lifetimes.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </Select>
              </Field>
              {lifetime === 'date' && (
                <Field label="Last day" error={dayProblem}>
                  <DatePicker
                    min={addDays(localToday(), 1)}
                    value={day}
                    onValueChange={(next) => {
                      setDay(next);
                      setDayProblem('');
                    }}
                  />
                </Field>
              )}
              <AddressField
                values={addresses}
                onValuesChange={setAddresses}
                problem={wrong && `${wrong} is not valid. ${addressProblem(wrong)}`}
              />
            </>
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

export function SaveKey({
  created,
  title,
  description,
  session,
  onLeave,
}: {
  created: NewKey;
  title: string;
  description: string;
  session: Session;
  onLeave: () => void;
}) {
  const domains = useApi<Domain[]>('domains');
  const identity = useApi<{ api_url: string }>('platform/me');
  const address = identity.data?.api_url;
  const environment = session.principal.environmentId;
  const reads = created.permission === 'read_only';
  const domain =
    domains.data?.find(({ id }) => id === created.domain_id) ??
    domains.data?.find(({ status, sending }) => status === 'verified' && sending !== false);
  const samples = reads
    ? firstRead({ address, environment })
    : firstRequest({
        address,
        environment,
        from: `hello@${domain?.name ?? 'yourcompany.com'}`,
        to: session.user.email,
      });
  const heading = reads ? 'Read your emails' : 'Send your first email';
  const env = [
    `FLARE_API_KEY=${created.token}`,
    `FLARE_ENVIRONMENT_ID=${environment}`,
    ...(address ? [`FLARE_API_URL=${address}`] : []),
  ];
  return (
    <>
      <DialogHeader title={title} description={description} />
      <DialogBody>
        <div className={styles.stack}>
          <SecretOnce label="API key" value={created.token} prefix={created.prefix} />
          {created.previous ? (
            <p className={styles.quiet}>
              {Date.parse(created.previous.expires_at) <= Date.now()
                ? 'The old key no longer works.'
                : `The old key works until ${momentText(created.previous.expires_at)}. Put the new one in your application before then.`}
            </p>
          ) : (
            <section aria-label={heading} className={styles.samples}>
              <Tabs variant="pill" defaultValue="Node" className={styles.samples}>
                <div className={styles.samplesHead}>
                  <div>
                    <h3>{heading}</h3>
                    <p className={styles.quiet}>
                      Set <code className={styles.code}>FLARE_API_KEY</code> to this key
                      {!address && (
                        <>
                          {' '}
                          and <code className={styles.code}>FLARE_API_URL</code> to your Flare API
                          address
                        </>
                      )}
                      , then run it.
                      {!reads &&
                        !domain &&
                        ' Change the sender to an address on a domain you have verified.'}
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
          )}
        </div>
      </DialogBody>
      <DialogFooter>
        <CopyButton
          labelled
          variant="outline"
          label="Copy as .env lines"
          value={`${env.join('\n')}\n`}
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
