import { inject, signal, Service } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { CampaignContextService } from '@frontend/services/campaign-context.service';
import { warnBeforeTabCloses } from '@frontend/services/unsaved-changes-guard';

import { ComposePayload, DraftPayload } from '../../ui/email-compose/email-compose';
import { EmailsService, draftIdOfSendError } from '../emails-service';
import { answerPatchOf, answeredOriginalOf } from '../answer-marker';
import { EmailCacheStore } from './email-cache.store';
import { EmailFoldersStore } from './email-folders.store';
import { type EmailId, EmailStateStore } from './email-state.store';
import type { EmailPatch } from './local-email-changes';
import { ALL_FOLDERS, EmailStatus } from '../../../../../../../../libs/common/src/lib/emails';
import type { EmailDraftType, EmailType } from '../../../../../../../../libs/common/src/lib/models';
import type { MovableFolderId } from '../../../../../../../../libs/common/src/lib/schemas/emails.schema';

/** How long after a send the automatic mailbox sync runs, so the server has had time to dispatch the email. */
const SYNC_AFTER_SEND_DELAY_MS = 4000;

/**
 * Shown when the server accepted an email and the folder reload after it failed. It says the
 * email was sent, because the request layer has already shown its own error for the failed
 * reload, and that error on its own reads as "the send failed".
 */
export const SENT_BUT_NOT_REFRESHED_MESSAGE =
  'Your email was sent. The folder list could not be refreshed, so reload the page to see it.';

/** How many do-not-contact addresses the warning lists by name before summarising the rest. */
const MAX_LISTED_DNC_ADDRESSES = 10;

/**
 * Rejection of {@link EmailActionsStore.sendEmail} when the user chose not to send after the
 * do-not-contact warning. Nothing was sent and no error was shown; the composer stays open.
 */
export class SendCancelledError extends Error {
  constructor() {
    super('Send cancelled');
    this.name = 'SendCancelledError';
  }
}

/** The warning text naming the do-not-contact recipients. */
export function doNotContactMessage(addresses: string[]): string {
  const listed = addresses.slice(0, MAX_LISTED_DNC_ADDRESSES).join(', ');
  const more = addresses.length - MAX_LISTED_DNC_ADDRESSES;
  const names = more > 0 ? `${listed} and ${more} more` : listed;
  return `These recipients are marked do not contact: ${names}. Send anyway?`;
}

/**
 * Every action here follows one rule: it rejects only when the server refused the change itself
 * (or never answered). The reload of the folder list and counts that follows an accepted change
 * goes through {@link EmailActionsStore.refreshAfterChange}, which never rejects, so a failed
 * reload is never reported as a failed change and never undoes one.
 */
@Service()
export class EmailActionsStore {
  public readonly sendingCount = signal(0);
  private readonly alerts = inject(AlertService);
  private readonly cache = inject(EmailCacheStore);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly folders = inject(EmailFoldersStore);
  private readonly state = inject(EmailStateStore);
  private readonly svc = inject(EmailsService);

  /**
   * The reload started by the most recent send. It settles when that reload has finished and it
   * never rejects. `deleteDraft` waits for it before starting its own reload: a draft that was
   * just sent is deleted straight after the send, and the reload that no longer contains the
   * draft has to be the one that arrives last.
   */
  private postSendRefresh: Promise<void> = Promise.resolve();

  constructor() {
    // The compose window may close during a send, and then the text exists only in the request.
    warnBeforeTabCloses(() => this.sendingCount() > 0);
  }

  public async addComment(emailId: EmailId, authorId: string, commentText: string): Promise<any> {
    const created = await this.svc.addComment(String(emailId), authorId, commentText);
    this.cache.appendCommentToHeader(emailId, created);
    this.cache.invalidateActivities(emailId);
    return created;
  }

  public async assignEmailToUser(emailId: EmailId, userId: string | null, assigneeName?: string | null): Promise<void> {
    const key = String(emailId);
    await this.updateProperty(
      key,
      { assigned_to: userId ?? undefined },
      () => this.svc.assign(key, userId, assigneeName),
      {
        // Do NOT force a folder reload: in a filtered virtual folder (Mine/Unassigned)
        // the just-assigned email would drop out of the list, and email-list's
        // auto-select effect would then yank the selection away — the user perceives
        // the assignment "reverting to Noone". The optimistic patch already reflects
        // the new owner; counts refresh so the sidebar updates. Folder membership
        // reconciles naturally on the next visit to the folder.
        refreshFolder: false,
        refreshCounts: true,
      },
    );
  }

  public async deleteComment(emailId: EmailId, commentId: string | number): Promise<void> {
    const key = String(emailId);
    const prevHeader = this.cache.getEmailHeaderById(key)(); // snapshot before change

    // Optimistic: remove from cache now
    this.cache.removeCommentFromHeader(key, commentId);

    try {
      await this.svc.deleteComment(key, String(commentId));
      this.cache.invalidateActivities(key);
    } catch (e) {
      console.error('deleteComment failed; rolling back', e);
      if (typeof prevHeader !== 'undefined') {
        this.cache.replaceHeader(key, prevHeader);
      } else {
        // If we somehow had no header snapshot, refetch to get back to server truth
        await this.svc
          .getEmailWithHeaders(key)
          .then((res: any) => {
            this.cache.replaceHeader(key, res?.header ?? null);
          })
          .catch(() => {
            /* ignore */
          });
      }
      throw e;
    }
  }

  public async deleteDraft(id: string): Promise<void> {
    await this.svc.deleteDraft(id);
    // See postSendRefresh: this reload must arrive after the one a send has just started.
    await this.postSendRefresh;
    await this.refreshAfterChange({
      folder: this.folders.currentSelectedFolderId() === ALL_FOLDERS.DRAFTS,
      counts: true,
    });
  }

  /** @param opts.permanent deletes an email that is in Trash for good; otherwise it moves to Trash. */
  public async deleteEmail(emailId: EmailId, opts?: { permanent: boolean }): Promise<void> {
    const key = String(emailId);
    try {
      await this.svc.delete(key, opts?.permanent ?? false);
    } catch (e) {
      this.alerts.showError(getUserErrorMessage(e, 'We couldn’t delete this email.'));
      throw e;
    }
    this.state.removeEmail(key);
    this.cache.invalidateActivities(key);
    if (!opts?.permanent) {
      this.alerts.showSuccess('Moved to Trash.', {
        label: 'Undo',
        // restoreFromTrash shows the reason for a failure.
        run: () => void this.restoreFromTrash(key).catch(() => undefined),
      });
    }
    await this.refreshAfterChange({ folder: true, counts: true });
  }

  public getDraft(id: string): Promise<EmailDraftType> {
    return this.svc.getDraft(id);
  }

  public async restoreFromTrash(emailId: EmailId): Promise<void> {
    const key = String(emailId);
    let restored: number;
    try {
      restored = await this.svc.restoreFromTrash([key]);
    } catch (e) {
      this.alerts.showError(getUserErrorMessage(e, 'Could not restore the email. Please try again.'));
      throw e;
    }
    if (restored === 0) {
      // Nothing moved, so the row stays. Not a rejection: the message has been shown.
      this.alerts.showError('The email could not be restored. Refresh the folder to see where it is now.');
      return;
    }
    this.state.removeEmail(key); // Remove from current state as it's no longer in Trash
    this.cache.invalidateActivities(key);
    await this.refreshAfterChange({ folder: true, counts: true });
  }

  public async saveDraft(input: DraftPayload): Promise<{ id: string }> {
    const saved = await this.svc.saveDraft(input);
    // Said once, for a new draft.
    if (!input.id) this.sayWhereDraftIs(input.campaignId);
    // The draft is saved, so its id goes back to the compose window whatever the reload does.
    // Without the id the next save would create a second draft instead of updating this one.
    const inDrafts = this.folders.currentSelectedFolderId() === ALL_FOLDERS.DRAFTS;
    await this.refreshAfterChange({ folder: inDrafts, counts: !inDrafts });
    return saved as { id: string };
  }

  /**
   * Sends an email. Resolves as soon as the server has accepted it and rejects, after showing
   * the reason, only when the server refused it or never answered.
   *
   * The folder reload that follows runs on its own and is not awaited here. A reload that fails
   * or never finishes must not hold the compose window open or be reported as a failed send:
   * the user would press Send again and the recipient would get the email twice (COM-2,
   * REVIEW8.md).
   *
   * Before sending, recipients marked do-not-contact are named in a confirm dialog. Inbox mail is
   * one-to-one, so this is a warning, not a block; choosing Cancel rejects with
   * {@link SendCancelledError} and shows no error.
   */
  public async sendEmail(input: ComposePayload): Promise<EmailType> {
    this.sendingCount.update((c) => c + 1);
    let created: EmailType;
    try {
      if (!(await this.confirmDoNotContact(input))) throw new SendCancelledError();
      try {
        created = await this.svc.sendEmail(input);
      } catch (e) {
        this.reportSendFailure(e, input);
        throw e;
      }
    } finally {
      this.sendingCount.update((c) => c - 1);
    }

    // The email is sent. Nothing from here on can make this method reject.
    // Show the original as replied / forwarded at once, without waiting for the folder reload.
    const mark = answeredOriginalOf(created);
    if (mark) {
      this.state.patchEmail(mark.email_id, answerPatchOf(mark));
      this.cache.invalidateActivities(mark.email_id);
    }
    this.postSendRefresh = this.refreshAfterSend();
    this.scheduleSyncAfterSend();

    return created;
  }

  public async toggleEmailFavoriteStatus(emailId: EmailId, isFavorite: boolean): Promise<void> {
    const key = String(emailId);
    const currentFolderId = this.folders.currentSelectedFolderId();
    await this.updateProperty(key, { is_favourite: isFavorite }, () => this.svc.setFavourite(key, isFavorite), {
      refreshFolder: currentFolderId === ALL_FOLDERS.FAVOURITES,
      refreshCounts: true,
    });
  }

  public async updateEmailStatus(emailId: EmailId, status: EmailStatus): Promise<void> {
    const key = String(emailId);
    const before = this.state.readEmail(key)?.status ?? 'open';
    const setStatus = async (): Promise<void> => {
      await this.svc.setStatus(key, status);
      if (status !== 'closed' || before === 'closed') return;
      this.alerts.showSuccess('Marked done.', { label: 'Undo', run: () => void this.undoDone(key, before) });
    };
    await this.updateProperty(key, { status }, setStatus, { refreshFolder: true, refreshCounts: true });
  }

  /**
   * Closes the email a reply has just answered. Never rejects: the reply is sent, and a failure here
   * is reported as what it is, an email that is still open.
   */
  public async markAnsweredDone(emailId: EmailId): Promise<void> {
    const key = String(emailId);
    // The reload started by the send may still show the email as open; this change comes after it.
    await this.postSendRefresh;
    let changed: string[];
    try {
      changed = await this.svc.setStatusMany([key], 'closed');
    } catch (e) {
      console.error('The reply was sent but the email it answers could not be closed', e);
      this.alerts.showError('Your reply was sent, but the email is still open. Mark it done from the inbox.');
      return;
    }
    const change = this.state.beginChange(key, { status: 'closed' });
    if (change) this.state.settleChange(change, true);
    this.cache.invalidateActivities(key);
    this.alerts.showSuccess(
      'Reply sent and email marked done.',
      changed.length > 0 ? { label: 'Undo', run: () => void this.undoDone(key, 'open') } : undefined,
    );
    await this.refreshAfterChange({ folder: true, counts: true });
  }

  /** Gives an email its status from before "Mark as done". By now the open folder may no longer list it. */
  private async undoDone(key: string, status: EmailStatus): Promise<void> {
    const change = this.state.beginChange(key, { status });
    try {
      await this.svc.setStatus(key, status);
    } catch (e) {
      if (change) this.state.settleChange(change, false);
      this.alerts.showError(getUserErrorMessage(e, 'The email is still marked done. Please try again.'));
      return;
    }
    if (change) this.state.settleChange(change, true);
    this.cache.invalidateActivities(key);
    await this.refreshAfterChange({ folder: true, counts: true });
  }

  public async toggleEmailReadStatus(emailId: EmailId, isRead: boolean): Promise<void> {
    const key = String(emailId);
    await this.updateProperty(key, { is_read: isRead }, () => this.svc.setEmailReadStatus(key, isRead), {
      refreshFolder: false,
      refreshCounts: true,
      writesActivity: false,
    });
  }

  public async moveToFolder(emailId: EmailId, folderId: MovableFolderId): Promise<void> {
    const key = String(emailId);
    try {
      await this.svc.moveToFolder(key, folderId);
    } catch (e) {
      this.alerts.showError(getUserErrorMessage(e, 'Could not move the email. Please try again.'));
      throw e;
    }
    this.state.removeEmail(key);
    this.cache.invalidateActivities(key);
    await this.refreshAfterChange({ folder: true, counts: true });
  }

  /**
   * Asks the server which recipients are do-not-contact and, when any are, asks the user whether
   * to send anyway. Resolves true to go ahead. A failed check never stops a send: it is logged
   * and the send continues, because the warning is advisory.
   */
  private async confirmDoNotContact(input: ComposePayload): Promise<boolean> {
    const addresses = [...input.to, ...input.cc, ...input.bcc];
    if (addresses.length === 0) return true;
    let doNotContact: string[];
    try {
      // The inbox has loaded the campaign context before anything can be composed; reading it
      // without ensureLoaded() keeps this check from starting a load of its own.
      const campaignId = input.campaignId ?? this.campaignContext.activeCampaignId();
      if (!campaignId) return true;
      const res = await this.svc.api.emails.checkRecipients.mutate(
        { campaignId, addresses },
        { context: { skipErrorHandler: true } },
      );
      doNotContact = res.doNotContact;
    } catch (e) {
      console.warn('The do-not-contact check failed; sending without it', e);
      return true;
    }
    if (doNotContact.length === 0) return true;
    return this.dialogs.confirm({
      title: 'Recipients marked do not contact',
      message: doNotContactMessage(doNotContact),
      variant: 'warning',
      confirmText: 'Send anyway',
      cancelText: 'Don’t send',
      emphasizeCancel: true,
    });
  }

  /**
   * Reloads the open folder and the folder counts after the server has accepted a change.
   *
   * Never rejects. A reload that fails is not a failure of the change before it, so the caller
   * has nothing to report or undo. The request layer has already shown its own message for the
   * failed request (ErrorService.handle), and the full error is logged here.
   *
   * @returns true when everything that was asked for reloaded.
   */
  public async refreshAfterChange(what: { counts: boolean; folder: boolean }): Promise<boolean> {
    try {
      const currentFolderId = this.folders.currentSelectedFolderId();
      if (what.folder && currentFolderId) {
        await this.folders.refreshFolder(currentFolderId);
      }
      if (what.counts) {
        await this.folders.refreshFolderCounts();
      }
      return true;
    } catch (e) {
      console.error('The inbox could not be reloaded after a change the server accepted', e);
      return false;
    }
  }

  /** The Drafts folder shows the selected campaign, so a draft filed in another one is not in it. */
  private sayWhereDraftIs(campaignId: string | undefined): void {
    if (!campaignId || campaignId === this.campaignContext.activeCampaignId()) return;
    const name = this.campaignContext.campaigns().find((c) => c.id === campaignId)?.name;
    if (!name) return;
    this.alerts.showInfo(`Your draft is in the campaign “${name}”. Select that campaign to find it in Drafts.`);
  }

  /** Shows why a send failed and, when the route kept the text in a draft, reloads Drafts. */
  private reportSendFailure(e: unknown, input: ComposePayload): void {
    this.alerts.showError(getUserErrorMessage(e, 'Could not send the email. Please try again.'));
    // The route kept the text in a draft: show it in the Drafts count (and list, when open).
    if (draftIdOfSendError(e)) {
      if (!input.draftId) this.sayWhereDraftIs(input.campaignId);
      void this.refreshAfterChange({
        folder: this.folders.currentSelectedFolderId() === ALL_FOLDERS.DRAFTS,
        counts: true,
      });
    }
  }

  /**
   * Reloads the open folder so a sent email shows in Outbox or Sent straight away. When the
   * reload fails, tells the user that the email itself was sent. Never rejects.
   */
  private async refreshAfterSend(): Promise<void> {
    const refreshed = await this.refreshAfterChange({ folder: true, counts: true });
    if (!refreshed) this.alerts.showSuccess(SENT_BUT_NOT_REFRESHED_MESSAGE);
  }

  /** Runs a mailbox sync shortly after a send, then reloads the open folder and the counts. */
  private scheduleSyncAfterSend(): void {
    setTimeout(() => {
      this.svc
        .syncEmails()
        .then(() => this.refreshAfterChange({ folder: true, counts: true }))
        .catch((err: unknown) => {
          console.warn('Auto-sync after send failed:', err);
        });
    }, SYNC_AFTER_SEND_DELAY_MS);
  }

  private async updateProperty(
    emailKey: string,
    patch: EmailPatch,
    serverCall: () => Promise<unknown>,
    opts?: { refreshFolder?: boolean; refreshCounts?: boolean; writesActivity?: boolean },
  ): Promise<void> {
    const change = this.state.beginChange(emailKey, patch);
    if (!change) {
      console.warn(`Email ${emailKey} not found in store`);
      return;
    }

    try {
      await serverCall();
    } catch (e) {
      this.state.settleChange(change, false);
      throw e;
    }
    this.state.settleChange(change, true);
    // Assigning and closing write to the email's activity list; marking read does not.
    if (opts?.writesActivity ?? true) this.cache.invalidateActivities(emailKey);
    // The server has the new value, so the row keeps it whatever the reload does (RX-7, REVIEW8.md:
    // a failed reload used to put the old value back on screen while the server held the new one).
    await this.refreshAfterChange({
      folder: opts?.refreshFolder ?? false,
      counts: opts?.refreshCounts ?? false,
    });
  }
}
