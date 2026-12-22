import { notifyAuthenticationRequired } from '../../lib/api';
import { ApiError, responseJson } from '../../lib/browser-transfers';
import type { Author } from '../content-author';

export type Picture = {
  id: string;
  name: string;
  url: string;
  content_type: string;
  size: number;
  width: number;
  height: number;
  created_by: Author;
  created_at: string;
};

export const imageRules = {
  extensions: ['.png', '.jpg', '.jpeg', '.gif', '.webp'],
  maxBytes: 5_000_000,
};

export function uploadImage(
  file: File,
  { signal, onSent }: { signal: AbortSignal; onSent: (bytes: number) => void },
) {
  const form = new FormData();
  form.append('file', file);
  return new Promise<Response>((resolve, reject) => {
    const request = new XMLHttpRequest();
    signal.addEventListener('abort', () => request.abort());
    request.upload.onprogress = ({ loaded }) => onSent(Math.min(loaded, file.size));
    request.onload = () =>
      resolve(new Response(request.responseText, { status: request.status || 503 }));
    request.onerror = () =>
      reject(new ApiError('The connection broke off. Check it and try again.', 503));
    request.onabort = () => reject(new DOMException('Stopped', 'AbortError'));
    request.open('POST', '/api/platform/images');
    request.send(form);
  })
    .then((response) => responseJson<Picture>(response))
    .catch((error: unknown) => {
      notifyAuthenticationRequired(error);
      throw error;
    });
}
