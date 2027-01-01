import { Service, computed, debounced, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { CampaignContextService } from '@frontend/services/campaign-context.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { EmailStatus } from '../../../../../../../../libs/common/src';

import type { EmailFolderType, EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { EmailsService, type MailboxSyncState } from '../emails-service';
import { EmailActionsStore } from './email-actions.store';
import { EmailCacheStore } from './email-cache.store';
import { EmailFoldersStore } from './email-folders.store';
import { type EmailId, EmailStateStore } from './email-state.store';
import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import type { MovableFolderId } from '../../../../../../../../libs/common/src/lib/schemas/emails.schema';
import type { EmailSortOrder } from './email-folders.store';

/** How often a manual sync asks whether the mailbox is still syncing, and how many times (5 minutes). */
const SYNC_POLL_INTERVAL_MS = 3000;
const SYNC_POLL_ATTEMPTS = 100;

@Service()
export class EmailsStore {
  // ----------------- Lazy per-email fallback -----------------
  //  private readonly _checked = new Set<string>();
  private readonly router = inject(Router);
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly actions = inject(EmailActionsStore);
  private readonly cache = inject(EmailCacheStore);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly emailSvc = inject(EmailsService);

  private readonly _isSyncing = signal(false);
  public readonly isSyncing = this._isSyncing.asReadonly();

  /** When the last successful sync of each campaign's mailboxes completed, by campaign id. */
  private readonly lastSyncedByCampaign = signal<Readonly<Record<string, Date>>>({});
  /** That time for the active campaign — powers the "Synced …" evidence line (§2). */
  public readonly lastSyncedAt = computed<Date | null>(() => {
    const campaignId = this.campaignContext.activeCampaignId();
    return campaignId ? (this.lastSyncedByCampaign()[campaignId] ?? null) : null;
  });

  /** Emails being deleted now, so that a second press of Delete does nothing. */
  private readonly deleting = new Set<string>();

  /*
  private readonly ensureHasAttachmentOnOpen = effect(() => {
    const id = this.currentSelectedEmailId();
    if (!id) return;

    // Skip if already known or in-flight
    if (this.state.hasAttachment(id)() !== undefined) return;
    if (this._checked.has(id)) return;
    this._checked.add(id);

    // Ask backend for this one email
    this.emailSvc
      .hasAttachment(id)
      .then((has) => {
        this.state.setHasAttachment(id, !!has);
      })
      .catch(() => {
        // leave as undefined on error; next open can retry
        this._checked.delete(id);
      });
  });
  */
  private readonly folders = inject(EmailFoldersStore);
  private readonly state = inject(EmailStateStore);

  public readonly allFolders = this.folders.allFolders;

  public readonly currentSelectedEmail = this.state.currentSelectedEmail;

  public readonly currentSelectedEmailId = this.state.currentSelectedEmailId;

  public readonly currentSelectedFolderId = this.folders.currentSelectedFolderId;

  public readonly hasMore = this.folders.hasMore;
  public readonly isLoadingMore = this.folders.isLoadingMore;

  public readonly emailsInSelectedFolder = computed(() => {
    const fid = this.folders.currentSelectedFolderId();
    if (!fid) return [] as EmailType[];
    return this.state.emailsInFolderWithFlags(fid)();
  });
  public readonly emailsLoading = this.folders.isLoading;
  public readonly emailsFetching = this.folders.isFetching;

  // ----------------- Cache computed factories -----------------
  public readonly getEmailBodyById = this.cache.getEmailBodyById;
  public readonly getEmailHeaderById = this.cache.getEmailHeaderById;
  public readonly emailLoadFailed = this.cache.emailLoadFailed;
  public readonly emailLoading = this.cache.emailLoading;
  public readonly getEmailActivitiesById = this.cache.getEmailActivitiesById;

  public readonly isBodyExpanded = this.state.isBodyExpanded;

  // `selectedMailId`, not the raw selection: a selected draft must never be marked as read, because
  // its id names a different record in the emails table. And only an email the user chose: the
  // first row the list selects on its own when a folder opens, or the next row after a delete,
  // stays unread.
  private readonly chosenMailId = computed(() => {
    const id = this.state.selectedMailId();
    return id && id === this.state.chosenEmailId() ? id : null;
  });
  private debouncedSelectedEmailId = debounced(this.chosenMailId, 1000);

  constructor() {
    effect(() => {
      // The effect tracks this because it's OUTSIDE untracked()
      const targetId = this.debouncedSelectedEmailId.value();

      if (targetId) {
        // Run the email lookup and update INSIDE untracked()
        // Now, if the user manually changes 'is_read' to false, this effect will NOT re-run.
        untracked(() => {
          const emailObj = this.state.readEmail(targetId);

          if (emailObj && !emailObj.is_read) {
            void this.actions.toggleEmailReadStatus(targetId, true);
          }
        });
      }
    });
  }

  // ----------------- Mutations (actions) -----------------
  public addComment(emailId: EmailId, authorId: string, commentText: string) {
    return this.actions.addComment(emailId, authorId, commentText);
  }

  public assignEmailToUser(emailId: EmailId, userId: string | null, assigneeName?: string | null) {
    return this.actions.assignEmailToUser(emailId, userId, assigneeName);
  }

  public deleteComment(emailId: EmailId, commentId: string | number) {
    return this.actions.deleteComment(emailId, commentId);
  }

  /**
   * Deletes an email. An email in Trash is deleted for good, so that asks first; the others move
   * to Trash at once, because they can be restored from there. Only a delete that was asked about is
   * sent as permanent.
   *
   * @returns false when the user cancelled, or when this email is already being deleted.
   */
  public async deleteEmail(emailId: EmailId): Promise<boolean> {
    const key = String(emailId);
    if (this.deleting.has(key)) return false;
    this.deleting.add(key);
    try {
      return await this.askAndDelete(key);
    } finally {
      this.deleting.delete(key);
    }
  }

  private async askAndDelete(key: string): Promise<boolean> {
    const inTrash =
      this.state.readEmail(key)?.folder_id === ALL_FOLDERS.TRASH ||
      this.currentSelectedFolderId() === ALL_FOLDERS.TRASH;
    if (inTrash) {
      const confirmed = await this.dialogs.confirm({
        title: 'Delete this email forever?',
        message:
          'It is removed from pplCRM with its comments and attachments. You cannot undo this. ' +
          'The copy in the connected mailbox is not affected.',
        variant: 'danger',
        icon: 'trash-forever',
        confirmText: 'Delete forever',
        cancelText: 'Cancel',
        allowBackdropClose: false,
      });
      if (!confirmed) return false;
      await this.actions.deleteEmail(key, { permanent: true });
      return true;
    }
    await this.actions.deleteEmail(key);
    return true;
  }

  /** Deletes a draft through the drafts endpoint. A draft id names a different record than an email id. */
  public deleteDraft(draftId: string) {
    return this.actions.deleteDraft(draftId);
  }

  public readonly sortOrder = this.folders.sortOrder;

  public setSortOrder(order: EmailSortOrder) {
    return this.folders.setSortOrder(order);
  }

  public readonly searchText = this.folders.searchText;

  public setSearch(text: string) {
    return this.folders.setSearch(text);
  }

  /** Reloads the folders and the open folder's list; see EmailFoldersStore.enterInbox. */
  public enterInbox() {
    return this.folders.enterInbox();
  }

  /** Stops the inbox auto-refresh at once, e.g. when the inbox page is destroyed; see EmailFoldersStore.startAutoRefresh. */
  public stopAutoRefresh(): void {
    this.folders.stopAutoRefresh();
  }

  // ----------------- Loads -----------------
  public loadAllFolders() {
    return this.folders.loadAllFolders();
  }

  public loadAllFoldersWithCounts() {
    return this.folders.loadAllFoldersWithCounts();
  }

  public loadEmailBody(emailId: EmailId) {
    return this.cache.loadEmailBody(emailId);
  }

  public loadEmailWithHeaders(emailId: EmailId) {
    return this.cache.loadEmailWithHeaders(emailId);
  }

  public refreshEmailHeader(emailId: EmailId) {
    return this.cache.refreshEmailHeader(emailId);
  }

  public loadEmailActivities(emailId: EmailId) {
    return this.cache.loadEmailActivities(emailId);
  }

  public async loadEmailsForFolder(folderId: EmailId) {
    const rows = await this.folders.loadEmailsForFolder(String(folderId));

    // Prefer IDs from the response; fallback to state if needed
    const ids =
      (Array.isArray(rows) ? rows.map((e) => String(e.id)) : []) ||
      this.state.emailIdsByFolderId()[String(folderId)] ||
      [];

    if (!ids.length) return rows;

    try {
      const partial: Partial<Record<string, boolean>> = await this.emailSvc.hasAttachmentByEmailIds(ids as string[]);

      const merged: Record<string, boolean> = {};
      for (const id of ids) {
        const key = String(id); // <- normalize the key
        merged[key] = !!partial[key];
      }
      this.state.setManyHasAttachment(merged);
    } catch {
      // ignore failures; UI can lazily resolve per-email elsewhere
    }

    return rows;
  }

  public refreshFolderCounts() {
    return this.folders.refreshFolderCounts();
  }

  public restoreFromTrash(emailId: EmailId) {
    return this.actions.restoreFromTrash(emailId);
  }

  /**
   * @param opts.chosen true when the user picked the email (click, keyboard, link). Only a chosen
   * email is marked as read after it has been open for a moment.
   */
  public selectEmail(email: EmailType | { id: EmailId } | null, opts?: { chosen?: boolean }): void {
    this.state.selectEmail(email, opts);
  }

  /**
   * True when the selected email stays open although the folder's list no longer has it; see
   * {@link EmailStateStore.staysOpenUnlisted}.
   */
  public staysOpenUnlisted(emailId: EmailId): boolean {
    return this.state.staysOpenUnlisted(String(emailId));
  }

  /**
   * Ends the selection after `emailId` has been moved away. An email the user opened while the move
   * was running stays open.
   */
  public closeMovedEmail(emailId: EmailId): void {
    const chosen = this.state.chosenEmailId();
    if (chosen === null || chosen === String(emailId)) this.selectEmail(null);
  }

  public selectFolder(folder: EmailFolderType | null): void {
    this.folders.selectFolder(folder);
  }

  public toggleBodyExpanded(): void {
    this.state.toggleBodyExpanded();
  }

  public toggleEmailFavoriteStatus(emailId: EmailId, isFavorite: boolean) {
    return this.actions.toggleEmailFavoriteStatus(emailId, isFavorite);
  }

  public toggleEmailReadStatus(emailId: EmailId, isRead: boolean) {
    // The user set the read state of this email by hand, so the open-for-a-moment timer must not
    // mark it read again (right-click → Mark as unread selects the email first).
    if (this.state.chosenEmailId() === String(emailId)) this.state.chosenEmailId.set(null);
    return this.actions.toggleEmailReadStatus(emailId, isRead);
  }

  public moveToFolder(emailId: EmailId, folderId: MovableFolderId) {
    return this.actions.moveToFolder(emailId, folderId);
  }

  public loadNextPage() {
    return this.folders.loadNextPage();
  }

  public updateEmailStatus(emailId: EmailId, status: EmailStatus) {
    return this.actions.updateEmailStatus(emailId, status);
  }

  // ----------------- Syncing -----------------
  /**
   * Runs a manual sync and reports the result. Never rejects: every failure is shown to the user
   * here, so a caller in a template has nothing left to handle.
   */
  public async syncEmails(): Promise<SyncResult | null> {
    this._isSyncing.set(true);
    const campaignId = this.campaignContext.activeCampaignId();
    try {
      const result = await this.emailSvc.syncEmails();

      // Poll status every 3 seconds for up to 5 minutes (100 attempts)
      let finished: MailboxSyncState[] | null = null;
      for (let attempt = 0; attempt < SYNC_POLL_ATTEMPTS && !finished; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, SYNC_POLL_INTERVAL_MS));
        const states = await this.emailSvc.getMailboxSyncStates();
        // A status that could not be read says nothing, so keep asking.
        if (!states || states.some((s) => s.syncing)) continue;
        // The server stores the outcome around the moment the sync ends, so a check that lands in
        // that moment can still carry the outcome from before. Read it once more.
        finished = (await this.emailSvc.getMailboxSyncStates()) ?? states;
      }

      // Reload current folder emails and counts
      const currentFolderId = this.currentSelectedFolderId();
      if (currentFolderId) {
        await this.folders.refreshFolder(currentFolderId);
      }
      await this.refreshFolderCounts();
      // A sync can fail when it is started, or later while it runs. A successful one clears the
      // stored error, so an error that is there at the end is from this sync.
      const failed = (finished ?? []).filter((s) => s.failed || s.needsReconnect);
      const failedProviders = [...new Set([...result.failedProviders, ...failed.map((s) => s.provider)])];
      const needsReconnect = result.needsReconnect || failed.some((s) => s.needsReconnect);
      if (failedProviders.length > 0) {
        // A provider that was connected failed to sync — never show the success toast for
        // that (this store used to say "Inbox synced. No new emails" over a failed sync).
        this.alerts.showError(
          `We couldn’t sync your ${failedProviders.join(' and ')} mail. ` +
            (needsReconnect ? 'Reconnect the account under Workspace → Email sync.' : 'Try again.'),
        );
      } else if (!finished) {
        // The wait ran out while the mailbox was still syncing: say so instead of "synced".
        this.alerts.showSuccess(
          'The sync is still running. New emails will appear in the inbox as it finishes; refresh the folder in a few minutes.',
        );
      } else {
        // After a switch to another campaign the answers above are about that campaign's mailboxes.
        if (campaignId && campaignId === this.campaignContext.activeCampaignId()) {
          this.lastSyncedByCampaign.update((times) => ({ ...times, [campaignId]: new Date() }));
        }
        this.alerts.showSuccess('Inbox synced');
      }
      return result;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      // Only the client-side "nothing connected" error is matched by message — it is thrown
      // locally by emails-service, so it survives verbatim. The backend-message matches that
      // used to sit here ('No Microsoft account connected', 'Token refresh failed', …) were
      // dead in production, where those messages are replaced by a generic string; provider
      // failures now come back as `failedProviders` above, not as exceptions.
      if (msg.includes('No email accounts connected')) {
        const confirmed = await this.dialogs.confirm({
          title: 'Email account connection required',
          message:
            'No email account is connected. Would you like to connect a Microsoft or Google account now under Workspace → Email sync?',
          variant: 'info',
          confirmText: 'Go to Email sync',
          cancelText: 'Cancel',
        });
        if (confirmed) {
          // The section is a route segment, not a query param — `?tab=email-sync` was read by
          // nothing, so this button landed on Organization instead of the page that
          // connects a mailbox. Bare /workspace is now the section index, which would be an
          // even less useful place to drop someone who just asked to connect an account.
          void this.router.navigate(['/workspace', 'email-sync']);
        }
      } else {
        this.alerts.showError(getUserErrorMessage(e, 'We couldn’t sync your mail. Try again.'));
      }
      return null;
    } finally {
      this._isSyncing.set(false);
    }
  }
}

type SyncResult = Awaited<ReturnType<EmailsService['syncEmails']>>;
