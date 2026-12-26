import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, viewChild } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@uxcommon/components/icons/icon';

import { EmailsService } from '../../services/emails-service';
import { EmailsStore } from '../../services/store/emailstore';
import { EmailSelectionStore } from '../../services/store/email-selection.store';
import { EmailStateStore } from '../../services/store/email-state.store';
import { EmailBody } from '../email-body/email-body';
import { ComposeEmailComponent, ComposeInitial, ComposeReplyLink } from '../email-compose/email-compose';
import { EmailDetails } from '../email-details/email-details';
import { EmailFolderList } from '../email-folder-list/email-folder-list';
import { EmailList } from '../email-list/email-list';
import { MailboxReconnectBanner } from '../mailbox-reconnect-banner/mailbox-reconnect-banner';
import { EmailPersonRail } from '../email-person-rail/email-person-rail';
import { ALL_FOLDERS, EMAIL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { effectivePlanKey, planAllowsFeature, isPrivilegedRole } from '@common';
import type { EmailFolderType, EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { AuthService } from '@frontend/auth/auth-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { CampaignContextService } from '../../../../services/campaign-context.service';
import {
  type OriginalMessage,
  buildForwardBody,
  buildReplyBody,
  prefixedSubject,
  readHeader,
  replyAllRecipients,
  replyTargets,
} from '../../services/reply-builder';
import { answerFieldsOf } from '../../services/answer-marker';
import { Router, RouterLink } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import { DateFormatService } from '../../../../shared/services/date-format.service';

/** The single keys that write, reply to or change an email. */
const WRITE_KEYS: ReadonlySet<string> = new Set(['c', 'r', 'a', 'f', 'e', 's', 'x', '#']);

/** The folders a link can open, as they are named in the address: `/inbox?folder=unassigned`. */
const LINK_FOLDERS: ReadonlyMap<string, string> = new Map([
  ['unassigned', ALL_FOLDERS.UNASSIGNED],
  ['mine', ALL_FOLDERS.ASSIGNED_TO_ME],
  ['open', ALL_FOLDERS.ALL_OPEN],
]);

/** Width of the email list beside the open email. It gives way, down to 12rem, before the email does. */
const LIST_WIDTH = 'md:w-64 md:min-w-48 lg:w-80 xl:w-96';

@Component({
  selector: 'pc-email-client',
  imports: [
    EmailFolderList,
    EmailList,
    EmailDetails,
    EmailBody,
    ComposeEmailComponent,
    EmailPersonRail,
    Icon,
    MailboxReconnectBanner,
    RouterLink,
  ],
  host: {
    class: 'block h-full',
    '(document:keydown)': 'handleDocumentKeydown($event)',
  },
  templateUrl: 'email-client.html',
})
export class EmailClient {
  private readonly composer = viewChild<ComposeEmailComponent>('composer');

  private readonly dates = inject(DateFormatService);
  private authService = inject(AuthService);
  private readonly canWrite = inject(CAN_WRITE);
  private readonly alertSvc = inject(AlertService);

  protected readonly store = inject(EmailsStore);
  private readonly selection = inject(EmailSelectionStore);
  private readonly stateStore = inject(EmailStateStore);
  private readonly emailSvc = inject(EmailsService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly campaignContext = inject(CampaignContextService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  /** Goes up by one with each reply, forward or new email the user asks for; see {@link beginAnswer}. */
  private composeRequests = 0;

  protected composePrefill = signal<ComposeInitial | null>(null);
  protected draftIdToLoad = signal<string | null>(null);
  protected isComposing = signal(false);
  /**
   * Goes up by one each time a compose window is opened; the template builds a new composer for
   * each number. Closing one email and opening the next happens before the page redraws, so
   * without this the old composer stayed on screen with its attached files and its draft id, and
   * they went out with the next email.
   */
  protected readonly composeSession = signal(0);

  protected mobileView = this.stateStore.mobilePanelView;

  /**
   * The shared inbox is Grassroots+ (demo workspaces gate as the top tier via
   * `effectivePlanKey` — the seeded demo inbox is part of the test drive). Mirrors the
   * server's `inboxAccessGate`, which blocks the emails endpoints outright on Free: rendering
   * the client would only produce a wall of "requires Grassroots" toasts, so the page swaps to
   * an upgrade panel instead. The `g i` chord and the dimmed sidebar entry keep the module
   * discoverable.
   */
  protected readonly inboxPlanLocked = computed(() => {
    const user = this.authService.getUserSignal()();
    return !planAllowsFeature(effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at), 'inbox');
  });

  /** The Billing page is for admins and owners. Everyone else is told whom to ask. */
  protected readonly canUpgrade = computed(() => isPrivilegedRole(this.authService.getUserSignal()()?.role));

  protected folderPanelClass = computed(() =>
    this.mobileView() === 'folders' ? 'flex-1 min-w-0 md:flex-none' : 'hidden md:block',
  );

  protected listPanelClass = computed(() =>
    this.mobileView() === 'list'
      ? `flex flex-col h-full flex-1 min-w-0 md:flex-initial ${LIST_WIDTH}`
      : `hidden md:flex md:flex-col md:h-full ${LIST_WIDTH}`,
  );

  protected detailPanelClass = computed(() =>
    this.mobileView() === 'detail'
      ? 'flex flex-col flex-1 min-w-0 h-full p-4 pt-2 relative z-10 bg-base-100'
      : 'hidden md:flex md:flex-col md:flex-1 md:h-full md:min-w-[340px] md:p-4 md:pt-2 md:relative md:z-10 bg-base-100',
  );

  /** The person context rail (§5) shows only for a real selection on desktop. */
  protected showPersonRail = computed(() => !!this.selectedEmail() && !this.isComposing() && !this.isBodyExpanded());

  constructor() {
    effect(() => {
      const id = this.email();
      if (id) {
        void untracked(() => this.loadEmailData(id));
      }
    });

    effect(() => {
      const name = this.folder();
      if (name) untracked(() => this.openLinkedFolder(name));
    });

    // Switching campaign while the inbox is open: the stores outlive the page and hold the
    // previous campaign's mail, so clear it and reload. The first run is the page opening, which
    // the folder list already handles.
    let seenCampaign: string | null | undefined = undefined;
    effect(() => {
      const campaignId = this.campaignContext.activeCampaignId();
      if (seenCampaign !== undefined && campaignId !== seenCampaign) {
        untracked(() => {
          this.closeCompose();
          this.selection.clear();
          this.store.enterInbox().catch((e: unknown) => console.error('Failed to reload the inbox', e));
        });
      }
      seenCampaign = campaignId;
    });
  }

  /** Router query-param input (`?email=<id>`); name matches the binding, no alias. */
  readonly email = input<string | undefined>(undefined);

  /** Router query-param input (`?folder=unassigned`), for links to one folder. */
  readonly folder = input<string | undefined>(undefined);

  /** Route-level leave check (unsavedChangesGuard): the same as when another email is opened. */
  public canDeactivate(): Promise<boolean> {
    return this.leaveCompose();
  }

  private async loadEmailData(emailId: string): Promise<void> {
    try {
      // 1. Fetch the email header/details from backend to know its folder_id
      const res = await this.emailSvc.getEmailHeader(emailId);
      if (!this.isLinkCurrent(emailId)) return;
      if (res && res.email) {
        const folderId = res.email.folder_id;

        // 2. Ensure folders list is loaded
        let folders = this.store.allFolders();
        if (!folders || folders.length === 0) {
          folders = await this.store.loadAllFoldersWithCounts();
          if (!this.isLinkCurrent(emailId)) return;
        }

        // 3. Find the folder
        const folder = folders.find((f) => String(f.id) === String(folderId));
        if (folder) {
          const emailObj: EmailType = {
            id: String(res.email.id),
            campaign_id: res.email.campaign_id,
            folder_id: String(res.email.folder_id),
            updated_at: new Date(res.email.updated_at),
            date_sent: res.email.date_sent ? new Date(res.email.date_sent) : undefined,
            is_favourite: !!res.email.is_favourite,
            attachment_count: res.attachments?.length ?? 0,
            status: res.email.status || 'open',
            from_email: res.email.from_email ?? undefined,
            to_email: res.email.to_email ?? undefined,
            subject: res.email.subject ?? undefined,
            preview: res.email.preview ?? undefined,
            preview_text: res.email.preview_text ?? undefined,
            assigned_to: res.email.assigned_to ?? undefined,
            has_attachment: (res.attachments?.length ?? 0) > 0,
            is_read: 'is_read' in res.email && !!res.email.is_read,
            ...answerFieldsOf(res.email),
          };

          // Add to store's normalized map so it is available immediately
          this.stateStore.replaceEmail(emailObj.id, emailObj);

          // Select the folder and email
          this.store.selectFolder(folder);
          this.store.selectEmail(emailObj, { chosen: true });
          this.mobileView.set('detail');
        }
      }
    } catch (err) {
      console.error('Failed to pre-select email from notification link', err);
    }
    this.clearEmailLink(emailId);
  }

  /** Opens the folder a link names, then takes it out of the address, so the same link works again. */
  private openLinkedFolder(name: string): void {
    const id = LINK_FOLDERS.get(name);
    const folder = EMAIL_FOLDERS.find((f) => f.id === id);
    if (folder) {
      if (this.store.currentSelectedFolderId() !== folder.id) this.selection.clear();
      this.onFolder(folder);
    }
    this.clearLinkParam('folder');
  }

  /** False once another link was followed, or the inbox was left, while the email was loading. */
  private isLinkCurrent(emailId: string): boolean {
    return !this.destroyRef.destroyed && this.email() === emailId;
  }

  /**
   * Takes `?email=` out of the address once the link has been handled. The router ignores a link to
   * the address it is already at, so a second notification for the same email would do nothing. The
   * history entry is replaced: Back still goes to the page before the link.
   */
  private clearEmailLink(emailId: string): void {
    // A page change already under way would be cancelled by this one.
    if (!this.isLinkCurrent(emailId) || this.router.currentNavigation()) return;
    this.clearLinkParam('email');
  }

  private clearLinkParam(name: 'email' | 'folder'): void {
    this.router
      .navigate([], { queryParams: { [name]: null }, queryParamsHandling: 'merge', replaceUrl: true })
      .catch((e: unknown) => console.error('Failed to clear the inbox link', e));
  }

  public readonly emails = this.store.emailsInSelectedFolder;

  public readonly isBodyExpanded = this.store.isBodyExpanded;

  public readonly selectedEmail = this.store.currentSelectedEmail;

  public readonly selectedFolderId = this.store.currentSelectedFolderId;

  public closeCompose() {
    this.isComposing.set(false);
    this.draftIdToLoad.set(null);
    this.composePrefill.set(null);
  }

  public newEmail(): Promise<void> {
    return this.openCompose();
  }

  public async onEmail(email: EmailType | null): Promise<void> {
    const folderId = this.store.currentSelectedFolderId();
    if (!(await this.leaveCompose())) return;

    // Always update the store selection so the list can reflect it
    this.store.selectEmail(email, { chosen: true });
    this.mobileView.set('detail');

    // In the drafts folder, also open the composer for the selected draft
    if (folderId === ALL_FOLDERS.DRAFTS && email) {
      this.draftIdToLoad.set(String(email.id));
      this.startCompose();
    }
  }

  /**
   * Closes the compose window if the user agrees: files attached to it are not kept in a draft,
   * so the composer asks first, and other edits are saved as a draft.
   *
   * @returns false when the window stays open (the user chose to keep editing, or the save failed).
   */
  private async leaveCompose(): Promise<boolean> {
    if (!this.isComposing()) return true;
    const c = this.composer();
    try {
      if (c && !(await c.confirmLeave())) return false;
    } catch (e) {
      console.error('Failed to save draft', e);
      this.alertSvc.showError('We couldn’t save your draft. Copy your message before closing this window.');
      return false;
    }
    this.closeCompose();
    return true;
  }

  /** Deletes a draft chosen from the Drafts list's menu, through the drafts endpoint. */
  public async onDeleteDraft(draft: EmailType): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Delete this draft?',
      message: 'The draft will be permanently removed.',
      variant: 'danger',
      icon: 'trash',
      confirmText: 'Delete draft',
      cancelText: 'Cancel',
      allowBackdropClose: false,
    });
    if (!ok) return;
    const id = String(draft.id);
    try {
      await this.store.deleteDraft(id);
      // The draft may be the one open in the compose window: close it without saving it again.
      if (this.draftIdToLoad() === id) this.closeCompose();
    } catch (e) {
      console.error('Failed to delete draft', e);
    }
  }

  public onFolder(folder: EmailFolderType): void {
    this.store.selectFolder(folder);
    this.mobileView.set('list');
  }

  public async mobileGoBack(): Promise<void> {
    if (!(await this.leaveCompose())) return;
    if (this.mobileView() === 'detail') {
      this.mobileView.set('list');
    } else if (this.mobileView() === 'list') {
      this.mobileView.set('folders');
    }
  }

  public async onForward(email: EmailType): Promise<void> {
    const forwardOf = this.replyLink(email, false)?.emailId;
    const stillWanted = this.beginAnswer(email);
    const original = await this.loadOriginal(email);
    if (!stillWanted()) return;
    await this.openCompose({
      campaignId: original?.campaignId ?? email.campaign_id,
      subject: prefixedSubject('Fwd:', email.subject),
      html: original ? buildForwardBody(original, this.dates) : '',
      forwardOf,
    });
  }

  public async onReply(email: EmailType): Promise<void> {
    const inReplyTo = this.replyLink(email, false);
    const stillWanted = this.beginAnswer(email);
    const original = await this.loadOriginal(email);
    if (!stillWanted()) return;
    const to = original ? replyTargets(original) : email.from_email ? [email.from_email] : [];
    await this.openCompose({
      campaignId: original?.campaignId ?? email.campaign_id,
      to: to.join(', '),
      subject: prefixedSubject('Re:', email.subject),
      html: original ? buildReplyBody(original, this.dates) : '',
      inReplyTo,
    });
  }

  public async onReplyAll(email: EmailType): Promise<void> {
    const inReplyTo = this.replyLink(email, true);
    const stillWanted = this.beginAnswer(email);
    const original = await this.loadOriginal(email);
    if (!original?.recipientsKnown) {
      // Without them this would be a reply to the sender alone that looks like a reply to all.
      if (stillWanted()) {
        this.alertSvc.showError('We couldn’t load the other recipients, so the reply to all was not opened.', {
          label: 'Try again',
          run: () => void this.onReplyAll(email),
        });
      }
      return;
    }
    const campaignId = original.campaignId ?? email.campaign_id;
    const own = await this.ownAddresses(campaignId);
    if (!stillWanted()) return;
    const { to, cc } = replyAllRecipients(original, own);
    await this.openCompose({
      campaignId,
      to: to.join(', '),
      cc: cc.join(', '),
      subject: prefixedSubject('Re:', email.subject),
      html: original.html ? buildReplyBody(original, this.dates) : '',
      inReplyTo,
    });
  }

  /**
   * Call before loading the email to answer. The returned function says whether the compose window
   * may still open: not when the user has selected another email meanwhile, or asked for another
   * reply, forward or new email.
   */
  private beginAnswer(email: EmailType): () => boolean {
    const request = ++this.composeRequests;
    const selectedBefore = this.selectedEmail()?.id;
    return () => {
      const selected = this.selectedEmail()?.id;
      return request === this.composeRequests && (selected === selectedBefore || selected === email.id);
    };
  }

  public async openCompose(prefill?: ComposeInitial | null): Promise<void> {
    this.composeRequests++;
    // Opening another compose replaces the one on screen, so it is left the same way as when
    // another email is clicked.
    if (!(await this.leaveCompose())) return;
    this.isBodyExpanded.set(false); // ensure body overlay is closed
    this.draftIdToLoad.set(null);
    this.composePrefill.set(prefill ?? null);
    this.startCompose();
    this.mobileView.set('detail');
  }

  private startCompose(): void {
    this.composeSession.update((n) => n + 1);
    this.isComposing.set(true);
  }

  /**
   * Which email a reply (or forward) answers, so the send can thread it and mark the original.
   * Nothing in the Drafts folder: the id
   * there names a draft, and drafts are numbered separately from emails.
   */
  private replyLink(email: EmailType, replyAll: boolean): ComposeReplyLink | undefined {
    if (this.store.currentSelectedFolderId() === ALL_FOLDERS.DRAFTS) return undefined;
    return { emailId: String(email.id), replyAll };
  }

  /**
   * The message being answered, with its Reply-To header, recipients and body. Null when it
   * cannot be loaded: a reply to the sender then opens without a quote rather than not at all.
   */
  private async loadOriginal(email: EmailType): Promise<AnsweredMessage | null> {
    try {
      const { body, header } = await this.store.loadEmailWithHeaders(email.id);
      const stored: unknown = header?.email;
      const fields = isRecord(stored) ? stored : {};
      const dateValue = fields['date_sent'] ?? email.date_sent ?? email.updated_at;
      return {
        campaignId: stringOr(fields['campaign_id'], null) ?? undefined,
        fromEmail: stringOr(fields['from_email'], email.from_email ?? null),
        fromName: stringOr(fields['from_name'], email.from_name ?? null),
        replyTo: readHeader(fields['headers_json'], 'reply-to'),
        subject: email.subject ?? null,
        date: dateValue ? new Date(String(dateValue)) : null,
        toList: recipientAddresses(fields['to_list']),
        ccList: recipientAddresses(fields['cc_list']),
        html: body ?? '',
        recipientsKnown: isRecord(stored),
      };
    } catch (e) {
      console.warn('Could not load the original message to quote it', e);
      return null;
    }
  }

  /** The signed-in user's address and the campaign's connected mailboxes: a reply to all leaves them out. */
  private async ownAddresses(campaignId: string | undefined): Promise<string[]> {
    const own: string[] = [];
    try {
      const user = await this.authService.getCurrentUser();
      if (user?.email) own.push(user.email);
    } catch {
      // Without the user's address the reply simply keeps it; the user can remove it.
    }
    try {
      own.push(...(await this.emailSvc.getConnectedMailboxAddresses(campaignId)));
    } catch {
      // Same: a mailbox address that cannot be read stays in the list.
    }
    return own;
  }

  public toggleExpanded(): void {
    this.store.toggleBodyExpanded();
  }

  protected handleDocumentKeydown(ev: KeyboardEvent): void {
    // Existing behaviour: Escape collapses an expanded body first.
    if (ev.key === 'Escape' && !ev.repeat && this.isBodyExpanded()) {
      this.store.toggleBodyExpanded();
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }

    // Stay out of the way while composing, typing into a field, or when a
    // command/ctrl/alt modifier is held (Cmd+K search, the global `g` chord…).
    if (this.isComposing() || this.isTypingTarget(ev.target) || ev.metaKey || ev.ctrlKey || ev.altKey) {
      return;
    }

    // An open dialog owns the keyboard, and Enter on a focused button or link presses it.
    if (ev.defaultPrevented || document.querySelector('dialog[open]')) return;
    if (ev.key === 'Enter' && isPressable(ev.target)) return;

    // Replying, closing, starring and deleting are not for a Viewer: the server refuses them.
    if (!this.canWrite() && WRITE_KEYS.has(ev.key)) return;

    // Shortcuts that work without a selection.
    switch (ev.key) {
      case 'c':
        ev.preventDefault();
        void this.openCompose();
        return;
      case 'j':
        ev.preventDefault();
        this.selectRelative(1);
        return;
      case 'k':
        ev.preventDefault();
        this.selectRelative(-1);
        return;
    }

    // With emails ticked, the bar above the list says what is acted on, and the keys follow it.
    if (this.selection.count() > 0 && this.handleSelectionKey(ev)) return;

    // Everything below acts on the currently selected email.
    const email = this.selectedEmail();
    if (!email) return;

    switch (ev.key) {
      case 'r':
        ev.preventDefault();
        void this.onReply(email);
        return;
      case 'a':
        ev.preventDefault();
        void this.onReplyAll(email);
        return;
      case 'f':
        ev.preventDefault();
        void this.onForward(email);
        return;
      case 'e':
        ev.preventDefault();
        void this.store.updateEmailStatus(email.id, 'closed');
        return;
      case 'x':
        ev.preventDefault();
        this.selection.toggle(email.id);
        return;
      case 's':
        ev.preventDefault();
        void this.store.toggleEmailFavoriteStatus(email.id, !email.is_favourite);
        return;
      case 'I': // Shift+I — mark as read
        ev.preventDefault();
        void this.store.toggleEmailReadStatus(email.id, true);
        return;
      case 'U': // Shift+U — mark as unread
        ev.preventDefault();
        void this.store.toggleEmailReadStatus(email.id, false);
        return;
      case '#':
        ev.preventDefault();
        // Asks first when the email is in Trash (delete forever). The store shows any failure.
        this.store.deleteEmail(email.id).catch(() => undefined);
        return;
      case 'Enter':
      case 'o':
        ev.preventDefault();
        this.toggleExpanded();
        return;
      case 'u':
        ev.preventDefault();
        this.store.selectEmail(null);
        this.mobileView.set('list');
        return;
    }
  }

  /** The keys that act on every ticked email. Returns false for any other key. */
  private handleSelectionKey(ev: KeyboardEvent): boolean {
    switch (ev.key) {
      case 'e':
        ev.preventDefault();
        // Asks nothing and can be undone. In Trash there is nothing to mark as done.
        if (this.store.currentSelectedFolderId() !== ALL_FOLDERS.TRASH) void this.selection.setStatus('closed');
        return true;
      case '#':
        ev.preventDefault();
        void this.selection.delete();
        return true;
      default:
        return false;
    }
  }

  /** Move the selection to the next (`delta > 0`) or previous email in the folder. */
  private selectRelative(delta: number): void {
    const list = this.emails();
    if (!list.length) return;
    const current = this.selectedEmail();
    const currentIdx = current ? list.findIndex((e) => String(e.id) === String(current.id)) : -1;
    const nextIdx = currentIdx === -1 ? (delta > 0 ? 0 : list.length - 1) : currentIdx + delta;
    const next = list[nextIdx];
    if (!next) return;
    void this.onEmail(next);
  }

  /** True when the event originates from a field the user is typing into. */
  private isTypingTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    const tag = target.tagName;
    // A ticked checkbox keeps the focus; the keys go on working after it.
    if (target instanceof HTMLInputElement && target.type === 'checkbox') return false;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (target.isContentEditable) return true;
    return target.getAttribute('role') === 'textbox';
  }
}

/** The email being answered, with the campaign whose mailbox holds it: the answer leaves through that mailbox. */
type AnsweredMessage = OriginalMessage & {
  campaignId?: string;
  /** False when the server answered without the record that holds the To and Cc addresses. */
  recipientsKnown: boolean;
};

/** True when Enter on this element already does something. */
function isPressable(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('a, button, summary, [role="button"], [role="menuitem"]') !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function stringOr(value: unknown, fallback: string | null): string | null {
  return typeof value === 'string' && value ? value : fallback;
}

/** The addresses of a stored recipient list (`[{ email, name }]` or plain strings). */
function recipientAddresses(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list
    .map((r: unknown) => (typeof r === 'string' ? r : isRecord(r) && typeof r['email'] === 'string' ? r['email'] : ''))
    .filter(Boolean);
}
