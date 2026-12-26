import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import type { IAuthUser } from '@common';

import { AuthService } from '../../../../auth/auth-service';
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { UserService } from '../../../../services/user.service';
import { CommentThread, type ThreadComment } from '../../../../shared/components/comment-thread/comment-thread';
import { EmailCommentDraftsStore } from '../../services/store/email-comment-drafts.store';
import { EmailsStore } from '../../services/store/emailstore';
import type { EmailCommentType, EmailType } from '../../../../../../../../libs/common/src/lib/models';

/** The team's comments on an email. The customer never sees them. */
@Component({
  selector: 'pc-email-comments',
  imports: [CommentThread],
  template: `
    <pc-comment-thread
      class="p-3"
      [threadId]="emailId() ?? null"
      [comments]="comments()"
      [users]="users()"
      [busy]="saving()"
      [deletable]="true"
      [draft]="newComment()"
      (draftChange)="setText($event)"
      (send)="addComment()"
      (removed)="confirmDelete($event)"
    />
  `,
})
export class EmailComments {
  private readonly auth = inject(AuthService);
  private readonly userService = inject(UserService);
  private readonly store = inject(EmailsStore);
  private readonly drafts = inject(EmailCommentDraftsStore);

  private dialogs = inject(ConfirmDialogService);

  protected readonly deleting = signal<Set<string>>(new Set());

  protected readonly saving = signal(false);

  protected readonly comments = computed<ThreadComment[]>(() => {
    const em = this.email();
    if (!em) return [];
    const header = this.store.getEmailHeaderById(em.id)();
    const rows = (header as unknown as { comments?: Partial<EmailCommentType>[] })?.comments ?? [];
    return rows.map((row) => ({
      id: String(row.id ?? ''),
      authorId: row.author_id == null ? null : String(row.author_id),
      text: row.comment ?? '',
      createdAt: row.created_at ?? null,
    }));
  });

  public readonly users = signal<IAuthUser[]>([]);

  public email = input<EmailType | null>(null);
  protected readonly emailId = computed(() => this.email()?.id);

  /** The text typed for the open email. It is kept per email until it is posted or cleared. */
  public readonly newComment = computed(() => this.drafts.textFor(this.emailId()));

  constructor() {
    // Load users once
    this.userService
      .getUsers()
      .then((u) => this.users.set(u))
      .catch((e) => console.error('Failed to load users:', e));

    // Ensure header/comments are fetched once. Only fetch when value is truly undefined.
    effect(() => {
      const em = this.email();
      if (!em) return;

      const headerVal = untracked(() => this.store.getEmailHeaderById(em.id)());
      if (typeof headerVal === 'undefined') {
        this.store.loadEmailWithHeaders(em.id).catch((e) => console.error('Failed to load email header/comments:', e));
      }
    });
  }

  private get meId(): string | null {
    return this.auth.getUser()?.id ?? null;
  }

  public async addComment(): Promise<void> {
    const em = this.email();
    const text = this.newComment().trim();
    const author = this.meId;
    // One comment per click: a second click or Cmd+Enter while the first is saving would add it twice.
    if (!em?.id || !text || !author || this.saving()) return;

    this.saving.set(true);
    // Emptied now and not after the save, so that text typed meanwhile is the next comment.
    this.clearComposer();
    try {
      await this.store.addComment(em.id, author, text);
    } catch (e) {
      console.error('Could not add comment:', e);
      // Back to the email it was typed on, which need not be the open one any more.
      const typed = this.drafts.textFor(em.id);
      this.drafts.set(em.id, typed.trim() ? `${text}\n${typed}` : text);
    } finally {
      this.saving.set(false);
    }
  }

  protected clearComposer(): void {
    this.setText('');
  }

  protected setText(text: string): void {
    const id = this.emailId();
    if (id) this.drafts.set(id, text);
  }

  protected async confirmDelete(comment: ThreadComment): Promise<void> {
    const ok = await this.dialogs.confirm({
      title: 'Delete comment?',
      message: 'The comment will be deleted permanently. You cannot undo this.',
      variant: 'danger',
      icon: 'trash',
      confirmText: 'Delete',
      cancelText: 'Cancel',
      allowBackdropClose: false,
    });

    if (ok) {
      await this.deleteComment(comment);
    }
  }

  public isDeleting(id: string | number | undefined): boolean {
    return this.deleting().has(String(id));
  }

  protected async deleteComment(comment: ThreadComment): Promise<void> {
    const em = this.email();
    const cid = comment.id;
    if (!em?.id || !cid) return;

    // de-dupe
    if (this.isDeleting(cid)) return;

    this.deleting.update((s) => new Set(s).add(cid));
    try {
      await this.store.deleteComment(em.id, cid);
    } catch (e) {
      console.error('Failed to delete comment:', e);
    } finally {
      this.deleting.update((s) => {
        const n = new Set(s);
        n.delete(cid);
        return n;
      });
    }
  }
}
