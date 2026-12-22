'use client';
import { useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { Pencil } from 'lucide-react';
import type { CampaignEmail } from '../campaign-studio';
import EmailBuilder, { type RenderedEmail } from './email-builder';
import { changeSubject } from './prepare';
import { fillFields } from './render';
import { SafeEmailPreview } from './safe-email-preview';
import { SubjectField } from './subject-field';
import { Button } from '../ui';
import styles from './email-builder.module.css';

export default function CampaignDesign({
  value,
  startOpen,
  onChange,
  onUseHtml,
}: {
  value: CampaignEmail & { design: NonNullable<CampaignEmail['design']> };
  startOpen: boolean;
  onChange: (change: Partial<CampaignEmail>) => void;
  onUseHtml: (rendered?: RenderedEmail) => void;
}) {
  const { design, subject, html } = value;
  const [open, setOpen] = useState(startOpen);
  const picture = useMemo(
    () => fillFields(html, { first_name: 'Alex', last_name: 'Morgan' }, true),
    [html],
  );
  return (
    <>
      <SubjectField
        label="Email subject"
        value={subject}
        onChange={(subject) => onChange(changeSubject(design, subject))}
      />
      <div className={styles.summary}>
        <div className={styles.top}>
          <strong>Your email design</strong>
          <span className={styles.topEnd}>
            <Button type="button" className="primary" onClick={() => setOpen(true)}>
              <Pencil size={15} aria-hidden="true" /> Edit design
            </Button>
          </span>
        </div>
        <SafeEmailPreview
          title="Current email design"
          html={picture}
          images
          scheme="light"
          height={360}
        />
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Portal>
            <Dialog.Content
              className={styles.fullscreen}
              aria-describedby={undefined}
              onEscapeKeyDown={(event) => event.preventDefault()}
              onInteractOutside={(event) => event.preventDefault()}
            >
              <div className={styles.fullscreenHead}>
                <Dialog.Title>Design your email</Dialog.Title>
                <Button type="button" className="primary" onClick={() => setOpen(false)}>
                  Done
                </Button>
              </div>
              <div className={styles.fullscreenBody}>
                <EmailBuilder
                  value={design}
                  subject={subject}
                  onChange={(design, rendered) => onChange({ design, ...rendered })}
                  onUseHtml={(rendered) => {
                    setOpen(false);
                    onUseHtml(rendered);
                  }}
                />
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      </div>
    </>
  );
}
