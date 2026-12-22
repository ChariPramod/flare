'use client';
import { Pencil } from 'lucide-react';
import { useState } from 'react';
import { useApi, type Session } from '../../lib/api';
import { Badge } from '../ds/badge';
import { Button } from '../ds/button';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { SectionCard } from '../ds/page-layout';
import { roleLabel, roles } from '../navigation';
import { ReadOnly } from '../sending-parts';
import type { ComparedEnvironment } from './environment-rows';
import { RenameDialog, environmentRename, type Renaming } from './rename-dialog';
import { RoleTable } from './role-table';
import styles from './settings-parts.module.css';
import { mayManage } from './use-settings';

export function WorkspacePart({ session }: { session: Session }) {
  const { principal, organizations } = session;
  const [renaming, setRenaming] = useState<Renaming>();
  const organization = organizations.find(({ id }) => id === principal.orgId);
  const manager = mayManage(principal.role);
  const environments = useApi<ComparedEnvironment[]>('environments');
  const nameable = environments.data?.filter(({ production }) => production === false) ?? [];
  if (!organization) return null;
  const pencil = <Pencil size={16} aria-hidden="true" />;
  return (
    <>
      <SectionCard
        role="region"
        aria-label="Organization"
        title="Organization"
        description="Your team sees this name everywhere, and people you invite read it in the invitation."
        data-tour="settings-organization"
        action={
          manager && (
            <Button
              size="sm"
              variant="outline"
              leading={pencil}
              aria-label="Rename the organization"
              onClick={() =>
                setRenaming({
                  path: 'organization',
                  what: 'the organization',
                  name: organization.name,
                  help: 'Everyone in the team sees the new name at once. The id and your API keys stay the same.',
                })
              }
            >
              Rename
            </Button>
          )
        }
        link={{ label: 'See the team', href: '/team' }}
      >
        <KeyValueList>
          <KeyValue label="Name">{organization.name}</KeyValue>
          <KeyValue label="Organization id" mono copy={organization.id}>
            {organization.id}
          </KeyValue>
        </KeyValueList>
        {!manager && <ReadOnly>Only an owner or an admin can rename it.</ReadOnly>}
      </SectionCard>
      <SectionCard
        role="region"
        aria-label="Environments"
        title="Environments"
        description="Each one has its own domains, keys, contacts and emails. An API key belongs to one of them."
        action={
          manager &&
          nameable.map((environment) => (
            <Button
              key={environment.id}
              size="sm"
              variant="outline"
              leading={pencil}
              onClick={() => setRenaming(environmentRename(environment))}
            >
              Rename {environment.name}
            </Button>
          ))
        }
        link={{ label: 'Compare the environments', href: '/environments' }}
      >
        <KeyValueList>
          {organization.environments.map(({ id, name }) => (
            <KeyValue key={id} label={name} mono copy={id}>
              <span className={styles.idAndBadge}>
                {id}
                {id === principal.environmentId && <Badge>Open now</Badge>}
              </span>
            </KeyValue>
          ))}
        </KeyValueList>
        {nameable.length > 0 && (
          <p className={styles.quiet}>
            Production keeps its name, because the name switches on the checks for real sending.
          </p>
        )}
      </SectionCard>
      <SectionCard
        role="region"
        aria-label="Your role"
        link={manager ? { label: 'Change someone’s role', href: '/team' } : undefined}
        title={`Your role: ${roleLabel(principal.role)}`}
        description={roles[principal.role]?.help}
        note={!manager && 'An owner or an admin can change it on the team page.'}
      >
        <RoleTable own={principal.role} />
      </SectionCard>
      <RenameDialog renaming={renaming} onClose={() => setRenaming(undefined)} />
    </>
  );
}
