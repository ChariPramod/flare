import type { AppliedLabel } from './labels';

export type InboxRow = {
  id: string;
  name: string;
  email_address: string;
  from_name: string | null;
  unread: number;
  last_received: string | null;
  created_at: string;
};
export type Inbox = InboxRow & {
  domain_id: string;
  drafts: number;
  receiving_address: string | null;
};
export type Member = { id: string; name: string; email: string };
export type MailFolder = 'inbox' | 'archive' | 'spam' | 'sent' | 'trash';
export type Thread = {
  id: string;
  subject: string | null;
  snippet: string | null;
  assignee: Member | null;
  from: string | null;
  to: string[];
  cc: string[];
  bcc: string[];
  labels: AppliedLabel[];
  email_count: number;
  has_attachment: boolean;
  has_draft: boolean;
  read: boolean;
  received_at: string;
  folder: MailFolder;
  matched_email_id?: string;
};
export type ThreadDetail = {
  id: string;
  subject: string | null;
  folder: MailFolder;
  labels: AppliedLabel[];
  read: boolean;
  assignee: Member | null;
};
export type MailFile = { id: string; filename: string | null; size: number | null };
export type Email = {
  id: string;
  direction: 'inbound' | 'outbound';
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  reply_to: string[];
  subject: string | null;
  message_id: string | null;
  attachments: MailFile[];
  read: boolean;
  received_at: string;
  email_id: string | null;
  last_event: string | null;
  html: string | null;
  text: string | null;
  reply_text: string | null;
};
export type StoredFile = { id: string; filename: string; size: number };
export type DraftAuthor = { type: 'person' | 'api_key'; id: string; name: string } | null;
export type DraftSummary = {
  id: string;
  type: 'reply' | 'standalone';
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string | null;
  thread_id: string | null;
  reply_to_email_id: string | null;
  author: 'agent' | 'user';
  created_by: DraftAuthor;
  needs_approval: boolean;
  updated_at: string;
  attachments: StoredFile[];
  snippet: string | null;
};
export type Draft = DraftSummary & { html: string | null; text: string | null };
export type Listed<T> = { data: T[]; has_more: boolean };

export const inboxPath = (inbox: string) => `platform/inboxes/${inbox}`;
export const threadPath = (inbox: string, thread: string) =>
  `${inboxPath(inbox)}/threads/${thread}`;
export const draftPath = (inbox: string, draft: string) => `${inboxPath(inbox)}/drafts/${draft}`;
