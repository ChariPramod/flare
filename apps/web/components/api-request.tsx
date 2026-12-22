'use client';

import { Code } from 'lucide-react';
import { useState } from 'react';
import { useApi } from '../lib/api';
import { pathOf, requestCode, type ApiCall } from '../lib/request-code';
import { CodeSamples } from './code-samples';
import { Button } from './ds/button';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader } from './ds/dialog';
import { TextLink } from './ds/text-link';

export const useApiAddress = () => useApi<{ api_url: string }>('platform/me').data?.api_url;

export function consoleHref({ method = 'GET', body, ...place }: ApiCall) {
  const params = new URLSearchParams({ method, path: pathOf(place) });
  if (body !== undefined) params.set('body', JSON.stringify(body));
  return `/settings/console?${params}`;
}

export function ApiRequestDialog({
  open,
  onOpenChange,
  title = 'Do this with the API',
  description = 'The same request, ready to paste. It reads your key from FLARE_API_KEY.',
  call,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: string;
  description?: string;
  call: ApiCall;
}) {
  const address = useApiAddress();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="wide">
        <DialogHeader title={title} description={description} />
        <DialogBody>
          <CodeSamples samples={requestCode(call, address)} />
        </DialogBody>
        <DialogFooter>
          <TextLink href={consoleHref(call)} arrow>
            Try it in the API console
          </TextLink>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ApiRequestButton({
  size = 'sm',
  label = 'API request',
  ...rest
}: Omit<Parameters<typeof ApiRequestDialog>[0], 'open' | 'onOpenChange'> & {
  size?: 'sm' | 'md';
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size={size}
        variant="ghost"
        leading={<Code size={16} aria-hidden="true" />}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
      <ApiRequestDialog {...rest} open={open} onOpenChange={setOpen} />
    </>
  );
}
