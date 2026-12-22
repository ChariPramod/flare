'use client';

import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ds/dialog';
import { StepIcon } from './step-icon';
import styles from './step-picker.module.css';

export type PickerKind = { type: string; name: string; description: string; group: string };

export function StepPicker({
  open,
  kinds,
  description,
  onPick,
  onClose,
}: {
  open: boolean;
  kinds: PickerKind[];
  description: string;
  onPick: (type: string) => void;
  onClose: () => void;
}) {
  const groups = [...new Set(kinds.map(({ group }) => group))];
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent size="wide">
        <DialogHeader title="Add a step" description={description} />
        <DialogBody>
          <div className={styles.groups}>
            {groups.map((group) => (
              <section key={group} aria-label={group}>
                <h3 className={styles.title}>{group}</h3>
                <ul className={styles.kinds}>
                  {kinds
                    .filter((kind) => kind.group === group)
                    .map(({ type, name, description: text }) => (
                      <li key={type}>
                        <button
                          type="button"
                          className={`pressable ${styles.kind}`}
                          onClick={() => onPick(type)}
                        >
                          <StepIcon type={type} />
                          <span className={styles.words}>
                            <span className={styles.name}>{name}</span>{' '}
                            <span className={styles.text}>{text}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                </ul>
              </section>
            ))}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
