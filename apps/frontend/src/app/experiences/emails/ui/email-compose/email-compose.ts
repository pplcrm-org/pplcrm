// pc-compose-email.component.ts
import { DecimalPipe } from '@angular/common';
import {
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { FormField, form, maxLength, validate } from '@angular/forms/signals';
import { emailSchema } from '@common';
import {
  MAX_EMAIL_SUBJECT_LENGTH,
  type EmailAnswerLink,
} from '../../../../../../../../libs/common/src/lib/schemas/emails.schema';
import { MAX_EMAIL_ATTACHMENTS } from '../../../../../../../../libs/common/src/lib/emails';
import { AttachmentIconComponent } from '@icons/attachment-icon'; // your <pc-attachment-icon>
import { Icon } from '@icons/icon'; // your <pc-icon>
import { ConfirmDialogService } from '../../../../services/shared-dialog.service';
import { Swap } from '@uxcommon/components/swap/swap';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { getUserErrorMessage, loadFailureReason } from '@frontend/services/api/user-message';
import { warnBeforeTabCloses } from '@frontend/services/unsaved-changes-guard';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { FileSizePipe } from '@uxcommon/pipes/filesize.pipe';
import {
  RichTextEditor,
  isInlineImageFile,
  isOverEditorBody,
} from '@uxcommon/components/rich-text-editor/rich-text-editor';
import { CanWriteDirective } from '@uxcommon/write-access';

import { splitAddresses } from '../../services/address-list';
import { draftIdOfSendError } from '../../services/emails-service';
import { EmailActionsStore } from '../../services/store/email-actions.store';
import { ComposeSender } from './compose-sender';
import { RecipientField } from './recipient-field';

/** Said wherever a save or a close would leave attached files behind. */
const DRAFTS_KEEP_NO_FILES = 'Drafts do not keep attached files.';

const EMPTY_COMPOSE = { to: '', cc: '', bcc: '', subject: '', html: '' };

/** The three address fields, in the order their problems are reported. */
const ADDRESS_FIELDS = [
  { key: 'to', label: 'To' },
  { key: 'cc', label: 'Cc' },
  { key: 'bcc', label: 'Bcc' },
] as const;

type AddressKey = (typeof ADDRESS_FIELDS)[number]['key'];

/** From this width on, the recipients and subject stay open above the message. */
const WIDE_ENOUGH_PX = 768;

/** The entries of an address field that fail the shared email rule (`emailSchema`). */
function invalidAddresses(raw: string | null | undefined): string[] {
  return splitAddresses(raw).filter((entry) => !emailSchema.safeParse(entry).success);
}

/** Signal-forms validator for an address field: an error naming every entry that is not an email address. */
function addressFieldError(raw: string): { kind: string; message: string } | null {
  const invalid = invalidAddresses(raw);
  if (invalid.length === 0) return null;
  const lead = invalid.length === 1 ? 'Not a valid email address' : 'Not valid email addresses';
  return { kind: 'invalid-address', message: `${lead}: ${invalid.join(', ')}` };
}

/** True when a drag carries files (as opposed to selected text or a link). */
function carriesFiles(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files');
}

@Component({
  selector: 'pc-compose-email',
  imports: [
    CanWriteDirective,
    FormField,
    RichTextEditor,
    Icon,
    LoadFailed,
    LoadingBlock,
    AttachmentIconComponent,
    DecimalPipe,
    FileSizePipe,
    Swap,
    ComposeSender,
    RecipientField,
  ],
  host: { ngSkipHydration: 'true' }, // avoids hydration mismatches with rich editors
  templateUrl: './email-compose.html',
})
export class ComposeEmailComponent {
  private actions = inject(EmailActionsStore);
  private dialogs = inject(ConfirmDialogService);
  private readonly alerts = inject(AlertService);
  private readonly injector = inject(Injector);
  private draftIdSignal = signal<string | null>(null);
  /**
   * The email this compose answers (Reply / Reply all / Forward). Sent with the email, so a reply
   * joins the original conversation and the original is marked replied / forwarded once the send
   * is accepted. Saved with a draft and restored when the draft is reopened.
   */
  private readonly answering = signal<EmailAnswerLink | undefined>(undefined);
  /**
   * The campaign whose mailbox this email leaves through: that of the email it answers, or of the
   * stored draft. Undefined for a new email, which belongs to the selected campaign.
   */
  protected readonly campaignId = signal<string | undefined>(undefined);

  public readonly finished = output<void>();

  public readonly draftId = input<string | null>(null);
  public readonly initial = input<ComposeInitial | null>(null);

  public attachments = signal<File[]>([]);
  public dragOver = signal(false);
  /** How many elements inside the compose window the current file drag has entered and not left. */
  private dragDepth = 0;
  public readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  /** Raw compose payload; the signal form wraps this. */
  public readonly payload = signal({ ...EMPTY_COMPOSE });
  public readonly form = form(this.payload, (p) => {
    maxLength(p.subject, MAX_EMAIL_SUBJECT_LENGTH);
    for (const { key } of ADDRESS_FIELDS) {
      validate(p[key], (ctx) => addressFieldError(ctx.value()));
    }
  });

  /** Id of the line that says why Send is unavailable; the Send button points at it for screen readers. */
  private readonly idPrefix = `compose-${Math.random().toString(36).slice(2)}`;
  public sendBlockId = `${this.idPrefix}-send-block`;
  public sending = signal(false);
  /** True while a draft save is on its way; the Save button is disabled meanwhile. */
  public readonly savingDraft = signal(false);
  /**
   * The draft save in progress, if any. Saves run one after another, so a second click on Save
   * updates the draft the first one created instead of creating another, and Send waits for it
   * before it reads the draft id (otherwise the draft saved a moment earlier was left behind).
   */
  private pendingSave: Promise<void> | null = null;
  /** True once the user went elsewhere during the send: this window is closed, or about to be. */
  private leftWhileSending = false;
  /** The opening of a stored draft. Until it has worked there is no email to show or to save. */
  protected readonly draftLoad = createLoadingGate();
  protected readonly draftReady = computed(() => !this.draftId() || this.draftIdSignal() !== null);
  /** True once the email is stored in Drafts; only then is there something for the bin to delete. */
  protected readonly isStored = computed(() => this.draftIdSignal() !== null);
  /** Anything the user would lose by closing the window: an edit, or an attached file. */
  public readonly hasUnsavedWork = computed(() => this.form().dirty() || this.attachments().length > 0);
  /** Closed at first only on a phone, and only when the email has a recipient already. */
  public showHeader = signal(true);
  /** What the closed recipients row says. */
  protected readonly headerSummary = computed(() => {
    const { to, subject } = this.payload();
    return [splitAddresses(to).join(', '), subject.trim()].filter(Boolean).join(' · ');
  });

  /** Cc and Bcc the user asked for. One that holds an address is always shown. */
  private readonly askedFor = signal<ReadonlySet<AddressKey>>(new Set());
  protected readonly addressFields = computed(() =>
    ADDRESS_FIELDS.filter(({ key }) => key === 'to' || this.askedFor().has(key) || this.payload()[key].trim() !== ''),
  );
  protected readonly hiddenAddressFields = computed(() =>
    ADDRESS_FIELDS.filter((field) => !this.addressFields().includes(field)),
  );
  private readonly recipientFields = viewChildren(RecipientField);

  /** The email a reply answers, so it can be marked done with the send. Not for a forward or a new email. */
  protected readonly repliesTo = computed(() => {
    const link = this.answering();
    return link && link.kind !== 'forward' ? link.emailId : null;
  });
  public showMore = signal(false);
  public totalSize = computed(() => Math.round(this.attachments().reduce((s, f) => s + f.size, 0)));

  /**
   * Why the email cannot be sent yet, in the user's words; null when it can.
   * Every entry in To, Cc and Bcc must be an email address, and To needs at least one.
   */
  public readonly sendBlock = computed<SendBlock | null>(() => {
    const value = this.payload();
    const invalid = ADDRESS_FIELDS.flatMap(({ key, label }) =>
      invalidAddresses(value[key]).map((address) => ({ address, label })),
    );
    const [first, ...others] = invalid;
    if (first && others.length === 0) {
      return {
        kind: 'invalid-address',
        message: `“${first.address}” in ${first.label} is not a valid email address. Correct it to send.`,
      };
    }
    if (first) {
      const listed = invalid.map(({ address, label }) => `“${address}” in ${label}`).join(', ');
      return {
        kind: 'invalid-address',
        message: `These are not valid email addresses: ${listed}. Correct them to send.`,
      };
    }
    if (splitAddresses(value.to).length === 0) {
      return { kind: 'no-recipient', message: 'Add at least one email address in To to send.' };
    }
    return null;
  });
  public readonly canSend = computed(() => this.sendBlock() === null);

  constructor() {
    warnBeforeTabCloses(() => this.hasUnsavedWork() || this.pendingSave !== null);
    // Replaces the @Input() set draftId setter
    effect(() => {
      const id = this.draftId();
      if (id) {
        void this.openDraft(id);
      } else {
        this.draftIdSignal.set(null);
        this.answering.set(undefined);
        this.campaignId.set(undefined);
        this.payload.set({ ...EMPTY_COMPOSE });
        this.form().reset();
        this.attachments.set([]);
      }
    });

    // Replaces the @Input() set initial setter
    effect(() => {
      const value = this.initial();
      if (!value) return;
      this.answering.set(answeringOf(value));
      this.campaignId.set(value.campaignId);
      this.payload.set({
        to: value.to ?? '',
        cc: value.cc ?? '',
        bcc: value.bcc ?? '',
        subject: value.subject ?? '',
        html: value.html ?? '',
      });
      this.openHeaderIfNeeded(value.to);
    });
  }

  /**
   * The bin: deletes the stored draft for good, after a question. The only thing that does, apart from
   * sending it.
   */
  public async delete(): Promise<void> {
    const draftId = this.draftIdSignal();
    if (!draftId) return;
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
    try {
      await this.actions.deleteDraft(draftId);
    } catch (e) {
      console.error('Failed to delete draft', e);
      this.alerts.showError(getUserErrorMessage(e, 'We couldn’t delete this draft. Try again.'));
      return;
    }
    this.finished.emit();
  }

  /**
   * The X: closes the window and keeps the stored draft as it was last saved. Edits that are not
   * saved are the user's decision; discarding them never touches the stored draft.
   */
  public async close(): Promise<void> {
    // A save on its way decides whether anything is unsaved. Its failure is reported by its own caller.
    await this.pendingSave?.catch(() => undefined);
    if (this.form().dirty() && !this.sending()) {
      const choice = await this.dialogs.choose<'save' | 'discard'>({
        title: 'Close without saving?',
        message: this.unsavedMessage(),
        variant: 'warning',
        choices: [
          { label: 'Save changes', value: 'save', variant: 'info' },
          { label: 'Discard changes', value: 'discard', variant: 'warning' },
        ],
        cancelText: 'Keep editing',
      });
      if (choice === null || (choice === 'save' && !(await this.saveOrReport()))) return;
    } else if (!(await this.confirmLeave())) {
      return;
    }
    this.finished.emit();
  }

  private unsavedMessage(): string {
    const lead = this.draftIdSignal()
      ? 'Your changes to this draft are not saved yet.'
      : 'This email is not saved yet.';
    return this.attachments().length > 0 ? `${lead} ${DRAFTS_KEEP_NO_FILES}` : lead;
  }

  /** Opens the stored draft. A failure shows in the window, with Try again. */
  protected async openDraft(id: string): Promise<void> {
    const end = this.draftLoad.begin();
    try {
      await this.loadDraft(id);
    } catch (e) {
      console.error('Failed to open draft', e);
      this.draftLoad.fail(loadFailureReason(e));
    } finally {
      end();
    }
  }

  public async loadDraft(id: string): Promise<void> {
    const d = await this.actions.getDraft(id);
    // The email the draft answers, so its send still threads and marks the original.
    this.answering.set(d.answering);
    this.campaignId.set(d.campaign_id);
    this.payload.set({
      to: (d.to_list || []).join(', '),
      cc: (d.cc_list || []).join(', '),
      bcc: (d.bcc_list || []).join(', '),
      subject: d.subject || '',
      html: d.body_html || '',
    });
    this.openHeaderIfNeeded((d.to_list || []).join(', '));
    this.draftIdSignal.set(d.id);
    this.form().reset(); // clears dirty/touched (was markAsPristine)
  }

  /*
   * Drag-and-drop attachments. Files dropped anywhere on the compose window become
   * attachments, except an image dropped on the message text: the editor inserts that into
   * the body itself (its own drop handler runs first), so it is left out here and one file
   * never lands in both places.
   *
   * `dragenter`/`dragleave` fire for every child element the pointer crosses, so the drop
   * area stays up while the count of entered elements is above zero rather than flickering
   * off at each `dragleave`. Only drags that carry files count: dragging selected text
   * inside the editor shows nothing.
   */
  public onDragEnter(e: DragEvent): void {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    this.dragDepth++;
    this.dragOver.set(true);
  }

  public onDragLeave(e: DragEvent): void {
    if (!carriesFiles(e)) return;
    this.dragDepth = Math.max(0, this.dragDepth - 1);
    if (this.dragDepth === 0) this.dragOver.set(false);
  }

  public onDragOver(e: DragEvent): void {
    if (!carriesFiles(e)) return;
    // Required for the element to accept a drop at all.
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }

  public onDrop(e: DragEvent): void {
    this.dragDepth = 0;
    this.dragOver.set(false);
    if (!carriesFiles(e)) return;
    // Stops the browser from opening a dropped file that nothing else took.
    e.preventDefault();
    const files = Array.from(e.dataTransfer?.files ?? []);
    const toAttach = isOverEditorBody(e) ? files.filter((f) => !isInlineImageFile(f)) : files;
    if (toAttach.length) this.mergeFiles(toAttach);
  }

  // attachments
  public onFileChoose(ev: Event): void {
    const input = ev.target as HTMLInputElement;
    if (input.files?.length) this.mergeFiles(input.files);
    if (input) input.value = '';
  }

  /** @param opts.markDone closes the email this reply answers, once the reply has been sent. */
  public async onSend(opts?: { markDone: boolean }): Promise<void> {
    if (!this.canSend() || this.sending()) return;
    this.sending.set(true);
    // A draft save still on its way would otherwise finish after the send and leave a draft of
    // an email that has gone out.
    await this.pendingSave?.catch(() => undefined);
    const v = this.payload();
    const input: ComposePayload = {
      to: this.parseEmails(v.to),
      cc: this.parseEmails(v.cc),
      bcc: this.parseEmails(v.bcc),
      subject: v.subject,
      html: v.html,
      attachments: this.attachments(),
      draftId: this.draftIdSignal() ?? undefined,
      campaignId: this.campaignId(),
    };
    const link = this.answering();
    if (link?.kind === 'forward') {
      input.forwardOfEmailId = link.emailId;
    } else if (link) {
      input.inReplyToEmailId = link.emailId;
      input.replyAll = link.kind === 'reply-all';
    }
    try {
      // Resolves as soon as the server has accepted the email, and rejects only when the server
      // refused it or never answered. The folder reload after a send is the store's own
      // business and cannot reject here, so reaching the next line always means "sent".
      await this.actions.sendEmail(input);
      // A draft saved during the send holds an email that has gone out.
      await this.pendingSave?.catch(() => undefined);
      // Sent from a draft: the message now lives in Sent, so retire the draft.
      const draftId = this.draftIdSignal();
      if (draftId) {
        try {
          await this.actions.deleteDraft(draftId);
        } catch (e) {
          console.error('Email sent but its draft could not be removed', e);
        }
      }
      // On its own: the reply has gone out, and the window need not wait for this.
      const answered = this.repliesTo();
      if (opts?.markDone && answered) void this.actions.markAnsweredDone(answered);
      // Close only once the send has actually succeeded. A window the user has left is closed
      // already, and another one may be open in its place.
      if (!this.leftWhileSending) this.finished.emit();
    } catch (e) {
      // The email was not sent. EmailActionsStore.sendEmail already showed the error toast; keep
      // the composer open so the user's message and attachments are not lost. When the server
      // kept the text in a draft, later saves must update that draft rather than add another.
      const keptDraftId = draftIdOfSendError(e);
      if (keptDraftId) this.draftIdSignal.set(keptDraftId);
      else if (this.leftWhileSending) await this.keepUnsentText();
    } finally {
      this.sending.set(false);
    }
  }

  public removeAttachment(index: number): void {
    const arr = this.attachments().slice();
    arr.splice(index, 1);
    this.attachments.set(arr);
  }

  public saveDraft(): Promise<void> {
    const previous = this.pendingSave ?? Promise.resolve();
    const run = previous
      .catch(() => undefined)
      .then(() => this.writeDraft())
      .finally(() => {
        if (this.pendingSave === run) {
          this.pendingSave = null;
          this.savingDraft.set(false);
        }
      });
    this.pendingSave = run;
    this.savingDraft.set(true);
    return run;
  }

  /**
   * Asks before the window closes for another email or another page. Saved drafts do not keep attachments, so
   * attached files would be lost without a word: with files attached the user decides. Other
   * edits are saved as a draft, as before.
   *
   * During a send the window may close at once: a draft saved now would be a copy of an email that
   * goes out. If that send fails, {@link onSend} saves the text.
   *
   * @returns true when the window may close.
   */
  public async confirmLeave(): Promise<boolean> {
    if (this.sending()) {
      this.leftWhileSending = true;
      return true;
    }
    const files = this.attachments().length;
    const dirty = this.form().dirty();
    if (files > 0) {
      const fileWord = files === 1 ? 'the attached file' : `the ${files} attached files`;
      const ok = await this.dialogs.confirm({
        title: 'Leave this email?',
        message: dirty
          ? `Drafts do not keep attachments. Your draft will be saved without ${fileWord}.`
          : `Drafts do not keep attachments, so ${fileWord} will be removed.`,
        variant: 'warning',
        confirmText: dirty ? 'Save draft and leave' : 'Leave',
        cancelText: 'Keep editing',
        emphasizeCancel: true,
        allowBackdropClose: false,
      });
      if (!ok) return false;
    }
    if (dirty) {
      await this.saveDraft();
      this.sayDraftSaved();
    } else {
      await this.pendingSave;
    }
    return true;
  }

  /** Saves the text of an email that could not be sent after its window was left, and says where it is. */
  private async keepUnsentText(): Promise<void> {
    try {
      await this.saveDraft();
      const files = this.attachments().length > 0 ? ', without its attached files' : '';
      this.alerts.showInfo(`Your message is in Drafts${files}.`);
    } catch (e) {
      console.error('Failed to save an email that could not be sent', e);
      this.alerts.showError('We couldn’t save your message as a draft.');
    }
  }

  /** The Save button: saves, and says whether that worked. */
  protected async onSaveDraftClick(): Promise<void> {
    await this.saveOrReport();
  }

  private sayDraftSaved(): void {
    this.alerts.showSuccess(this.attachments().length > 0 ? `Draft saved. ${DRAFTS_KEEP_NO_FILES}` : 'Draft saved.');
  }

  /** Saves the draft and says so. False when that failed; the user has been told why. */
  private async saveOrReport(): Promise<boolean> {
    try {
      await this.saveDraft();
      this.sayDraftSaved();
      return true;
    } catch (e) {
      console.error('Failed to save draft', e);
      this.alerts.showError(getUserErrorMessage(e, 'We couldn’t save your draft. Try again.'));
      return false;
    }
  }

  private async writeDraft(): Promise<void> {
    const v = this.payload();
    const input: DraftPayload = {
      id: this.draftIdSignal() ?? undefined,
      to: this.parseEmails(v.to),
      cc: this.parseEmails(v.cc),
      bcc: this.parseEmails(v.bcc),
      subject: v.subject,
      html: v.html,
      answering: this.answering() ?? null,
      campaignId: this.campaignId(),
    };
    const res = await this.actions.saveDraft(input);
    this.draftIdSignal.set(res.id);
    // What was typed during the save is not in the draft yet, so it still counts as unsaved.
    if (this.payload() === v) this.form().reset();
  }

  protected fieldId(key: AddressKey | 'subject'): string {
    return `${this.idPrefix}-${key}`;
  }

  protected onAddressChanged(key: AddressKey, value: string): void {
    this.form[key]().value.set(value);
    this.form[key]().markAsDirty();
    // Emptying Cc or Bcc must not take the row away from under the cursor.
    if (key !== 'to') this.askedFor.update((asked) => new Set(asked).add(key));
  }

  /** Shows Cc or Bcc and puts the cursor in it. */
  protected showAddressField(key: AddressKey): void {
    this.askedFor.update((asked) => new Set(asked).add(key));
    afterNextRender(
      () =>
        this.recipientFields()
          .find((field) => field.inputId() === this.fieldId(key))
          ?.focus(),
      { injector: this.injector },
    );
  }

  /** On a phone the message gets the room, unless the user still has to say whom it is for. */
  private openHeaderIfNeeded(to: string | undefined): void {
    this.showHeader.set(window.innerWidth >= WIDE_ENOUGH_PX || splitAddresses(to).length === 0);
  }

  public toggleHeader(): void {
    this.showHeader.update((v) => !v);
  }

  public toggleMore(): void {
    this.showMore.update((v) => !v);
  }

  /**
   * The editor reports the user's edits here. A draft load, reset or reply prefill reaches the
   * editor through its `value` binding instead, and the editor does not report those back.
   */
  protected onBodyChanged(html: string): void {
    if (this.payload().html === html) return;
    this.form.html().value.set(html);
    this.form.html().markAsDirty();
  }

  private mergeFiles(list: FileList | readonly File[]): void {
    const files = [...this.attachments(), ...Array.from(list)];
    this.attachments.set(files.slice(0, MAX_EMAIL_ATTACHMENTS));
    const refused = files.slice(MAX_EMAIL_ATTACHMENTS).map((file) => `“${file.name}”`);
    if (refused.length === 0) return;
    this.alerts.showError(
      `One email can carry up to ${MAX_EMAIL_ATTACHMENTS} files. Not attached: ${refused.join(', ')}. ` +
        'Send them in another email, or attach one ZIP file.',
    );
  }

  private parseEmails(raw: string | null | undefined): string[] {
    return splitAddresses(raw);
  }

  protected triggerAttach(): void {
    this.fileInput()?.nativeElement.click();
  }
}

/** The email a reply answers, and whether it answers everyone on it. */
export type ComposeReplyLink = {
  emailId: string;
  replyAll: boolean;
};

/** The answer link a prefill describes: a reply wins over a forward. */
function answeringOf(value: ComposeInitial): EmailAnswerLink | undefined {
  if (value.inReplyTo) {
    return { emailId: value.inReplyTo.emailId, kind: value.inReplyTo.replyAll ? 'reply-all' : 'reply' };
  }
  return value.forwardOf ? { emailId: value.forwardOf, kind: 'forward' } : undefined;
}

export type ComposeInitial = {
  bcc?: string;
  /** For an answer: the campaign of the email it answers, which may not be the selected one. */
  campaignId?: string;
  cc?: string;
  html?: string;
  /** Set for Reply and Reply all only; a forward or a new email starts its own conversation. */
  inReplyTo?: ComposeReplyLink;
  /** Set for Forward: the email forwarded, so it is marked forwarded once the send is accepted. */
  forwardOf?: string;
  subject?: string;
  to?: string;
};

export type ComposePayload = {
  attachments: File[];
  bcc: string[];
  /** The campaign whose mailbox sends the email; the selected campaign when left out. */
  campaignId?: string;
  cc: string[];
  /** The composer's saved draft, if any: a failed send updates it instead of creating another. */
  draftId?: string;
  html: string;
  /** The email this one replies to, so it joins that conversation. */
  inReplyToEmailId?: string;
  /** With `inReplyToEmailId`: the reply went to everyone on the original. */
  replyAll?: boolean;
  /** The email this one forwards, so it is marked forwarded. */
  forwardOfEmailId?: string;
  subject: string;
  to: string[];
};

/** The reason Send is unavailable: no recipient yet, or an entry that is not an email address. */
export type SendBlock = {
  kind: 'invalid-address' | 'no-recipient';
  message: string;
};

export type DraftPayload = {
  /** The email the draft answers; null when it answers none. */
  answering?: EmailAnswerLink | null;
  bcc: string[];
  /** The campaign the draft belongs to; the selected campaign when left out. */
  campaignId?: string;
  cc: string[];
  html: string;
  id?: string;
  subject: string;
  to: string[];
};
