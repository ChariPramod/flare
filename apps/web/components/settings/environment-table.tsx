import { ArrowLeftRight, Pencil } from 'lucide-react';
import { Badge } from '../ds/badge';
import { Button, IconButton } from '../ds/button';
import { CopyButton } from '../ds/copy-button';
import { TextLink } from '../ds/text-link';
import {
  compareContents,
  compareSettings,
  type ComparedEnvironment,
  type ComparedRow,
} from './environment-rows';
import styles from './settings-parts.module.css';

export function EnvironmentTable({
  environments,
  here,
  onlyDifferent,
  switching,
  onOpen,
  onRename,
}: {
  environments: ComparedEnvironment[];
  here: string;
  onlyDifferent: boolean;
  switching: string | undefined;
  onOpen: (id: string) => void;
  onRename: ((environment: ComparedEnvironment) => void) | undefined;
}) {
  const groups: [string, ComparedRow[]][] = [
    ['Settings', compareSettings(environments)],
    ['What is in it', compareContents(environments)],
  ];
  return (
    <div className={styles.scroll} tabIndex={0} role="region" aria-label="Environments compared">
      <table className={`${styles.table} ${styles.compare}`}>
        <thead>
          <tr>
            <td />
            {environments.map((environment) => (
              <th key={environment.id} scope="col">
                <span className={styles.environment}>
                  <strong>{environment.name}</strong>
                  {environment.id === here ? (
                    <Badge>Open now</Badge>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      aria-label={`Switch to ${environment.name}`}
                      leading={<ArrowLeftRight size={14} aria-hidden="true" />}
                      loading={switching === environment.id}
                      onClick={() => onOpen(environment.id)}
                    >
                      Switch
                    </Button>
                  )}
                  {onRename && environment.production === false && (
                    <IconButton
                      size="xs"
                      label={`Rename ${environment.name}`}
                      onClick={() => onRename(environment)}
                    >
                      <Pencil size={14} aria-hidden="true" />
                    </IconButton>
                  )}
                </span>
              </th>
            ))}
          </tr>
          <tr>
            <th scope="row">Environment id</th>
            {environments.map(({ id, name }) => (
              <td key={id}>
                <span className={styles.identifier}>
                  <code>{id}</code>
                  <CopyButton value={id} label={`Copy the id of ${name}`} size="xs" />
                </span>
              </td>
            ))}
          </tr>
        </thead>
        {groups.map(([title, rows]) => {
          const shown = rows.filter(({ differs }) => differs || !onlyDifferent);
          return (
            <tbody key={title}>
              <tr>
                <th scope="colgroup" colSpan={environments.length + 1} className={styles.group}>
                  {title}
                </th>
              </tr>
              {shown.map((row) => (
                <tr key={row.label}>
                  <th scope="row">
                    <TextLink variant="quiet" href={row.href}>
                      {row.label}
                    </TextLink>
                  </th>
                  {row.values.map((value, index) => (
                    <td
                      key={environments[index]!.id}
                      data-differs={(!onlyDifferent && row.differs) || undefined}
                    >
                      {value}
                    </td>
                  ))}
                </tr>
              ))}
              {!shown.length && (
                <tr>
                  <td colSpan={environments.length + 1} className={styles.same}>
                    The same in both.
                  </td>
                </tr>
              )}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
