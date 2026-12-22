import type { EmailTag } from './email-filter';
import { readTags } from './email-filter';
import { emailProblem } from './ds/tags';

export type EmailRequest = {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  reply_to?: string[];
  subject: string;
  text?: string;
  html?: string;
  headers?: Record<string, string>;
  tags?: EmailTag[];
  attachments: { filename?: string; content_type?: string; size?: number }[];
};
export type EmailDraft = {
  request: Partial<EmailRequest>;
  trafficClass?: string | null;
  title?: string;
  note?: { title: string; text: string };
};

export function fileSize(bytes: number) {
  if (bytes >= 1024 * 1024)
    return `${(bytes / (1024 * 1024)).toLocaleString(undefined, { maximumFractionDigits: 2 })} MiB`;
  if (bytes >= 1024)
    return `${(bytes / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KiB`;
  return `${bytes.toLocaleString()} bytes`;
}

export const listOf = (value: unknown) =>
  String(value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

function addressProblem(value: unknown, required: string) {
  const list = listOf(value);
  if (!list.length) return required;
  for (const item of list) {
    const problem = emailProblem(item.match(/<([^<>]+)>$/)?.[1] ?? item);
    if (problem) return `${item}: ${problem.charAt(0).toLowerCase()}${problem.slice(1)}`;
  }
  return '';
}

const plainTag = /^[A-Za-z0-9_-]+$/;
function tagProblem(value: unknown) {
  const wrong = readTags(String(value ?? '')).find(
    ({ name, value: held }) => !plainTag.test(name) || (held && !plainTag.test(held)),
  );
  return wrong ? 'Use letters, numbers, dashes and underscores, like category:receipt.' : '';
}

export function findProblems(form: Record<string, unknown>) {
  return {
    from: addressProblem(form.from, 'Enter the sender address.'),
    to: addressProblem(form.to, 'Enter at least one recipient.'),
    cc: addressProblem(form.cc, ''),
    bcc: addressProblem(form.bcc, ''),
    subject: String(form.subject ?? '').trim() ? '' : 'Enter a subject.',
    body: String(form.body ?? '').trim() ? '' : 'Write the message.',
    tags: tagProblem(form.tags),
  };
}
export type Problems = Partial<ReturnType<typeof findProblems>>;

export function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]!);
    reader.onerror = () =>
      reject(new Error(`Could not read ${file.name}. Try selecting the file again.`));
    reader.onabort = () =>
      reject(new Error(`Reading ${file.name} was interrupted. Your message is still here.`));
    reader.readAsDataURL(file);
  });
}

export function copyOf(request: EmailRequest, trafficClass?: string | null): EmailDraft {
  return {
    request,
    trafficClass,
    title: 'New email from this one',
    note: {
      title: 'Copied from an earlier email',
      text: [
        'Check the recipients before you send. This creates a new email.',
        Object.keys(request.headers ?? {}).length > 0 && 'Its custom headers are copied too.',
        request.attachments.length > 0 && 'Attachments are not copied, so add them again.',
      ]
        .filter(Boolean)
        .join(' '),
    },
  };
}
