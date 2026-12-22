'use client';
import { RotateCw } from 'lucide-react';
import { date, useAction, useApi } from '../../lib/api';
import { Banner } from '../ds/banner';
import { Button } from '../ds/button';
import { Drawer, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader } from '../ds/drawer';
import { EmptyState } from '../ds/empty-state';
import { KeyValue, KeyValueList } from '../ds/key-value-list';
import { SkeletonSwap, SkeletonText } from '../ds/skeleton';
import { TextLink } from '../ds/text-link';
import { ReadError } from '../monitoring/parts';
import operations from '../operations/operations.module.css';
import { PlainText, ProblemBanner, Quiet } from '../sending-parts';
import { explainFailure, kindOf, placeOf, whyNoRetry, type Failure } from './data';

export const failureName = ({ name, kind, id }: Failure) =>
  name || `${kindOf(kind).name} ${id.slice(0, 8)}`;

function Again({ failure, onDone }: { failure: Failure; onDone: () => void }) {
  const retry = useAction(`dead-letters/${failure.kind}/${failure.id}/redrive`, 'POST', false, {
    successMessage: 'Flare is trying it again',
  });
  return (
    <>
      <ProblemBanner title="It was not tried again" error={retry.error} />
      <Button
        variant="primary"
        leading={<RotateCw size={16} aria-hidden="true" />}
        loading={retry.isPending}
        onClick={() => retry.mutate({}, { onSuccess: onDone })}
      >
        Try again
      </Button>
    </>
  );
}

function FailureContent({ failure, writable }: { failure: Failure; writable: boolean }) {
  const { title, fix, link } = explainFailure(failure);
  const place = placeOf(failure);
  return (
    <div className={operations.body} data-tour="dead-letters-item">
      <Banner tone="red" title={title}>
        {fix} {link && <TextLink href={link.href}>{link.label}</TextLink>}
      </Banner>
      <section className={operations.part}>
        <h3>The recorded reason</h3>
        <PlainText>{failure.error || 'No reason was recorded.'}</PlainText>
      </section>
      <KeyValueList>
        <KeyValue label="What failed">
          {place ? <TextLink href={place.href}>{place.label}</TextLink> : kindOf(failure.kind).name}
        </KeyValue>
        <KeyValue label="Tries" mono>
          {failure.attempts}
        </KeyValue>
        <KeyValue label="Started">{date(failure.created_at)}</KeyValue>
        <KeyValue label="ID" mono copy={failure.id}>
          {failure.id}
        </KeyValue>
      </KeyValueList>
      <Quiet>
        {!failure.redrivable
          ? whyNoRetry(failure)
          : writable
            ? kindOf(failure.kind).again
            : 'Trying it again needs the editor, admin or owner role.'}
      </Quiet>
    </div>
  );
}

export function FailureDrawer({
  id,
  open,
  loaded,
  writable,
  onClose,
}: {
  id: string;
  open: boolean;
  loaded?: Failure;
  writable: boolean;
  onClose: () => void;
}) {
  return (
    <Drawer open={open} onOpenChange={(next) => !next && onClose()}>
      <DrawerContent>
        {id && <FailureFace key={id} {...{ id, loaded, writable, onClose }} />}
      </DrawerContent>
    </Drawer>
  );
}

function FailureFace({
  id,
  loaded,
  writable,
  onClose,
}: {
  id: string;
  loaded?: Failure;
  writable: boolean;
  onClose: () => void;
}) {
  const query = useApi<{ data: Failure[] }>(`dead-letters?id=${encodeURIComponent(id)}`);
  const failure = query.data?.data.find((one) => one.id === id) ?? loaded;
  return (
    <>
      <DrawerHeader
        title={failure ? failureName(failure) : 'Dead letter'}
        description={failure ? `${kindOf(failure.kind).name} that Flare gave up on` : undefined}
      />
      <DrawerBody>
        <SkeletonSwap loading={!failure && query.isPending} skeleton={<SkeletonText lines={8} />}>
          {failure ? (
            <FailureContent failure={failure} writable={writable} />
          ) : query.error ? (
            <ReadError query={query} />
          ) : (
            <EmptyState size="compact" title="It is not here any more">
              Someone tried it again, or it was deleted with its object.
            </EmptyState>
          )}
        </SkeletonSwap>
      </DrawerBody>
      {failure?.redrivable && writable && (
        <DrawerFooter>
          <Again failure={failure} onDone={onClose} />
        </DrawerFooter>
      )}
    </>
  );
}
