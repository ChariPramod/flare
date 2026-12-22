import { Check, Minus } from 'lucide-react';
import { roleLabel } from '../navigation';
import styles from './settings-parts.module.css';

const order = ['owner', 'admin', 'developer', 'viewer'] as const;
type Role = (typeof order)[number];
const editors: Role[] = ['owner', 'admin', 'developer'];
const managers: Role[] = ['owner', 'admin'];

const abilities: [string, readonly Role[]][] = [
  ['See emails, contacts, logs and results', order],
  ['Send email and campaigns', editors],
  ['Change contacts, templates, domains and webhooks', editors],
  ['Create, change and revoke API keys', editors],
  ['Change the settings of an environment', editors],
  ['Publish changes to Production', managers],
  ['Invite people, change roles, rename the workspace', managers],
  ['Make someone an owner, or remove an owner', ['owner']],
];

export function RoleTable({ own }: { own?: string }) {
  return (
    <div className={styles.scroll} tabIndex={0} role="region" aria-label="What each role may do">
      <table className={styles.table}>
        <thead>
          <tr>
            <th scope="col">What each role may do</th>
            {order.map((role) => (
              <th key={role} scope="col" data-own={role === own || undefined}>
                {roleLabel(role)}
                {role === own && ' (you)'}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {abilities.map(([ability, allowed]) => (
            <tr key={ability}>
              <th scope="row">{ability}</th>
              {order.map((role) => {
                const may = allowed.includes(role);
                return (
                  <td key={role} data-own={role === own || undefined}>
                    {may ? (
                      <Check size={16} aria-hidden="true" className={styles.yes} />
                    ) : (
                      <Minus size={16} aria-hidden="true" className={styles.no} />
                    )}
                    <span className="visually-hidden">{may ? 'Yes' : 'No'}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
