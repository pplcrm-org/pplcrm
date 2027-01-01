import { Component, effect, inject, output, signal, computed, viewChild, ElementRef } from '@angular/core';
import { Icon } from '@uxcommon/components/icons/icon';
import { TimeAgoPipe } from '@uxcommon/pipes/timeago.pipe';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { getUserErrorMessage } from '../../../../services/api/user-message';
import { EmailPrinter } from '../../services/email-printer';
import { EmailSelectionStore } from '../../services/store/email-selection.store';
import { EmailsStore } from '../../services/store/emailstore';
import { AuthService } from '../../../../auth/auth-service';
import { type AnswerMarker, answerMarkers } from '../../services/answer-marker';
import type { EmailSortOrder } from '../../services/store/email-folders.store';
import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import type { EmailFolderType, EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { PcIconNameType } from '@icons/icons.index';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';
import { CAN_WRITE, CanWriteDirective } from '@uxcommon/write-access';
import type { IAuthUser } from '@common';

import { UserService } from '../../../../services/user.service';
import { EmailSelectionBar } from './email-selection-bar';
import { EmailSearchBox } from './email-search-box';
import { emptyFolderOf } from './empty-folder';
import { DateFormatService } from '../../../../shared/services/date-format.service';

type RowStatusTone = 'info' | 'neutral' | 'primary' | 'warning';

/** Folders whose name already says who owns every row, so a per-row owner chip repeats it. */
const OWNER_IMPLIED_FOLDERS: readonly string[] = [ALL_FOLDERS.ASSIGNED_TO_ME, ALL_FOLDERS.UNASSIGNED];

/** Folders of mail the workspace wrote, where the search also finds the person it was sent to. */
const OUTGOING_FOLDERS: readonly string[] = [ALL_FOLDERS.DRAFTS, ALL_FOLDERS.OUTBOX, ALL_FOLDERS.SENT];

interface ContextMenuItem {
  label: string;
  icon: PcIconNameType;
  action: () => void;
  iconClass?: string; // The '?' makes it optional
  extraClass?: string; // The '?' makes it optional
}

interface ContextMenuSection {
  show: boolean;
  items: ContextMenuItem[];
}

/**
 * The email that takes the place of a removed one: the nearest one after it that is still listed, or
 * the nearest one before it when it was the last. Found by id, because new mail may have moved the rows.
 */
function neighbourOf(
  removedId: string,
  listedIds: readonly string[],
  emails: readonly EmailType[],
): EmailType | undefined {
  const position = listedIds.indexOf(removedId);
  if (position < 0) return undefined;
  const byId = new Map(emails.map((email) => [email.id, email]));
  const candidates = [...listedIds.slice(position + 1), ...listedIds.slice(0, position).reverse()];
  const nextId = candidates.find((id) => byId.has(id));
  return nextId === undefined ? undefined : byId.get(nextId);
}

@Component({
  selector: 'pc-email-list',
  imports: [CanWriteDirective, EmailSearchBox, EmailSelectionBar, EmptyState, Icon, Menu, MenuTrigger, TimeAgoPipe],
  templateUrl: 'email-list.html',
  host: {
    '(document:click)': 'closeContextMenu()',
    '(document:keydown.escape)': 'closeContextMenu()',
  },
})
export class EmailList {
  private readonly dates = inject(DateFormatService);
  /** For `timeAgo`, which writes a date once a week has passed. */
  protected readonly writeDate = (date: Date): string => this.dates.format(date, 'compact');
  private readonly store = inject(EmailsStore);
  private readonly alertSvc = inject(AlertService);
  private readonly printer = inject(EmailPrinter);
  private readonly auth = inject(AuthService);
  private readonly canWrite = inject(CAN_WRITE);
  private readonly userService = inject(UserService);

  protected readonly selection = inject(EmailSelectionStore);
  protected readonly users = signal<IAuthUser[]>([]);

  /**
   * Short assignee label per user id: first name, plus last initial when two users share a first name.
   * Full name goes in the chip's tooltip.
   */
  private readonly assigneeNames = computed(() => {
    const users = this.users();
    const firstNameCounts = new Map<string, number>();
    for (const u of users) {
      const key = u.first_name.trim().toLowerCase();
      firstNameCounts.set(key, (firstNameCounts.get(key) ?? 0) + 1);
    }
    const names = new Map<string, { short: string; full: string }>();
    for (const u of users) {
      const first = u.first_name.trim();
      const last = (u.last_name ?? '').trim();
      const full = [first, last].filter(Boolean).join(' ') || u.email;
      const shared = (firstNameCounts.get(first.toLowerCase()) ?? 0) > 1;
      const short = !first ? full : shared && last ? `${first} ${last.charAt(0)}.` : first;
      names.set(String(u.id), { short, full });
    }
    return names;
  });

  public readonly scrollContainer = viewChild<ElementRef<HTMLUListElement>>('scrollContainer');

  public readonly emailSelected = output<EmailType>();

  public readonly reply = output<EmailType>();
  public readonly replyAll = output<EmailType>();
  public readonly forward = output<EmailType>();
  /** A row of the Drafts folder to delete. Its id is a DRAFT id, so it must never reach an email endpoint. */
  public readonly deleteDraft = output<EmailType>();

  /** From an empty folder: another folder to open, or a new email to write. */
  public readonly folderWanted = output<EmailFolderType>();
  public readonly newEmail = output<void>();

  public readonly showContextMenu = signal<boolean>(false);
  public readonly contextMenuPosition = signal<{ x: number; y: number }>({ x: 0, y: 0 });
  public readonly contextMenuEmail = signal<EmailType | null>(null);

  public readonly emails = this.store.emailsInSelectedFolder;

  public readonly currentFolderId = computed(() => this.store.currentSelectedFolderId());
  private readonly currentFolder = computed(() => this.folderById(this.currentFolderId()));
  /** The folder list can be collapsed to icons, so the open folder is named here as well. */
  protected readonly folderName = computed(() => this.currentFolder()?.name ?? 'Messages');
  protected readonly folderIcon = computed(() => (this.currentFolder()?.icon ?? 'inbox') as PcIconNameType);

  protected readonly emptyFolder = computed(() => emptyFolderOf(this.currentFolderId()));
  protected readonly emptyFolderLink = computed(() => {
    const { action } = this.emptyFolder();
    return action.kind === 'folder' ? action.label : '';
  });
  protected readonly isSyncing = this.store.isSyncing;

  protected readonly isLoadingMore = this.store.isLoadingMore;
  /** Emails are on their way, or no folder is open yet because the folders are still being read. */
  protected readonly isFetching = computed(() => this.store.emailsFetching() || !this.currentFolderId());
  protected readonly ALL_FOLDERS = ALL_FOLDERS;

  /** Placeholder rows for the fetching skeleton (mirrors pc-table's default of 5). */
  protected readonly skeletonRows = Array.from({ length: 5 }, (_, i) => i);

  /** The one button of an empty folder; see {@link emptyFolderOf}. */
  protected runEmptyAction(): void {
    const { action } = this.emptyFolder();
    switch (action.kind) {
      case 'sync':
        void this.store.syncEmails();
        return;
      case 'new':
        this.newEmail.emit();
        return;
      case 'folder': {
        const folder = this.folderById(action.folderId);
        if (folder) this.folderWanted.emit(folder);
        return;
      }
      default: {
        const _exhaustive: never = action;
        return _exhaustive;
      }
    }
  }

  private folderById(id: string | null): EmailFolderType | undefined {
    return this.store.allFolders().find((folder) => String(folder.id) === String(id));
  }

  protected onScroll(event: Event): void {
    this.closeContextMenu();
    const el = event.target as HTMLElement;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 100) {
      void this.store.loadNextPage();
    }
  }

  /** The server sorts the folder, so every page that loads follows the chosen order. */
  public readonly sortOrder = this.store.sortOrder;

  public readonly sortedEmails = this.emails;

  /** The server searches the whole open folder, not only the emails that are loaded. */
  protected readonly searchText = this.store.searchText;
  protected readonly searchLabel = computed(() =>
    OUTGOING_FOLDERS.includes(String(this.currentFolderId()))
      ? 'Search recipient or subject'
      : 'Search sender or subject',
  );
  protected readonly noMatchTitle = computed(() => `No emails in ${this.folderName()} match “${this.searchText()}”`);

  protected search(text: string): void {
    void this.store.setSearch(text);
  }

  protected setSortOrder(order: EmailSortOrder): void {
    void this.store.setSortOrder(order);
  }

  constructor() {
    // Names only label the assignee chip; if this fails the chip falls back to "Assigned".
    this.userService.getUsers().then(
      (users) => this.users.set(users),
      () => undefined,
    );
    let lastFolderId: string | null = null;
    let lastSearch = '';
    // The selected email, once it has appeared in the list. An email opened from a link is selected
    // before its folder has loaded, and may be older than the first page; neither means "removed".
    let listedSelection: string | null = null;
    /** The emails that were listed together with it, in order. */
    let listedIds: readonly string[] = [];

    // Auto-select the first email when the folder changes, and the next one when the current selection
    // is removed, so a folder can be worked through from top to bottom. An email that a refresh dropped from the list while the user was reading it stays open: another
    // email in its place would also empty the comment being typed.
    effect(() => {
      const folderId = this.store.currentSelectedFolderId();
      const emails = this.sortedEmails();
      const selectedId = this.store.currentSelectedEmailId();

      const folderChanged = folderId !== lastFolderId;
      lastFolderId = folderId;

      const search = this.searchText();
      const searchChanged = search !== lastSearch;
      lastSearch = search;

      const container = this.scrollContainer();
      if ((folderChanged || searchChanged) && container) {
        container.nativeElement.scrollTop = 0;
      }

      // If the list is empty, clear any existing selection and bail out.
      if (emails.length === 0) {
        if (selectedId && selectedId === listedSelection && !this.store.staysOpenUnlisted(selectedId)) {
          // The selected email was removed; clear selection so parent can react.
          this.store.selectEmail(null);
        }
        return;
      }

      if (folderId) {
        // Auto-select an email only if:
        // 1. The folder has changed and no email was chosen in it, OR
        // 2. The previously selected email is no longer in the list and is done with (e.g., deleted or closed).
        const currentSelectionStillExists = selectedId ? emails.some((e) => e.id === selectedId) : false;

        if (currentSelectionStillExists) {
          listedSelection = selectedId;
          listedIds = emails.map((e) => e.id);
        } else if (
          selectedId ? selectedId === listedSelection && !this.store.staysOpenUnlisted(selectedId) : folderChanged
        ) {
          // Update the store directly — do NOT emit through emailSelected output, which would
          // trigger the parent's onEmail() and reset mobileView to 'detail' on every init.
          const next = selectedId && !folderChanged ? neighbourOf(selectedId, listedIds, emails) : undefined;
          this.store.selectEmail(next ?? emails[0]!);
        }
      }
    });
  }

  /** The row's replied / forwarded marker (a reply wins over a forward); null when it has none. */
  protected answerMarker(email: EmailType): AnswerMarker | null {
    return answerMarkers(email, this.auth.getUser()?.id, this.dates)[0] ?? null;
  }

  public isSelected(id: string): boolean {
    return this.store.currentSelectedEmailId() === id;
  }

  /**
   * Triage status chip per row (§5): one pill shape, semantic tint. An assigned row names its
   * assignee ("You" for the signed-in user). Hidden in Mine and Unassigned, where the folder
   * already says who owns every row.
   */
  protected rowStatus(email: EmailType): { label: string; tone: RowStatusTone; title?: string } | null {
    if (this.isFolderTrash()) return { label: 'In trash', tone: 'neutral' };
    if (OWNER_IMPLIED_FOLDERS.includes(String(this.currentFolderId()))) return null;
    if ((email.status || 'open') === 'closed') return { label: 'Closed', tone: 'neutral' };
    if (!email.assigned_to) return { label: 'Unassigned', tone: 'warning' };

    const assigneeId = String(email.assigned_to);
    if (assigneeId === String(this.auth.getUser()?.id ?? '')) {
      return { label: 'You', tone: 'primary', title: 'Assigned to you' };
    }
    const name = this.assigneeNames().get(assigneeId);
    // Names not loaded yet, or the assignee's account is gone: say it is assigned without naming anyone.
    if (!name) return { label: 'Assigned', tone: 'info' };
    return { label: name.short, tone: 'info', title: `Assigned to ${name.full}` };
  }

  public selectEmail(email: EmailType): void {
    this.emailSelected.emit(email);
  }

  public onContextMenu(event: MouseEvent, email: EmailType): void {
    event.preventDefault();
    this.selectEmail(email);
    this.contextMenuEmail.set(email);

    // Dynamic viewport boundary collision checking
    const menuWidth = 192; // equivalent to w-48
    const menuHeight = 280; // approximate maximum height

    let x = event.clientX;
    let y = event.clientY;

    if (x + menuWidth > window.innerWidth) {
      x = window.innerWidth - menuWidth - 8;
    }
    if (y + menuHeight > window.innerHeight) {
      y = window.innerHeight - menuHeight - 8;
    }

    this.contextMenuPosition.set({ x, y });
    this.showContextMenu.set(this.menuSections.length > 0);
  }

  get menuSections(): ContextMenuSection[] {
    const email = this.contextMenuEmail();
    if (!email) return [];

    // A Drafts row is a draft, not an email: its id numbers a different table, so every email
    // action (read, star, done, delete, print) would act on an unrelated email with the same id.
    if (this.currentFolderId() === ALL_FOLDERS.DRAFTS) {
      if (!this.canWrite()) return [];
      return [
        {
          show: true,
          items: [
            { label: 'Edit draft', icon: 'pencil-square', action: () => this.handleEditDraft() },
            {
              label: 'Delete draft',
              icon: 'trash',
              iconClass: 'text-error',
              action: () => this.handleDeleteDraft(),
            },
          ],
        },
      ];
    }

    return [
      // Section 1: Actions
      {
        show: this.canWrite(),
        items: [
          { label: 'Reply', icon: 'reply', action: () => this.handleReply() },
          { label: 'Reply all', icon: 'reply-all', action: () => this.handleReplyAll() },
          { label: 'Forward', icon: 'forward', action: () => this.handleForward() },
        ] as ContextMenuItem[],
      },
      // Section 2: Spam & Read
      {
        show: true,
        items: [
          ...(this.canWrite() && !this.isFolderTrash()
            ? [
                {
                  label: this.isFolderSpam() ? 'Not spam' : 'Mark as spam',
                  icon: (this.isFolderSpam() ? 'inbox' : 'exclamation-triangle') as PcIconNameType,
                  action: () => (this.isFolderSpam() ? this.moveToInbox() : this.markAsSpam()),
                },
              ]
            : []),
          {
            label: `Mark as ${email.is_read ? 'unread' : 'read'}`,
            icon: 'envelope',
            action: () => void this.toggleReadStatus(),
          },
        ] as ContextMenuItem[],
      },
      // Section 3: Status & Delete
      {
        show: this.canWrite(),
        items: [
          {
            label: email.is_favourite ? 'Unstar' : 'Star',
            icon: (email.is_favourite ? 'star-filled' : 'star') as PcIconNameType,
            iconClass: email.is_favourite ? 'text-warning' : 'text-base-content/60',
            action: () => void this.toggleFavourite(),
          },
          {
            label: email.status === 'closed' ? 'Reopen' : 'Mark as done',
            icon: 'check-circle',
            iconClass: email.status === 'closed' ? 'text-success' : 'text-base-content/60',
            action: () => void this.toggleClosed(),
          },
          ...(this.isFolderTrash()
            ? [
                {
                  label: 'Restore',
                  icon: 'restore-from-trash',
                  action: () => void this.restoreFromTrash(),
                },
              ]
            : []),
          {
            label: this.isFolderTrash() ? 'Delete forever' : 'Delete',
            icon: (this.isFolderTrash() ? 'trash-forever' : 'trash') as PcIconNameType,
            iconClass: 'text-error',
            action: () => void this.deleteEmail(),
          },
        ] as ContextMenuItem[],
      },
      // Section 4: Print
      {
        show: true,
        items: [
          {
            label: 'Print',
            icon: 'print',
            extraClass: '!py-1',
            action: () => void this.printEmail(),
          },
        ] as ContextMenuItem[],
      },
    ].filter((section) => section.show && section.items.length > 0);
  }
  public closeContextMenu(): void {
    this.showContextMenu.set(false);
  }

  private async printEmail(): Promise<void> {
    const email = this.contextMenuEmail();
    this.closeContextMenu();
    if (!email) return;
    try {
      await this.printer.print(email);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'We couldn’t load this email for printing. Try again.'));
    }
  }

  protected handleEditDraft(): void {
    const email = this.contextMenuEmail();
    this.closeContextMenu();
    if (email) this.selectEmail(email);
  }

  protected handleDeleteDraft(): void {
    const email = this.contextMenuEmail();
    this.closeContextMenu();
    if (email) this.deleteDraft.emit(email);
  }

  protected handleReply(): void {
    const email = this.contextMenuEmail();
    this.closeContextMenu();
    if (email) this.reply.emit(email);
  }

  protected handleReplyAll(): void {
    const email = this.contextMenuEmail();
    this.closeContextMenu();
    if (email) this.replyAll.emit(email);
  }

  protected handleForward(): void {
    const email = this.contextMenuEmail();
    this.closeContextMenu();
    if (email) this.forward.emit(email);
  }

  protected isFolderTrash(): boolean {
    return this.currentFolderId() === ALL_FOLDERS.TRASH;
  }

  protected isFolderSpam(): boolean {
    return this.currentFolderId() === ALL_FOLDERS.SPAM;
  }

  protected async toggleReadStatus() {
    const email = this.contextMenuEmail();
    if (!email) return;
    this.closeContextMenu();
    try {
      await this.store.toggleEmailReadStatus(email.id, !email.is_read);
    } catch (_e) {
      this.alertSvc.showError('We couldn’t change whether this email is marked as read. Try again.');
    }
  }

  protected async toggleFavourite() {
    const email = this.contextMenuEmail();
    if (!email) return;
    this.closeContextMenu();
    try {
      await this.store.toggleEmailFavoriteStatus(email.id, !email.is_favourite);
    } catch (_e) {
      this.alertSvc.showError('We couldn’t change the favorite mark. Try again.');
    }
  }

  protected async toggleClosed() {
    const email = this.contextMenuEmail();
    if (!email) return;
    this.closeContextMenu();
    const currentStatus = email.status || 'open';
    const newStatus = currentStatus === 'open' ? 'closed' : 'open';
    try {
      await this.store.updateEmailStatus(email.id, newStatus);
    } catch (_e) {
      this.alertSvc.showError('We couldn’t change the status of this email. Try again.');
    }
  }

  protected async deleteEmail() {
    const email = this.contextMenuEmail();
    if (!email) return;
    this.closeContextMenu();
    try {
      await this.store.deleteEmail(email.id);
    } catch {
      // EmailActionsStore shows the reason for the failure.
    }
  }

  protected restoreFromTrash() {
    const email = this.contextMenuEmail();
    if (!email) return;
    this.closeContextMenu();
    void this.store.restoreFromTrash(email.id);
  }

  protected async moveToInbox() {
    const email = this.contextMenuEmail();
    if (!email) return;
    this.closeContextMenu();
    try {
      await this.store.moveToFolder(email.id, ALL_FOLDERS.INBOX);
      this.alertSvc.showSuccess('Email moved to Inbox');
    } catch (_e) {
      this.alertSvc.showError('We couldn’t move this email to the Inbox. Try again.');
    }
  }

  protected async markAsSpam() {
    const email = this.contextMenuEmail();
    if (!email) return;
    this.closeContextMenu();
    try {
      await this.store.moveToFolder(email.id, ALL_FOLDERS.SPAM);
      this.alertSvc.showSuccess('Email marked as spam');
    } catch (_e) {
      this.alertSvc.showError('We couldn’t mark this email as spam. Try again.');
    }
  }
}
