'use client';

import { Ellipsis, Pencil, Trash2 } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { api, useApi, type WorkflowRow } from '../../lib/api';
import { hrefOf } from '../../lib/connections';
import { Badge, StatusPill } from '../ds/badge';
import { Button, IconButton } from '../ds/button';
import { Card } from '../ds/card';
import { ConfirmDialog } from '../ds/dialog';
import { Drawer, DrawerContent } from '../ds/drawer';
import { EmptyPicture } from '../ds/empty-picture';
import { EmptyState } from '../ds/empty-state';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from '../ds/menu';
import { PageHeader } from '../ds/page-header';
import { PageBody, PageSection } from '../ds/page-layout';
import { Select, SelectItem } from '../ds/select';
import { SkeletonCard, SkeletonSwap } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { toast } from '../ds/toast';
import { writeAddress } from '../sending-list';
import { ProblemBanner, ReadOnly } from '../sending-parts';
import { StepIcon } from '../workflows/step-icon';
import { kindName } from '../workflows/steps';
import { ChangeIntegration } from './integration-change';
import { Connect, useIntegrationsReload, type Offer } from './integration-connect';
import { conditionText, IntegrationPanel, type Task } from './integration-panel';
import { count, dependents, withoutIt, lastResult } from './integration-use';
import styles from './integrations.module.css';
import {
  canLead,
  channelOrder,
  credentialsOf,
  needsOf,
  type Catalog,
  type Integration,
} from './providers';
import { SendTrial } from './send-trial';
import { canTest } from './trial';

const any = 'any';

export function Integrations({ writable }: { writable: boolean }) {
  const query = useApi<{ data: Integration[] }>('integrations');
  const catalog = useApi<Catalog>('integrations/catalog');
  const workflows = useApi<{ data: WorkflowRow[] }>('workflows?limit=100').data?.data;
  const params = useSearchParams();
  const asked = params.get('channel') ?? '';
  const channel = channelOrder.includes(asked) ? asked : '';
  const opened = params.get('integration') ?? '';
  const reload = useIntegrationsReload();
  const [offer, setOffer] = useState<Offer>();
  const [chosen, setChosen] = useState<Integration>();
  const [task, setTask] = useState<Task>();
  const rows = query.data?.data ?? [];
  const shown = rows.filter((row) => !channel || row.channel === channel);
  const open = rows.find(({ id, identifier }) => id === opened || identifier === opened);
  const [last, setLast] = useState(open);
  if (open && open !== last) setLast(open);
  const offers = channelOrder.flatMap((key) =>
    (catalog.data?.channels[key] ?? []).map((provider) => ({ channel: key, provider })),
  );
  const missing =
    channel !== '' &&
    query.data !== undefined &&
    !rows.some((row) => row.active && row.channel === channel);
  const providerName = ({ channel, provider }: Integration) =>
    offers.find((item) => item.provider.id === provider)?.provider.name ??
    (channel === 'in_app' ? 'Flare Inbox' : provider);
  const credentialsFor = ({ channel, provider }: Integration) => {
    const known = offers.find((item) => item.provider.id === provider)?.provider;
    return known && channel !== 'in_app' ? credentialsOf(channel, known) : [];
  };
  const ask = (next: Task, row: Integration) => {
    setChosen(row);
    setTask(next);
  };
  const close = () => setTask(undefined);
  return (
    <PageBody>
      <PageHeader
        title="Integrations"
        description="The providers that carry your workflow messages, one or more for each channel."
        controls={
          <Select
            aria-label="Channel"
            size="sm"
            value={channel || any}
            onValueChange={(value) => writeAddress('', { channel: value === any ? '' : value })}
          >
            <SelectItem value={any}>Every channel</SelectItem>
            {channelOrder.map((key) => (
              <SelectItem key={key} value={key}>
                {kindName(key)}
              </SelectItem>
            ))}
          </Select>
        }
      />
      {!writable && (
        <ReadOnly>
          You can see what is connected. Changing it needs the editor, admin or owner role.
        </ReadOnly>
      )}
      <PageSection
        title="Connected"
        data-tour="integrations-connected"
        description="For each message Flare takes the primary one first, then the lowest order number whose condition is true."
      >
        <ProblemBanner
          title="The integrations could not be loaded"
          error={query.error}
          busy={query.isFetching}
          onRetry={() => void query.refetch()}
        />
        <SkeletonSwap
          loading={query.isPending}
          label="Loading integrations"
          skeleton={
            <div className={styles.cards}>
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
            </div>
          }
        >
          {query.data &&
            (shown.length ? (
              <ul aria-label="Connected integrations" className={styles.cards}>
                {shown
                  .toSorted(
                    (one, other) =>
                      channelOrder.indexOf(one.channel) - channelOrder.indexOf(other.channel),
                  )
                  .map((row) => (
                    <li key={row.id}>
                      <Connected
                        row={row}
                        provider={providerName(row)}
                        used={workflows && dependents(row.channel, workflows).length}
                        writable={writable}
                        ask={ask}
                      />
                    </li>
                  ))}
              </ul>
            ) : (
              <Card>
                <EmptyState
                  picture={<EmptyPicture name="keys" />}
                  title={
                    channel
                      ? `Nothing is connected for ${kindName(channel)}`
                      : 'Nothing is connected yet'
                  }
                >
                  {channel && missing && workflows
                    ? `${count(dependents(channel, workflows).length, 'active workflow')} ${dependents(channel, workflows).length === 1 ? 'needs' : 'need'} it. The step fails until you connect one.`
                    : 'A step on a channel without a provider fails.'}
                  {writable &&
                    (channel
                      ? ' Pick one below.'
                      : ' Pick one below for each channel you want to use.')}
                </EmptyState>
              </Card>
            ))}
        </SkeletonSwap>
      </PageSection>
      <PageSection
        title="Providers"
        data-tour="integrations-providers"
        description="Flare encrypts what you enter and never shows it again."
      >
        <ProblemBanner
          title="The providers could not be loaded"
          error={catalog.error}
          busy={catalog.isFetching}
          onRetry={() => void catalog.refetch()}
        />
        <SkeletonSwap
          loading={catalog.isPending}
          label="Loading providers"
          skeleton={
            <div className={styles.cards}>
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
              <SkeletonCard lines={2} />
            </div>
          }
        >
          {offers.length > 0 && (
            <ul aria-label="Providers" className={styles.cards}>
              {offers
                .filter((item) => !channel || item.channel === channel)
                .map((item) => {
                  const { provider } = item;
                  const taken =
                    item.channel === 'in_app' && rows.some((row) => row.channel === 'in_app');
                  return (
                    <li key={`${item.channel}/${provider.id}`}>
                      <Card className={styles.card}>
                        <div className={styles.head}>
                          <StepIcon type={item.channel} />
                          <div className={styles.words}>
                            <h3>{provider.name}</h3>
                            <span>{kindName(item.channel)}</span>
                          </div>
                        </div>
                        <p className={styles.text}>{needsOf(provider)}</p>
                        {taken ? (
                          <p className={styles.text}>Already connected.</p>
                        ) : (
                          writable && (
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={`Connect ${provider.name}`}
                              onClick={() => {
                                setOffer(item);
                                setTask('connect');
                              }}
                            >
                              Connect
                            </Button>
                          )
                        )}
                      </Card>
                    </li>
                  );
                })}
            </ul>
          )}
        </SkeletonSwap>
      </PageSection>
      <Drawer
        open={Boolean(open)}
        onOpenChange={(next) => !next && writeAddress('', { integration: '' }, 'push')}
      >
        <DrawerContent>
          {last && (
            <IntegrationPanel
              key={last.id}
              row={last}
              rows={rows}
              workflows={workflows ?? []}
              provider={providerName(last)}
              writable={writable}
              ask={ask}
              reload={reload}
            />
          )}
        </DrawerContent>
      </Drawer>
      {offer && (
        <Connect
          key={`${offer.channel}/${offer.provider.id}`}
          offer={offer}
          taken={rows}
          open={task === 'connect'}
          close={close}
          test={(row) => ask('test', row)}
        />
      )}
      {chosen && (
        <>
          <ChangeIntegration
            key={`change/${chosen.id}`}
            row={rows.find(({ id }) => id === chosen.id) ?? chosen}
            credentials={credentialsFor(chosen)}
            open={task === 'change' || task === 'credentials'}
            replacing={task === 'credentials'}
            close={close}
            reload={reload}
          />
          <SendTrial
            key={`test/${chosen.id}`}
            row={chosen}
            provider={providerName(chosen)}
            open={task === 'test'}
            close={close}
            replaceCredentials={() => ask('credentials', chosen)}
          />
          <ConfirmDialog
            open={task === 'remove'}
            onOpenChange={(open) => !open && close()}
            title={`Remove ${chosen.name}?`}
            description={`Flare forgets its credentials. ${withoutIt(chosen, rows, dependents(chosen.channel, workflows ?? [])).text}`}
            confirmLabel="Remove integration"
            onConfirm={async () => {
              await api(`integrations/${chosen.id}`, 'DELETE');
              writeAddress('', { integration: '' });
              await reload();
              toast.success(`${chosen.name} removed`);
            }}
          />
        </>
      )}
    </PageBody>
  );
}

function Connected({
  row,
  provider,
  used,
  writable,
  ask,
}: {
  row: Integration;
  provider: string;
  used?: number;
  writable: boolean;
  ask: (task: Task, row: Integration) => void;
}) {
  const condition = conditionText(row);
  return (
    <Card role="group" aria-label={row.name} className={styles.card}>
      <div className={styles.head}>
        <StepIcon type={row.channel} />
        <div className={styles.words}>
          <h3 title={row.name}>
            <TextLink variant="standalone" href={hrefOf('integration', { id: row.id })}>
              {row.name}
            </TextLink>
          </h3>
          <span>
            {kindName(row.channel)} · {provider}
          </span>
        </div>
        {writable && (
          <Menu>
            <MenuTrigger asChild>
              <IconButton size="sm" label={`More for ${row.name}`} className={styles.more}>
                <Ellipsis size={16} aria-hidden="true" />
              </IconButton>
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem icon={<Pencil />} onSelect={() => ask('change', row)}>
                Change
              </MenuItem>
              <MenuSeparator />
              <MenuItem icon={<Trash2 />} tone="danger" onSelect={() => ask('remove', row)}>
                Remove
              </MenuItem>
            </MenuContent>
          </Menu>
        )}
      </div>
      <div className={styles.marks}>
        <StatusPill tone={row.active ? 'sage' : 'neutral'}>
          {row.active ? 'Active' : 'Inactive'}
        </StatusPill>
        {row.is_primary && <Badge variant="outline">Primary</Badge>}
        {!row.is_primary && canLead(row.channel) && (
          <Badge variant="outline">Order {row.priority}</Badge>
        )}
      </div>
      {condition && <p className={styles.text}>{condition}</p>}
      {used !== undefined && (
        <p className={styles.text}>
          {used
            ? `${count(used, 'workflow')} ${used === 1 ? 'needs' : 'need'} it`
            : 'No workflow needs it'}
        </p>
      )}
      {row.last_used_at !== undefined && <p className={styles.text}>{lastResult(row)}</p>}
      {!row.credentials && (
        <p className={styles.text}>
          Flare can’t read its credentials. Remove it and connect again.
        </p>
      )}
      <code className={styles.code}>{row.identifier}</code>
      {writable && canTest(row.channel) && (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Send a test through ${row.name}`}
          onClick={() => ask('test', row)}
        >
          Send a test
        </Button>
      )}
    </Card>
  );
}
