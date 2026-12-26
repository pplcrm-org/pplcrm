/**
 * The parts of Microsoft Graph's answers that the sync reads. Graph leaves out, or sends as null, what
 * a message does not have. The answers are not checked at run time.
 */
export interface GraphRecipient {
  emailAddress?: { name?: string | null; address?: string | null } | null;
}

export interface GraphMessage {
  id?: string;
  /** Set on a delta entry for a message that left the folder. */
  '@removed'?: unknown;
  subject?: string | null;
  from?: GraphRecipient | null;
  toRecipients?: GraphRecipient[] | null;
  ccRecipients?: GraphRecipient[] | null;
  bccRecipients?: GraphRecipient[] | null;
  replyTo?: GraphRecipient[] | null;
  body?: { content?: string | null; contentType?: string | null } | null;
  receivedDateTime?: string | null;
  internetMessageId?: string | null;
}

export interface GraphAttachment {
  '@odata.type'?: string;
  id?: string;
  name?: string | null;
  contentType?: string | null;
  size?: number;
  isInline?: boolean;
  contentId?: string | null;
  contentBytes?: string | null;
}

export interface GraphPage<T> {
  value?: T[];
  '@odata.nextLink'?: string;
  '@odata.deltaLink'?: string;
}
