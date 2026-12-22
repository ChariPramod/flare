'use client';

import { useState } from 'react';
import styles from '../content-pages.module.css';
import { Button } from '../ds/button';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import { Field } from '../ds/text-field';
import { Textarea } from '../ds/textarea';
import { ProblemBanner } from '../sending-parts';
import type { SavedLayout } from './layout-model';
import { framed } from './layout-preview';

export function OldLayout({
  saved,
  editable,
  unsaved,
  onClose,
  onRestore,
}: {
  saved: SavedLayout;
  editable: boolean;
  unsaved: boolean;
  onClose: () => void;
  onRestore: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const restore = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await onRestore();
      onClose();
    } catch (problem) {
      setError(problem);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent size="wide">
        <DialogHeader
          title={`Version ${saved.version}`}
          description={
            !editable
              ? 'An earlier version of this layout.'
              : unsaved
                ? 'Restoring saves it as a new version and drops your unsaved changes.'
                : 'Restoring saves it as a new version. No version is lost.'
          }
          closeDisabled={busy}
        />
        <DialogBody>
          <div className={styles.stack}>
            <div className={`${styles.paper} ${styles.tallPaper}`}>
              <iframe title="Old layout preview" sandbox="" srcDoc={framed(saved.html)} />
            </div>
            <Field label="Code of this version">
              <Textarea
                readOnly
                spellCheck={false}
                maxHeight={240}
                className={styles.code}
                value={saved.html}
              />
            </Field>
            <ProblemBanner error={error} title="It was not restored" />
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={busy}>
              Close
            </Button>
          </DialogClose>
          {editable && (
            <Button variant="primary" loading={busy} onClick={() => void restore()}>
              Restore this version
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
