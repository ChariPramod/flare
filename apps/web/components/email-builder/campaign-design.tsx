'use client';
import { useMemo, useState } from 'react';
import { Pencil } from 'lucide-react';
import type { CampaignEmail } from '../campaign-studio';
import { Button } from '../ds/button';
import { Dialog, DialogClose, DialogContent, DialogHeader } from '../ds/dialog';
import EmailBuilder, { type RenderedEmail } from './email-builder';
import { changeSubject } from './prepare';
import { fillFields } from './render';
import { SafeEmailPreview } from './safe-email-preview';
import { SubjectField } from './subject-field';
import styles from './campaign-design.module.css';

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
        <div className={styles.head}>
          <p className={styles.title}>Your email design</p>
          <Button
            variant="primary"
            size="sm"
            leading={<Pencil size={16} aria-hidden="true" />}
            onClick={() => setOpen(true)}
          >
            Edit design
          </Button>
        </div>
        <div className={styles.picture}>
          <SafeEmailPreview
            title="Current email design"
            html={picture}
            images
            scheme="light"
            height={360}
          />
        </div>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent
            className={styles.fullscreen}
            onEscapeKeyDown={(event) => event.preventDefault()}
            onInteractOutside={(event) => event.preventDefault()}
          >
            <DialogHeader
              title="Design your email"
              description="Everything you change here stays in this campaign’s draft."
              close={false}
              actions={
                <DialogClose asChild>
                  <Button variant="primary">Done</Button>
                </DialogClose>
              }
            />
            <div className={styles.body}>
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
          </DialogContent>
        </Dialog>
      </div>
    </>
  );
}
