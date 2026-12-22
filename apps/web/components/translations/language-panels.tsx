'use client';

import { History } from 'lucide-react';
import { useState } from 'react';
import { api, type WorkflowRow } from '../../lib/api';
import { ApiRequestDialog } from '../api-request';
import { momentText } from '../campaign-model';
import { base, localeName, type Entries } from '../content-names';
import { useReload } from '../content-parts';
import { VersionList, type Version } from '../content-versions';
import { Button } from '../ds/button';
import { ConfirmDialog } from '../ds/dialog';
import { Drawer, DrawerBody, DrawerContent, DrawerHeader } from '../ds/drawer';
import { toast } from '../ds/toast';
import { writeAddress } from '../sending-list';
import { ContentPreview } from '../workflows/content-preview';

export type Panel = 'versions' | 'delete' | 'preview' | 'code';
type DictionaryVersion = Version & { keys: number };

export function LanguagePanels({
  path,
  workflow,
  locale,
  row,
  texts,
  unsaved,
  editable,
  panel,
  onPanel,
  onDrop,
}: {
  path: string;
  workflow: string;
  locale: string;
  row?: WorkflowRow;
  texts: Entries;
  unsaved: boolean;
  editable: boolean;
  panel?: Panel;
  onPanel: (panel?: Panel) => void;
  onDrop: () => void;
}) {
  const reload = useReload('translations');
  const [asked, setAsked] = useState<DictionaryVersion>();
  const [asking, setAsking] = useState(false);
  const close = (open: boolean) => !open && onPanel(undefined);
  return (
    <>
      {panel === 'preview' && row && (
        <ContentPreview
          workflow={row.source_definition ?? row.definition}
          locale={locale}
          title={`${row.definition.name} in ${localeName(locale)}`}
          description={
            unsaved
              ? 'This shows the texts you saved. Save first to see your last changes.'
              : 'Every message of this workflow, with the texts of this language.'
          }
          onClose={() => onPanel(undefined)}
        />
      )}
      <ApiRequestDialog
        open={panel === 'code'}
        onOpenChange={close}
        title={`Send ${localeName(locale)} from your code`}
        description="Keep the texts in your repository and send them when you deploy. Only the keys you send change; null removes one."
        call={{
          method: 'PATCH',
          path: `/translations/${encodeURIComponent(workflow)}/${locale}`,
          body: {
            entries: Object.fromEntries(Object.entries(texts).slice(0, 5)),
          },
        }}
      />
      <Drawer open={panel === 'versions'} onOpenChange={close}>
        <DrawerContent aria-describedby={undefined}>
          <DrawerHeader title="Versions" description={localeName(locale)} />
          <DrawerBody>
            <VersionList<DictionaryVersion>
              path={path}
              detail={({ keys }) => `${keys} ${keys === 1 ? 'text' : 'texts'}`}
              actions={(version) =>
                editable &&
                !version.current && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Restore version ${version.version}`}
                    onClick={() => {
                      setAsked(version);
                      setAsking(true);
                    }}
                  >
                    Restore
                  </Button>
                )
              }
            />
          </DrawerBody>
        </DrawerContent>
      </Drawer>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        icon={<History size={18} aria-hidden="true" />}
        title={`Restore version ${asked?.version}?`}
        description={`${asked ? `It was saved ${momentText(asked.created_at)}. ` : ''}Its texts become a new version. The version you have now stays in the list${unsaved ? ', but your unsaved changes are dropped' : ''}.`}
        confirmLabel="Restore"
        confirmVariant="primary"
        onConfirm={async () => {
          await api(`${path}/versions/${asked!.version}/restore`, 'POST');
          onDrop();
          onPanel(undefined);
          toast.success(`Version ${asked!.version} is restored`);
          await reload();
        }}
      />
      <ConfirmDialog
        open={panel === 'delete'}
        onOpenChange={close}
        title={`Delete ${localeName(locale)}?`}
        description="People who read this language get English instead. This cannot be undone, so export the texts first if you may need them."
        confirmLabel="Delete language"
        cancelLabel="Keep it"
        onConfirm={async () => {
          await api(path, 'DELETE');
          onDrop();
          toast.success(`${localeName(locale)} is deleted`);
          await reload('none');
          writeAddress('', { locale: base });
          await reload();
        }}
      />
    </>
  );
}
