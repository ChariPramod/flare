import { isEmptyLogic, readRules, rulesText } from '../workflows/condition';
import styles from './people.module.css';
import { contextText, type Membership } from './person';

export function MembershipText({
  context,
  condition,
  inline = false,
}: Membership & { inline?: boolean }) {
  const rules = isEmptyLogic(condition) ? null : readRules(condition);
  const scope = contextText(context);
  const limited = !isEmptyLogic(condition);
  return (
    <>
      {scope && <span className={styles.mono}>{scope}</span>}
      {inline && scope && limited && ', '}
      {limited && (
        <span>
          {rules
            ? `${inline && scope ? 'only' : 'Only'} if ${rulesText(rules)}`
            : inline && scope
              ? 'with a custom condition'
              : 'Has a custom condition'}
        </span>
      )}
    </>
  );
}
