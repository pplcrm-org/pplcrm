/**
 * The parts of Gmail's REST answers that the sync reads. Gmail leaves out what a message does not
 * have, so every field it can leave out is optional. The answers are not checked at run time.
 */
export interface GmailHeader {
  name: string;
  value: string;
}

/** A message body, or one part of it; parts can hold parts. */
export interface GmailPart {
  mimeType?: string;
  filename?: string;
  headers?: GmailHeader[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  labelIds?: string[];
  payload?: GmailPart;
}

export interface GmailMessageList {
  messages?: Pick<GmailMessage, 'id'>[];
  nextPageToken?: string;
}

export interface GmailAttachmentBody {
  data?: string;
}

/** The value of a header, whatever the case of its name; null when the header is absent. */
export function gmailHeader(headers: GmailHeader[] | undefined, name: string): string | null {
  return headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? null;
}
