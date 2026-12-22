import { Dialog, DialogBody, DialogContent, DialogHeader } from '../ds/dialog';
import { Kbd } from '../ds/kbd';
import styles from './dialogs.module.css';

const keys: [string, string[], boolean?][] = [
  ['Next conversation', ['J']],
  ['Previous conversation', ['K']],
  ['Open', ['↵']],
  ['Back to the list', ['Esc']],
  ['Reply', ['R'], true],
  ['Reply to all', ['A'], true],
  ['Forward', ['F'], true],
  ['Send', ['⌘', '↵'], true],
  ['Archive, or move to the inbox', ['E'], true],
  ['Mark as unread', ['U'], true],
  ['Assign', ['I'], true],
  ['Label', ['L'], true],
  ['Move to the trash', ['#'], true],
  ['New message', ['N'], true],
  ['Search', ['/']],
  ['This list', ['?']],
];

export function KeyHelp({
  open,
  onOpenChange,
  writable,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  writable: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader
          title="Keyboard shortcuts"
          description="They work whenever you are not typing."
        />
        <DialogBody>
          <dl className={styles.keys}>
            {keys
              .filter(([, , writes]) => writable || !writes)
              .map(([name, key]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>
                    <Kbd variant="boxed" keys={key} />
                  </dd>
                </div>
              ))}
          </dl>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
