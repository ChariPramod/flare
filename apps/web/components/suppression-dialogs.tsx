'use client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api';
import { sendText } from '../lib/download';
import {
  addSuppressions,
  removeSuppressions,
  suppressionOrigin,
  type Suppression,
} from '../lib/suppressions';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from './ds/dialog';
import { Dropzone } from './ds/dropzone';
import { TagInput } from './ds/tag-input';
import { emailProblem } from './ds/tags';
import { Field } from './ds/text-field';
import { toast } from './ds/toast';
import { ProblemBanner, WithCode } from './sending-parts';
import styles from './sending.module.css';

const addresses = (count: number) =>
  `${count.toLocaleString('en')} ${count === 1 ? 'address' : 'addresses'}`;

function useReload() {
  const client = useQueryClient();
  return () => client.invalidateQueries({ queryKey: ['api'] });
}

export function AddSuppressions({ open, onClose }: { open: boolean; onClose: () => void }) {
  const reload = useReload();
  const [emails, setEmails] = useState<string[]>([]);
  const [problem, setProblem] = useState('');
  const add = useMutation({
    meta: { successMessage: false },
    mutationFn: () => addSuppressions(emails, api),
    onSuccess: () => {
      toast.success(`${addresses(emails.length)} suppressed`);
      close();
    },
    onSettled: reload,
  });
  const close = () => {
    setEmails([]);
    setProblem('');
    add.reset();
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !add.isPending && close()}>
      <DialogContent>
        <form
          noValidate
          className={styles.dialogForm}
          onSubmit={(event) => {
            event.preventDefault();
            const wrong = emails.find(emailProblem);
            if (!emails.length || wrong)
              return setProblem(
                wrong ? `${wrong} is not a valid address.` : 'Enter the address to suppress.',
              );
            add.mutate();
          }}
        >
          <DialogHeader
            title="Suppress addresses"
            description="Flare stops sending to them, from every domain and environment in your organization."
            closeDisabled={add.isPending}
          />
          <DialogBody>
            <div className={styles.fields}>
              <Field label="Email" help="Type or paste one or several addresses." error={problem}>
                <TagInput
                  label="Email"
                  values={emails}
                  disabled={add.isPending}
                  onValuesChange={(next) => {
                    setEmails(next);
                    setProblem('');
                  }}
                />
              </Field>
              <ProblemBanner title="The addresses were not suppressed" error={add.error} />
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline" disabled={add.isPending}>
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" variant="primary" loading={add.isPending}>
              {emails.length > 1 ? `Suppress ${addresses(emails.length)}` : 'Suppress address'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type ImportResult = {
  added: number;
  already_suppressed: number;
  refused: number;
  errors: { line: number; message: string }[];
};

function ImportReport({ result }: { result: ImportResult }) {
  const { added, already_suppressed: known, refused, errors } = result;
  return (
    <>
      <Banner tone={added || !refused ? 'sage' : 'amber'} title={`${addresses(added)} added`}>
        {[
          known > 0 && `${addresses(known)} ${known === 1 ? 'was' : 'were'} already on the list.`,
          refused > 0 && `${refused} ${refused === 1 ? 'row was' : 'rows were'} left out.`,
        ]
          .filter(Boolean)
          .join(' ') || 'Flare stops sending to them now.'}
      </Banner>
      {errors.length > 0 && (
        <ul aria-label="Rows left out" className={styles.problems}>
          {errors.slice(0, 20).map(({ line, message }, index) => (
            <li key={index}>
              <strong>Line {line}:</strong> <WithCode text={message} />
            </li>
          ))}
          {refused > 20 && <li>And {(refused - 20).toLocaleString('en')} more.</li>}
        </ul>
      )}
    </>
  );
}

export function ImportSuppressions({ open, onClose }: { open: boolean; onClose: () => void }) {
  const reload = useReload();
  const [file, setFile] = useState<File | null>(null);
  const send = useMutation({
    meta: { successMessage: false },
    mutationFn: async (chosen: File) =>
      sendText<ImportResult>('platform/suppressions/import', await chosen.text()),
    onSuccess: reload,
  });
  const close = () => {
    setFile(null);
    send.reset();
    onClose();
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !send.isPending && close()}>
      <DialogContent>
        <DialogHeader
          title="Import suppressed addresses"
          description="Bring the list from another provider, so Flare never sends to these people."
          closeDisabled={send.isPending}
        />
        <DialogBody>
          <div className={styles.fields}>
            {send.data ? (
              <ImportReport result={send.data} />
            ) : (
              <Dropzone
                file={file}
                disabled={send.isPending}
                maxBytes={2_000_000}
                extensions={['.csv', '.txt']}
                hint="An “email” column, and “reason” if you have it. Up to 10,000 rows"
                onFileChange={(next) => {
                  setFile(next);
                  send.reset();
                }}
              />
            )}
            <ProblemBanner title="Nothing was imported" error={send.error} />
          </div>
        </DialogBody>
        <DialogFooter>
          {send.data ? (
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          ) : (
            <>
              <DialogClose asChild>
                <Button variant="outline" disabled={send.isPending}>
                  Cancel
                </Button>
              </DialogClose>
              <Button
                variant="primary"
                disabled={!file}
                loading={send.isPending}
                onClick={() => file && send.mutate(file)}
              >
                Import
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function removalWarning(rows: Suppression[]) {
  const who = rows.length === 1 ? 'This person' : 'These people';
  const them = rows.length === 1 ? 'them' : 'all of them';
  if (rows.some(({ reason }) => suppressionOrigin(reason) === 'complaint'))
    return `Flare can send to ${them} again. Someone here marked your email as spam: remove an address only if the person asked you to.`;
  if (rows.some(({ reason }) => suppressionOrigin(reason) === 'bounce'))
    return `Flare can send to ${them} again. An address that bounces once more harms your reputation, so remove it only when you know that it works now.`;
  return `${who} can receive your email again. Remove an address only when the person expects your email.`;
}

export function RemoveSuppressions({
  open,
  rows,
  onClose,
  onRemoved,
}: {
  open: boolean;
  rows: Suppression[];
  onClose: () => void;
  onRemoved: () => void;
}) {
  const reload = useReload();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title={rows.length === 1 ? `Remove ${rows[0]!.email}?` : `Remove ${addresses(rows.length)}?`}
      description={removalWarning(rows)}
      confirmLabel={rows.length === 1 ? 'Remove suppression' : 'Remove suppressions'}
      cancelLabel="Keep"
      onConfirm={async () => {
        try {
          if (rows.length === 1) await api(`platform/suppressions/${rows[0]!.id}`, 'DELETE');
          const { removed, refused } =
            rows.length === 1
              ? { removed: 1, refused: [] }
              : await removeSuppressions(
                  rows.map(({ id }) => id),
                  api,
                );
          const title = `${addresses(removed)} removed`;
          if (refused.length) toast.info(title, { description: refused.join(' ') });
          else toast.success(title);
          onRemoved();
        } finally {
          await reload();
        }
      }}
    />
  );
}
