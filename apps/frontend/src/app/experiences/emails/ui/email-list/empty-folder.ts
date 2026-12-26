import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';

/** What an empty folder offers to do next. */
export type EmptyFolderAction =
  { kind: 'folder'; folderId: string; label: string } | { kind: 'new' } | { kind: 'sync' };

export interface EmptyFolder {
  action: EmptyFolderAction;
  title: string;
}

const GO_TO_INBOX: EmptyFolderAction = { kind: 'folder', folderId: ALL_FOLDERS.INBOX, label: 'Open the Inbox' };

const EMPTY_FOLDERS: Readonly<Record<string, EmptyFolder>> = {
  [ALL_FOLDERS.FAVOURITES]: { title: 'No starred emails', action: GO_TO_INBOX },
  [ALL_FOLDERS.UNASSIGNED]: { title: 'Every open email has an owner', action: GO_TO_INBOX },
  [ALL_FOLDERS.ASSIGNED_TO_ME]: {
    title: 'No open emails are assigned to you',
    action: { kind: 'folder', folderId: ALL_FOLDERS.UNASSIGNED, label: 'See unassigned emails' },
  },
  [ALL_FOLDERS.ALL_OPEN]: { title: 'No open emails', action: GO_TO_INBOX },
  [ALL_FOLDERS.CLOSED]: { title: 'No emails are marked done', action: GO_TO_INBOX },
  [ALL_FOLDERS.INBOX]: { title: 'No emails in the Inbox', action: { kind: 'sync' } },
  [ALL_FOLDERS.DRAFTS]: { title: 'No drafts', action: { kind: 'new' } },
  [ALL_FOLDERS.OUTBOX]: { title: 'No emails are waiting to be sent', action: GO_TO_INBOX },
  [ALL_FOLDERS.SENT]: { title: 'No sent emails', action: GO_TO_INBOX },
  [ALL_FOLDERS.TRASH]: { title: 'Trash is empty', action: GO_TO_INBOX },
  [ALL_FOLDERS.SPAM]: { title: 'No spam', action: GO_TO_INBOX },
};

export function emptyFolderOf(folderId: string | null): EmptyFolder {
  return EMPTY_FOLDERS[folderId ?? ''] ?? { title: 'No emails', action: GO_TO_INBOX };
}
