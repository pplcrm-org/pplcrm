import { Component, computed, effect, ElementRef, inject, input, signal, untracked, viewChild } from '@angular/core';
import { DomSanitizer, type SafeHtml } from '@angular/platform-browser';
import { allowsAttachmentDownload, allowsInlineImages } from '@common';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { AttachmentIconComponent } from '@uxcommon/components/icons/attachment-icon';
import { Icon } from '@uxcommon/components/icons/icon';
import { Notice } from '@uxcommon/components/notice/notice';
import { FileSizePipe } from '@uxcommon/pipes/filesize.pipe';

import type { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { environment } from '../../../../../environments/environment';
import { EmailImagesStore } from '../../services/store/email-images.store';
import { EmailsStore } from '../../services/store/emailstore';
import { buildEmailFrameDocument } from './email-frame-document';

/** Why the message's remote images are blocked or shown; drives the bar above the message. */
type ImageState = 'blocked' | 'shown-once' | 'always-shown';

const INLINE_REFERENCE = /\/attachments\/cid\/([^"'?]+)|src=["']cid:([^"']+)/gi;

/** A Content-ID as the body spells it: HTML-escaped, and percent-encoded in a signed address. */
function normalizedCid(raw: string): string {
  const cid = raw.replace(/&amp;/g, '&');
  try {
    return decodeURIComponent(cid).toLowerCase();
  } catch {
    return cid.toLowerCase(); // A stored address is not encoded, so it may hold a bare "%".
  }
}

/** The Content-IDs of the attachments that a body shows as images. In spam they are still `cid:`. */
function cidsShownIn(html: string): Set<string> {
  return new Set([...html.matchAll(INLINE_REFERENCE)].map((m) => normalizedCid(m[1] ?? m[2] ?? '')));
}

@Component({
  selector: 'pc-email-body',
  imports: [AttachmentIconComponent, FileSizePipe, Icon, Notice],
  template: `<div
    class="flex h-full flex-col gap-2 overflow-y-auto p-2 scrollbar-thin scrollbar-thumb-base-300 scrollbar-track-base-200 border border-1 border-base-300 rounded-xl"
  >
    @if (isSpam()) {
      <pc-notice tone="warning" class="shrink-0" role="status">
        <span i18n>
          This message is in spam, so its images and attachments stay unopened. If it is genuine, move it out of spam in
          your mailbox. It comes back here with the next sync, with everything available.
        </span>
      </pc-notice>
    }
    @if (imageState(); as state) {
      <div
        #imageBar
        class="flex shrink-0 flex-wrap items-center gap-2 rounded-lg bg-base-200 px-3 py-2 text-xs"
        role="status"
        tabindex="-1"
      >
        @switch (state) {
          @case ('blocked') {
            <span i18n>Remote images are blocked, because loading them can tell the sender you opened this email.</span>
            <button type="button" class="btn btn-xs" (click)="showImages()" i18n>Show images</button>
          }
          @case ('shown-once') {
            <span i18n>Remote images are shown for this email.</span>
          }
          @case ('always-shown') {
            <span class="break-all" i18n>Remote images from {{ sender() }} are always shown to you.</span>
            <button type="button" class="btn btn-xs" [disabled]="saving()" (click)="setAlwaysShow(false)" i18n>
              Stop always showing
            </button>
          }
          @default never;
        }
        @if (state !== 'always-shown' && sender()) {
          <button
            type="button"
            class="btn btn-ghost btn-xs h-auto min-h-6 max-w-full break-all"
            [disabled]="saving()"
            (click)="setAlwaysShow(true)"
            i18n
          >
            Always show from {{ sender() }}
          </button>
        }
      </div>
    }
    <!-- A new frame per document: changing srcdoc on the same frame would add a browser history entry. -->
    @for (html of frameHtml(); track html) {
      <!-- The sandbox must never gain allow-scripts or allow-same-origin: this is mail from anyone. -->
      <iframe
        class="min-h-48 w-full flex-1 shrink-0 rounded-lg border-0 bg-white focus-visible:outline-2 focus-visible:outline-primary scheme-light"
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        tabindex="0"
        title="Email message"
        i18n-title
        [srcdoc]="html"
      ></iframe>
    }
    @if (attachments().length > 0) {
      <div class="flex shrink-0 flex-wrap gap-2">
        @for (att of attachments(); track att.id) {
          @if (isSpam()) {
            <span
              class="badge badge-outline opacity-60 cursor-not-allowed"
              i18n-title
              title="Attachments on spam messages cannot be opened"
            >
              <pc-attachment-icon [filename]="att.filename" [size]="4"></pc-attachment-icon>
              <span>{{ att.filename }} | {{ +att.size_bytes | fileSize }}</span>
            </span>
          } @else {
            <a
              class="badge badge-outline no-underline hover:text-primary group"
              [href]="getAttachmentUrl(att)"
              target="_blank"
              rel="noopener"
              i18n-rel
            >
              <pc-attachment-icon [filename]="att.filename" [size]="4" class="group-hover:hidden"></pc-attachment-icon>
              <pc-icon name="arrow-down-tray" [size]="4" class="hidden group-hover:block"></pc-icon>
              <span>{{ att.filename }} | {{ +att.size_bytes | fileSize }}</span>
            </a>
          }
        }
      </div>
    }
  </div>`,
})
export class EmailBody {
  private readonly alerts = inject(AlertService);
  private readonly emailId = computed(() => {
    const em = this.email();
    return em ? String(em.id) : null;
  });
  private readonly images = inject(EmailImagesStore);
  private readonly sanitizer = inject(DomSanitizer);
  private readonly store = inject(EmailsStore);
  private readonly imageBar = viewChild<ElementRef<HTMLElement>>('imageBar');

  protected readonly attachments = computed(() => {
    const id = this.emailId();
    if (!id) return [];
    const header = this.store.getEmailHeaderById(id)();
    const body = this.store.getEmailBodyById(id)();
    // Emails stored earlier can hold files marked inline that the body does not show, so the mark
    // alone does not hide a file. Until the body has loaded it does, so the list does not flicker.
    const shown = body === undefined ? null : cidsShownIn(body);
    return (header?.attachments || []).filter(
      (a) => !a.is_inline || (shown !== null && !(a.cid && shown.has(normalizedCid(a.cid)))),
    );
  });
  /**
   * Spam messages are shown in full — subject, sender, body text and the attachment list — so a
   * false positive is recognisable, but their payloads are never fetched. The server enforces this;
   * the UI says so plainly rather than offering an action that would be refused.
   */
  protected readonly isSpam = computed(() => !allowsAttachmentDownload(this.email()?.folder_id));
  protected readonly sender = computed(() => (this.email()?.from_email ?? '').trim().toLowerCase());
  protected readonly saving = signal(false);

  /** In spam, images stay blocked whatever the user chose elsewhere. */
  private readonly imagePermission = computed<ImageState>(() => {
    const id = this.emailId();
    if (!id || this.isSpam()) return 'blocked';
    if (this.images.isSenderAllowed(this.sender())) return 'always-shown';
    return this.images.isShownOnce(id) ? 'shown-once' : 'blocked';
  });
  private readonly inlineImagePrefix = computed(() => {
    const id = this.emailId();
    if (!id || !allowsInlineImages(this.email()?.folder_id)) return null;
    return `${environment.apiUrl}/api/emails/${encodeURIComponent(id)}/attachments/cid/`;
  });
  /**
   * Reads only plain values, never `email()` itself: that object is replaced when the email is marked
   * read, and a new document would reload the frame and lose the reader's place.
   */
  private readonly frameDocument = computed(() => {
    const id = this.emailId();
    const body = id ? this.store.getEmailBodyById(id)() : undefined;
    if (!id || body === undefined) return null;
    return buildEmailFrameDocument(body, {
      inlineImagePrefix: this.inlineImagePrefix(),
      showRemoteImages: this.imagePermission() !== 'blocked',
    });
  });
  /** Null when there is nothing to decide: the message has no remote images, or it is in spam. */
  protected readonly imageState = computed<ImageState | null>(() =>
    this.frameDocument()?.hasRemoteImages && !this.isSpam() ? this.imagePermission() : null,
  );
  /**
   * Bypassing Angular's sanitizer is safe only because this value goes into the `srcdoc` of a frame
   * that cannot run scripts and has no access to the app. Do not bind it anywhere else.
   * Empty until the body has loaded, otherwise one document.
   */
  protected readonly frameHtml = computed<SafeHtml[]>(() => {
    const frame = this.frameDocument();
    return frame ? [this.sanitizer.bypassSecurityTrustHtml(frame.srcdoc)] : [];
  });

  public email = input<EmailType | null>(null);

  constructor() {
    effect(() => {
      const id = this.emailId();
      if (!id) return;

      // Only fetch if truly not cached (undefined); empty string is a valid "loaded" result.
      const cached = untracked(() => this.store.getEmailBodyById(id)());
      if (typeof cached === 'undefined') {
        this.store.loadEmailWithHeaders(id).catch((err) => {
          console.error('Failed to load email data:', err);
          this.alerts.showError('We couldn’t load this email. Refresh the page to try again.');
        });
      }
    });
  }

  protected showImages(): void {
    const id = this.emailId();
    if (!id) return;
    this.focusImageBar();
    this.images.showOnce(id);
  }

  protected async setAlwaysShow(show: boolean): Promise<void> {
    const id = this.emailId();
    if (!id || this.saving()) return;
    this.focusImageBar();
    this.saving.set(true);
    try {
      await this.images.setAlwaysShow(id, show);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t save your image choice. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }

  /** The button that was pressed disappears; without this, keyboard focus would return to the top of the page. */
  private focusImageBar(): void {
    this.imageBar()?.nativeElement.focus();
  }

  protected getAttachmentUrl(att: { download_url: string }): string {
    // The backend returns a short-lived, email-scoped signed URL (download_url).
    // We never build a URL with a session token in it (SECURITY-REVIEW.md 1.3).
    return att?.download_url ? `${environment.apiUrl}${att.download_url}` : '';
  }
}
