'use client';

import { CircleStop, Hourglass } from 'lucide-react';
import { useState } from 'react';
import { useAction } from '../../lib/api';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { ChoiceCard, ChoiceCards } from '../ds/choice-card';
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
} from '../ds/dialog';
import styles from '../workflows/step-form.module.css';

export function StopDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const [way, setWay] = useState('finish');
  const stop = useAction(`platform/automations/${id}/stop`, 'POST', false, {
    successMessage: 'Automation stopped',
  });
  return (
    <Dialog open onOpenChange={(open) => !open && !stop.isPending && onClose()}>
      <DialogContent>
        <DialogHeader
          title="Stop this automation?"
          description="New events start no runs any more. You can turn it on again later."
          closeDisabled={stop.isPending}
        />
        <DialogBody>
          <div className={styles.fields}>
            <ChoiceCards
              label="Runs in progress"
              value={way}
              disabled={stop.isPending}
              onValueChange={setWay}
            >
              <ChoiceCard
                value="finish"
                icon={<Hourglass size={16} aria-hidden="true" />}
                title="Let runs finish"
                description="Contacts who are on their way get the rest."
              />
              <ChoiceCard
                value="cancel"
                icon={<CircleStop size={16} aria-hidden="true" />}
                title="Cancel runs now"
                description="Steps that did not start yet will not run."
              />
            </ChoiceCards>
            {stop.error && <Banner tone="red">{stop.error.message}</Banner>}
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline" disabled={stop.isPending}>
              Keep it active
            </Button>
          </DialogClose>
          <Button
            variant="danger"
            loading={stop.isPending}
            onClick={() => stop.mutate({ drain: way === 'finish' }, { onSuccess: onClose })}
          >
            Stop automation
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
