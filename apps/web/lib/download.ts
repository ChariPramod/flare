import { responseJson } from './browser-transfers';

export function saveFile(name: string, content: Blob) {
  const url = URL.createObjectURL(content);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadFrom(path: string, name: string) {
  const response = await fetch(`/api/${path}`, { credentials: 'same-origin', redirect: 'error' });
  if (!response.ok) await responseJson(response);
  saveFile(name, await response.blob());
}

export async function sendText<T>(path: string, text: string) {
  return responseJson<T>(
    await fetch(`/api/${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      redirect: 'error',
      body: text,
    }),
  );
}
