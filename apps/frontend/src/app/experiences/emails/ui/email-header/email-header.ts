import { UpperCasePipe } from '@angular/common';
import { Component, ElementRef, computed, effect, inject, input, output, signal, viewChild } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PersonsService } from '@experiences/persons/services/persons-service';
import { Tags } from '@experiences/tags/ui/tags';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@uxcommon/components/icons/icon';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';

import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { getUserErrorMessage } from '../../../../services/api/user-message';
import { AuthService } from '../../../../auth/auth-service';
import { answerMarkers } from '../../services/answer-marker';
import { EmailPrinter } from '../../services/email-printer';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailAssign } from '../email-assign/email-assign';
import { EmailCreateTaskDialog } from '../email-create-task-dialog/email-create-task-dialog';
import { DateFormatService } from '../../../../shared/services/date-format.service';
import { PcDatePipe } from '../../../../shared/pipes/pc-date.pipe';
import { PcDateTimePipe } from '../../../../shared/pipes/pc-date-time.pipe';

/** Feeds the unique `id`/`anchor-name` pairs each instance needs to anchor its popovers. */
let nextEmailHeaderId = 0;

@Component({
  selector: 'pc-email-header',
  // include swap for expand/collapse control
  imports: [
    CanWriteDirective,
    PcDatePipe,
    PcDateTimePipe,
    UpperCasePipe,
    EmailAssign,
    Icon,
    Menu,
    MenuTrigger,
    RouterLink,
    Tags,
    EmailCreateTaskDialog,
  ],
  host: {
    '(document:keydown)': 'handleDocumentKeydown($event)',
  },
  templateUrl: 'email-header.html',
})
export class EmailHeader {
  private readonly dates = inject(DateFormatService);
  /** False for a Viewer, who sees the values but may not change them. */
  protected readonly canWrite = inject(CAN_WRITE);
  private alertSvc = inject(AlertService);
  private readonly printer = inject(EmailPrinter);
  private store = inject(EmailsStore);
  private personsSvc = inject(PersonsService);
  private readonly auth = inject(AuthService);

  private readonly createTaskDialog = viewChild<EmailCreateTaskDialog>('createTaskDialog');

  protected headerData = computed(() => this.store.getEmailHeaderById(this.email()?.id)());
  /** "You replied on …" / "Sam forwarded on …" lines for the open email. */
  protected readonly answerMarkers = computed(() => answerMarkers(this.email(), this.auth.getUser()?.id, this.dates));
  protected isClosed = signal(false);
  protected isFavourite = signal(false);

  protected personTags = computed(() => {
    const person = this.headerData()?.person;
    return person?.tags?.map((t) => t.name) ?? [];
  });

  protected personIssues = computed(() => {
    const person = this.headerData()?.person;
    return person?.issues?.map((t) => t.name) ?? [];
  });

  protected editingName = signal(false);
  protected nameDraft = signal({ first_name: '', last_name: '' });
  private savingName = false;

  private readonly firstNameInput = viewChild<ElementRef<HTMLInputElement>>('firstNameInput');

  // Popover-mode dropdown plumbing (same idiom as pc-row-actions / pc-email-assign):
  // open/close state lives in the popover, not in :focus-within, so re-rendering the
  // name-edit controls inside the person card no longer dismisses it.
  private readonly popoverInstance = nextEmailHeaderId++;
  protected readonly personCardId = `pc-email-person-card-${this.popoverInstance}`;
  protected readonly personCardAnchor = `--pc-email-person-card-${this.popoverInstance}`;
  protected readonly recipientsMenuId = `pc-email-recipients-${this.popoverInstance}`;
  protected readonly recipientsMenuAnchor = `--pc-email-recipients-${this.popoverInstance}`;

  protected startEditName(person: { first_name?: string | null; last_name?: string | null }): void {
    this.nameDraft.set({ first_name: person.first_name ?? '', last_name: person.last_name ?? '' });
    this.editingName.set(true);
    setTimeout(() => this.firstNameInput()?.nativeElement.focus());
  }

  protected cancelEditName(): void {
    this.editingName.set(false);
  }

  protected async saveName(personId: string): Promise<void> {
    if (this.savingName) return;
    const { first_name, last_name } = this.nameDraft();
    // The user may open another email before the save ends.
    const emailId = this.email().id;
    this.savingName = true;
    try {
      await this.personsSvc.update(personId, { first_name: first_name.trim(), last_name: last_name.trim() });
      this.personsSvc.triggerRefresh();
      this.store.refreshEmailHeader(emailId);
      if (this.emailId() === emailId) this.editingName.set(false);
    } catch (e) {
      console.error('Failed to update name:', e);
      this.alertSvc.showError('We couldn’t update the name. Try again.');
    } finally {
      this.savingName = false;
    }
  }

  protected async onTagAdded(tagName: string) {
    const person = this.headerData()?.person;
    if (!person) return;
    const emailId = this.email().id;
    try {
      await this.personsSvc.attachTag(person.id, tagName, 'tag');
      this.personsSvc.triggerRefresh();
      this.store.refreshEmailHeader(emailId);
      this.alertSvc.showSuccess(`Tag "${tagName}" added`);
    } catch (e) {
      console.error('Failed to attach tag:', e);
      this.alertSvc.showError('We couldn’t add the tag. Try again.');
    }
  }

  protected async onTagRemoved(tagName: string) {
    const person = this.headerData()?.person;
    if (!person) return;
    const emailId = this.email().id;
    try {
      await this.personsSvc.detachTag(person.id, tagName, 'tag');
      this.personsSvc.triggerRefresh();
      this.store.refreshEmailHeader(emailId);
      this.alertSvc.showSuccess(`Tag "${tagName}" removed`);
    } catch (e) {
      console.error('Failed to detach tag:', e);
      this.alertSvc.showError('We couldn’t remove the tag. Try again.');
    }
  }

  protected async onIssueAdded(issueName: string) {
    const person = this.headerData()?.person;
    if (!person) return;
    const emailId = this.email().id;
    try {
      await this.personsSvc.attachTag(person.id, issueName, 'issue');
      this.personsSvc.triggerRefresh();
      this.store.refreshEmailHeader(emailId);
      this.alertSvc.showSuccess(`Issue "${issueName}" added`);
    } catch (e) {
      console.error('Failed to attach issue:', e);
      this.alertSvc.showError('We couldn’t add the issue. Try again.');
    }
  }

  protected async onIssueRemoved(issueName: string) {
    const person = this.headerData()?.person;
    if (!person) return;
    const emailId = this.email().id;
    try {
      await this.personsSvc.detachTag(person.id, issueName, 'issue');
      this.personsSvc.triggerRefresh();
      this.store.refreshEmailHeader(emailId);
      this.alertSvc.showSuccess(`Issue "${issueName}" removed`);
    } catch (e) {
      console.error('Failed to detach issue:', e);
      this.alertSvc.showError('We couldn’t remove the issue. Try again.');
    }
  }

  public readonly forward = output<void>();
  public readonly reply = output<void>();
  public readonly replyAll = output<void>();

  public email = input.required<EmailType>();
  private readonly emailId = computed(() => this.email().id);

  public isExpanded = this.store.isBodyExpanded;

  constructor() {
    // isFavourite and isClosed are settable, so can't use computed
    effect(() => {
      const email = this.email();

      this.isFavourite.set(email.is_favourite);
      this.isClosed.set(email.status === 'closed');
    });

    // This component is reused for the next email: a name typed for one sender must not be saved onto
    // another. It follows the id, because the email object is also replaced when it is marked read.
    effect(() => {
      this.emailId();
      this.editingName.set(false);
      this.nameDraft.set({ first_name: '', last_name: '' });
    });
  }

  public getFavouriteIcon() {
    return this.isFavourite() ? 'star-filled' : 'star';
  }

  protected async deleteEmail() {
    try {
      await this.store.deleteEmail(this.email().id);
    } catch (e) {
      console.error('Failed to delete email', e);
      // EmailActionsStore shows the reason for the failure.
    }
  }

  protected getAllRecipients() {
    return [...this.getToRecipients(), ...this.getCcRecipients(), ...this.getBccRecipients()];
  }

  protected getBccRecipients() {
    const header = this.headerData();
    return header?.email?.bcc_list || [];
  }

  protected getCcRecipients() {
    const header = this.headerData();
    return header?.email?.cc_list || [];
  }

  protected getDateSent(): Date | null {
    const header = this.headerData();
    return header?.email?.date_sent ? new Date(header.email.date_sent) : null;
  }

  protected getHeaderInfo() {
    const header = this.headerData();
    const email = this.email();
    const headers = headerFields(header?.email?.headers_json);

    return {
      subject: email.subject,
      date: this.getDateSent() || email.updated_at,
      from: email.from_email,
      to: email.to_email,
      messageId: headers['message-id'] || 'N/A',
      mailedBy: headers['x-mailer'] || headers['user-agent'] || 'N/A',
      signedBy: headers['dkim-signature'] ? 'DKIM Verified' : 'Not signed',
      security: headers['received-spf'] || 'N/A',
      returnPath: headers['return-path'] || 'N/A',
      replyTo: headers['reply-to'] || email.from_email,
    };
  }

  protected getToRecipients() {
    const header = this.headerData();
    return header?.email?.to_list || [];
  }

  protected getTrashText() {
    return this.isFolderTrash() ? 'Delete forever' : 'Move to Trash';
  }

  protected handleDocumentKeydown(ev: KeyboardEvent): void {
    if (ev.key === 'Escape' && this.isExpanded()) {
      this.store.toggleBodyExpanded();
      ev.stopPropagation();
      ev.preventDefault();
    }
  }

  protected handleForward() {
    this.forward.emit();
  }

  protected handleMarkAsUnread() {
    void this.store.toggleEmailReadStatus(this.email().id, false);
    this.store.selectEmail(null);
  }

  protected handleReply() {
    this.reply.emit();
  }

  protected handleReplyAll() {
    this.replyAll.emit();
  }

  protected isFolderTrash(): boolean {
    const fid = this.store.currentSelectedFolderId();
    return fid === ALL_FOLDERS.TRASH;
  }

  protected isFolderSpam(): boolean {
    const fid = this.store.currentSelectedFolderId();
    return fid === ALL_FOLDERS.SPAM;
  }

  protected async markAsSpam() {
    const emailId = this.email().id;
    try {
      await this.store.moveToFolder(emailId, ALL_FOLDERS.SPAM);
      this.alertSvc.showSuccess('Email marked as spam');
      this.store.closeMovedEmail(emailId);
    } catch (e) {
      console.error('Failed to mark email as spam', e);
      this.alertSvc.showError('We couldn’t mark this email as spam. Try again.');
    }
  }

  protected async moveToInbox() {
    const emailId = this.email().id;
    try {
      await this.store.moveToFolder(emailId, ALL_FOLDERS.INBOX);
      this.alertSvc.showSuccess('Email moved to Inbox');
      this.store.closeMovedEmail(emailId);
    } catch (e) {
      console.error('Failed to move email to Inbox', e);
      this.alertSvc.showError('We couldn’t move this email to the Inbox. Try again.');
    }
  }

  protected markAsDoneText() {
    return this.isClosed() ? 'Reopen' : 'Mark as done';
  }

  protected restoreFromTrash() {
    void this.store.restoreFromTrash(this.email().id);
  }

  protected async toggleClosed() {
    const email = this.email();
    const currentStatus = email.status || 'open';
    const newStatus = currentStatus === 'open' ? 'closed' : 'open';

    // Optimistically update UI
    this.isClosed.set(newStatus === 'closed');

    try {
      await this.store.updateEmailStatus(email.id, newStatus);
    } catch (_error) {
      // Revert UI state on error
      if (this.emailId() === email.id) this.isClosed.set(currentStatus === 'closed');
      this.alertSvc.showError('We couldn’t change the status of this email. Try again.');
    }
  }

  protected async printEmail(): Promise<void> {
    try {
      await this.printer.print(this.email());
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load this email for printing. Try again.'));
    }
  }

  protected handleCreateTask(): void {
    void this.createTaskDialog()?.open();
  }

  protected toggleExpand(): void {
    this.store.toggleBodyExpanded();
  }

  protected async toggleFavourite() {
    const e = this.email();
    this.isFavourite.update((value) => !value);
    return this.store.toggleEmailFavoriteStatus(e.id, this.isFavourite());
  }
}

/** The raw headers are stored as JSON: a name with its text. */
function headerFields(value: unknown): Record<string, string | undefined> {
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter((entry) => typeof entry[1] === 'string'));
}
