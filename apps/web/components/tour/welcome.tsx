'use client';

import { Code, Send } from 'lucide-react';
import { useRef, useState } from 'react';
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
import type { WorkspaceView } from '../navigation';
import styles from './tour.module.css';

export function Welcome({
  open,
  name,
  view,
  first,
  pages,
  onStart,
  onClose,
}: {
  open: boolean;
  name: string;
  view: WorkspaceView;
  first: boolean;
  pages: Record<WorkspaceView, number>;
  onStart: (view: WorkspaceView) => void;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState<WorkspaceView>();
  const picked = chosen ?? view;
  const start = useRef<HTMLButtonElement>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        size="wide"
        scrimClassName={styles.scrim}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          start.current?.focus({ preventScroll: true });
        }}
      >
        <DialogHeader
          title={first ? `Welcome to Flare, ${name.split(' ')[0]}` : 'Take the tour'}
          description="Flare opens each page for you, shows what it is for and what to do there."
        />
        <DialogBody>
          <div className={styles.welcome}>
            <ChoiceCards
              label="What will you use Flare for?"
              value={picked}
              onValueChange={(value) => setChosen(value as WorkspaceView)}
            >
              <ChoiceCard
                value="campaigns"
                icon={<Send size={18} aria-hidden="true" />}
                title="Send campaigns"
                badge={`${pages.campaigns} pages`}
                description="Contacts, templates, campaigns and their results."
              />
              <ChoiceCard
                value="developer"
                icon={<Code size={18} aria-hidden="true" />}
                title="Build with the API"
                badge={`${pages.developer} pages`}
                description="Keys, emails, webhooks, logs, workflows and settings."
              />
            </ChoiceCards>
            <p className={styles.promise}>
              Go forward and back inside the tour, or press Exit to return to the homepage. The ? at
              the top of every page brings the tour back.
            </p>
          </div>
        </DialogBody>
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{first ? 'Not now' : 'Close'}</Button>
          </DialogClose>
          <Button ref={start} variant="primary" onClick={() => onStart(picked)}>
            Start the tour
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
