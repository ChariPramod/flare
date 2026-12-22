'use client';
import { useApi } from '../../lib/api';
import { hrefOf, type Connections } from '../../lib/connections';
import { suppressionHref, type Suppression } from '../../lib/suppressions';
import { Badge } from '../ds/badge';
import { TextLink } from '../ds/text-link';
import styles from './conversation.module.css';

export function PersonLinks({
  inbox,
  email,
  address,
}: {
  inbox: string;
  email: string;
  address: string;
}) {
  const connected = useApi<Connections>(`connections/inbound/${email}`, 30000);
  const blocked = useApi<Suppression>(
    `platform/suppressions/${encodeURIComponent(address)}`,
    60000,
  ).data;
  const contact = connected.data?.data.find((item) => item.kind === 'contact' && item.id);
  return (
    <p className={styles.person}>
      <span title={address}>{address}</span>
      {blocked && (
        <>
          <Badge tone="red">Blocked: answers do not reach them</Badge>
          <TextLink href={suppressionHref(address)}>Why</TextLink>
        </>
      )}
      {contact && <TextLink href={hrefOf('contact', contact)}>Contact</TextLink>}
      <TextLink href={hrefOf('inbox', { id: inbox }) + `?${new URLSearchParams({ q: address })}`}>
        All their conversations
      </TextLink>
      <TextLink href={hrefOf('email', { filter: { to: address } })}>Emails sent to them</TextLink>
    </p>
  );
}
