'use client';
import { Inbox, Send } from 'lucide-react';
import { useApi } from '../lib/api';
import { simulated, waitCode, type Awaited } from '../lib/test-inbox';
import { useApiAddress } from './api-request';
import { CodeSamples } from './code-samples';
import type { DeliverySettings } from './delivery-mode';
import { Banner } from './ds/banner';
import { Button } from './ds/button';
import { CopyButton } from './ds/copy-button';
import { DataList, DataListItem } from './ds/data-list';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from './ds/dialog';
import { TextLink } from './ds/text-link';
import { Quiet, WithCode } from './sending-parts';
import styles from './sending.module.css';

export function ModeBanner() {
  const { data } = useApi<DeliverySettings>('platform/settings');
  if (!data) return null;
  const capture = data.delivery_mode === 'capture';
  return (
    <Banner
      tone={capture ? 'blue' : 'amber'}
      icon={<Inbox size={18} />}
      data-tour="test-inbox-mode"
      title={
        capture
          ? 'This environment keeps every email here and sends nothing'
          : 'This environment sends real email, so your emails do not appear here'
      }
      action={
        <Button size="sm" variant="outline" href="/settings/sending">
          Change the delivery mode
        </Button>
      }
    >
      {capture
        ? 'Send with an API key of this environment and look at the result here.'
        : 'Switch it to capture to test without reaching anyone. Emails to the practice addresses below are always kept here.'}
    </Banner>
  );
}

export function WaitDialog({
  open,
  onOpenChange,
  awaited,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  awaited: Awaited;
}) {
  const api = useApiAddress() ?? '';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="wide">
        <DialogHeader
          title="Wait for an email in a test"
          description="A test that makes your application send, then reads the email as soon as it arrives."
        />
        <DialogBody>
          <div className={styles.fields}>
            <CodeSamples samples={waitCode(api, awaited)} />
            <Quiet>
              <WithCode text="Replace the sign-up line with the part of your application that sends the email. The answer has the subject, the text, and every link and code Flare found. After 30 seconds without an email it is a `408` that says why." />
            </Quiet>
          </div>
        </DialogBody>
        <DialogFooter>
          <TextLink href="/api-keys" arrow>
            Create an API key for your tests
          </TextLink>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PracticeAddresses({
  writable,
  onSend,
}: {
  writable: boolean;
  onSend: (address: string) => void;
}) {
  return (
    <DataList title="Practice addresses" data-tour="test-inbox-addresses">
      {simulated.map(({ address, title, detail }) => (
        <DataListItem
          key={address}
          title={title}
          detail={
            <span className={styles.wraps}>
              {detail} <code>{address}</code>
            </span>
          }
          action={
            <>
              <CopyButton value={address} label={`Copy ${address}`} size="sm" />
              {writable && (
                <Button
                  size="sm"
                  variant="outline"
                  leading={<Send size={14} aria-hidden="true" />}
                  aria-label={`Send to ${address}`}
                  onClick={() => onSend(address)}
                >
                  Send
                </Button>
              )}
            </>
          }
        />
      ))}
    </DataList>
  );
}
