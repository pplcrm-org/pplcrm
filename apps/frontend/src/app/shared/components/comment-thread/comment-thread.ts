import { Component, ElementRef, computed, effect, inject, input, model, output, viewChild } from '@angular/core';
import type { IAuthUser } from '@common';
import { Icon } from '@icons/icon';
import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { MentionController, userDisplay } from '@uxcommon/mentions/mention-controller';
import { MentionifyPipe } from '@uxcommon/pipes/mention.pipe';
import { SanitizeHtmlPipe } from '@uxcommon/pipes/sanitize-html.pipe';
import { TimeAgoPipe } from '@uxcommon/pipes/timeago.pipe';
import { CanWriteDirective } from '@uxcommon/write-access';

import { AuthService } from '../../../auth/auth-service';
import { UserService } from '../../../services/user.service';
import { PcDateTimePipe } from '../../pipes/pc-date-time.pipe';
import { MOD_KEY_WORD } from '../../platform-keys';
import { DateFormatService } from '../../services/date-format.service';

export interface ThreadComment {
  id: string;
  authorId: string | null;
  text: string;
  createdAt: Date | string | null;
}

/**
 * The comments of the team on a task or an email, with the box to write one. The page loads, adds and
 * deletes them, and keeps the text that is being written (`[(draft)]`).
 */
@Component({
  selector: 'pc-comment-thread',
  imports: [
    CanWriteDirective,
    Icon,
    MentionifyPipe,
    PcDateTimePipe,
    SanitizeHtmlPipe,
    TimeAgoPipe,
    UserAvatarComponent,
  ],
  host: { class: 'flex flex-col gap-4' },
  template: `
    @if (comments().length) {
      <ul class="flex flex-col gap-3">
        @for (comment of comments(); track comment.id) {
          @let mine = isMine(comment);
          <li class="chat" [class.chat-end]="mine" [class.chat-start]="!mine">
            <div class="chat-image">
              <pc-user-avatar [name]="nameOf(comment)" [avatarUrl]="pictureOf(comment)" [size]="8" />
            </div>
            <div class="chat-header mb-1 flex items-center gap-1.5 px-1 text-xs">
              <span class="font-semibold">{{ nameOf(comment) }}</span>
              @if (comment.createdAt; as moment) {
                <span class="text-muted" [attr.title]="moment | pcDateTime: 'compact'">
                  {{ moment | timeAgo: { thresholdDays: 7, style: 'long', formatDate: writeDate } }}
                </span>
              }
              @if (mine && deletable()) {
                <button
                  *pcCanWrite
                  type="button"
                  class="btn btn-ghost btn-xs btn-circle"
                  title="Delete comment"
                  (click)="removed.emit(comment)"
                >
                  <pc-icon name="trash" [size]="3"></pc-icon>
                </button>
              }
            </div>
            <div
              class="chat-bubble text-xs"
              [class.chat-bubble-primary]="mine"
              [innerHTML]="comment.text | mentionify: users() | sanitizeHtml"
            ></div>
          </li>
        }
      </ul>
    } @else if (loaded()) {
      <p class="text-xs text-base-content/70">
        No comments yet.
        <span *pcCanWrite>Write the first one below.</span>
      </p>
    }

    <div *pcCanWrite>
      <div class="relative">
        <textarea
          #composer
          aria-label="Write a comment"
          placeholder="Write a comment. Type @ to mention a colleague."
          class="textarea min-h-20 w-full text-xs"
          [value]="draft()"
          (input)="onInput()"
          (keydown)="onKeydown($event)"
          (click)="followCaret()"
        ></textarea>

        @if (mentions.open() && mentions.candidates().length) {
          <div class="pc-overlay absolute inset-x-0 top-full z-20 mt-1 max-h-48 overflow-auto rounded-lg py-1">
            @for (user of mentions.candidates(); track user.id; let i = $index) {
              <button
                type="button"
                tabindex="-1"
                class="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-base-200"
                [class.bg-base-200]="i === mentions.index()"
                (mousedown)="mention(user, $event)"
              >
                <pc-user-avatar [name]="userDisplay(user)" [size]="6" />
                <span class="min-w-0">
                  <span class="block truncate text-xs font-semibold">{{ userDisplay(user) }}</span>
                  <span class="block truncate text-2xs text-muted">{{ user.email }}</span>
                </span>
              </button>
            }
          </div>
        }
      </div>

      <div class="mt-2 flex items-center justify-end gap-2">
        <span class="mr-auto text-xs text-muted max-sm:hidden">{{ sendKeys }} to send</span>
        <button type="button" class="btn btn-outline btn-accent btn-sm" [disabled]="!draft()" (click)="clear()">
          Clear
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          [disabled]="busy() || !draft().trim()"
          (click)="send.emit()"
        >
          Add comment
        </button>
      </div>
    </div>
  `,
})
export class CommentThread {
  private readonly auth = inject(AuthService);
  private readonly dates = inject(DateFormatService);
  private readonly userService = inject(UserService);

  /** What the comments belong to. A name being picked for a mention is dropped when it changes. */
  public readonly threadId = input.required<string | null>();
  public readonly comments = input.required<readonly ThreadComment[]>();
  public readonly users = input.required<IAuthUser[]>();
  /** The comments were read, so an empty list means that there are none. */
  public readonly loaded = input<boolean>(true);
  /** A comment is being added. */
  public readonly busy = input<boolean>(false);
  /** Offers to delete the user's own comments. */
  public readonly deletable = input<boolean>(false);
  /** The text being written. */
  public readonly draft = model<string>('');

  public readonly send = output<void>();
  public readonly removed = output<ThreadComment>();

  private readonly composer = viewChild<ElementRef<HTMLTextAreaElement>>('composer');
  protected readonly mentions = new MentionController(() => this.users());
  protected readonly userDisplay = userDisplay;
  protected readonly sendKeys = `${MOD_KEY_WORD}+Enter`;
  /** For `timeAgo`, which writes a date once a week has passed. */
  protected readonly writeDate = (date: Date): string => this.dates.format(date, 'compact');

  private readonly usersById = computed(() => new Map(this.users().map((user) => [String(user.id), user])));

  constructor() {
    effect(() => {
      this.threadId();
      this.mentions.updateFromInput('', 0);
    });
  }

  protected isMine({ authorId }: ThreadComment): boolean {
    const me = this.auth.getUser()?.id;
    return me != null && String(me) === authorId;
  }

  protected nameOf({ authorId }: ThreadComment): string {
    const user = this.usersById().get(authorId ?? '');
    return user ? `${user.first_name} ${user.last_name ?? ''}`.trim() : 'Former user';
  }

  protected pictureOf({ authorId }: ThreadComment): string | null {
    const user = this.usersById().get(authorId ?? '');
    return user ? this.userService.resolveAvatarUrl(user.avatar_url) : null;
  }

  protected clear(): void {
    this.draft.set('');
    this.mentions.updateFromInput('', 0);
  }

  protected onInput(): void {
    this.draft.set(this.composer()?.nativeElement.value ?? '');
    this.followCaret();
  }

  protected followCaret(): void {
    this.mentions.updateFromInput(this.draft(), this.composer()?.nativeElement.selectionStart ?? this.draft().length);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      if (!this.busy() && this.draft().trim()) this.send.emit();
      return;
    }
    this.mentions.handleKeydown(event, (user) => this.mention(user));
  }

  protected mention(user: IAuthUser, event?: Event): void {
    event?.preventDefault();
    const { text, caret } = this.mentions.select(user, this.draft());
    this.draft.set(text);
    const box = this.composer()?.nativeElement;
    // Once the new text is in the box.
    setTimeout(() => {
      box?.focus();
      box?.setSelectionRange(caret, caret);
    });
  }
}
