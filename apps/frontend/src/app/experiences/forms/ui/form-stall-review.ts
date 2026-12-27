import {
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import type { FormField, StallReviewReason, StallReviewRow } from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { createRequestGuard } from '@uxcommon/request-guard';
import { CAN_WRITE } from '@uxcommon/write-access';

import { getServerErrorCode, getUserErrorMessage } from '../../../services/api/user-message';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { PcDateTimePipe } from '../../../shared/pipes/pc-date-time.pipe';
import { StallLinksService } from '../services/stall-links-service';

/** Why an entry from a tablet is not a response yet, as a person reads it. */
const REASON_TITLES: Readonly<Record<StallReviewReason, string>> = {
  rejected: 'The form did not accept it',
  access_ended: 'The volunteer’s access had ended',
  link_revoked: 'Made after the link was turned off',
};

interface AnswerLine {
  key: string;
  question: string;
  value: string;
}

/**
 * Entries from a sign-up sheet tablet that a person has to decide on: the form refused them at upload
 * (the person had left by then), or they arrived after the volunteer's access ended or the link was
 * turned off. Accepting one runs the same submission as an upload, with the time the person signed.
 * It shows nothing while there are none.
 */
@Component({
  selector: 'pc-form-stall-review',
  imports: [ModalShell, PcDateTimePipe],
  providers: [StallLinksService],
  template: `
    @if (failed()) {
      <p class="mb-4 text-xs text-base-content/70">
        We couldn’t check for sign-up sheet entries that need review.
        <button type="button" class="link link-primary" (click)="reload()">Try again</button>
      </p>
    } @else if (entries().length > 0) {
      <section class="mb-6 rounded-lg border border-warning/50 bg-warning/5 p-4" aria-labelledby="stall-review-title">
        <h2 id="stall-review-title" class="text-sm font-semibold">
          Needs review: {{ entries().length }} sign-up sheet {{ entries().length === 1 ? 'entry' : 'entries' }}
        </h2>
        <p class="mt-1 max-w-prose text-xs text-base-content/70">
          These came from a tablet but are not responses yet, and nobody has been added or emailed. Accept one to make
          it a response with the time the person signed, or discard it.
        </p>
        <ul class="mt-3 flex flex-col divide-y divide-line">
          @for (entry of entries(); track entry.id) {
            <li class="flex flex-wrap items-start justify-between gap-3 py-3" data-testid="stall-review-entry">
              <div class="min-w-0 flex-1 basis-72">
                <p class="text-sm font-medium">{{ reasonTitle(entry) }}</p>
                <p class="text-xs text-base-content/70">{{ entry.reason }}</p>
                <dl class="mt-2 flex flex-col gap-0.5 text-sm">
                  @for (line of linesOf(entry); track line.key) {
                    <div>
                      <dt class="inline text-base-content/60">{{ line.question }}:</dt>
                      <dd class="ml-1 inline whitespace-pre-line">{{ line.value }}</dd>
                    </div>
                  }
                </dl>
                <p class="mt-2 text-xs text-base-content/60">
                  Signed {{ entry.submitted_at | pcDateTime }}
                  @if (entry.link_label) {
                    · {{ entry.link_label }}
                  }
                  @if (entry.volunteer_name) {
                    · tablet of {{ entry.volunteer_name }}
                  }
                </p>
              </div>
              @if (canWrite()) {
                <div class="flex gap-2">
                  <button type="button" class="btn btn-primary btn-sm" [disabled]="busy.active()" (click)="open(entry)">
                    Review and accept
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    [disabled]="busy.active()"
                    (click)="discard(entry)"
                  >
                    Discard
                  </button>
                </div>
              }
            </li>
          }
        </ul>
      </section>
    }

    <pc-modal-shell
      #dialog
      title="Review the entry"
      boxClass="max-w-lg"
      [dismissible]="!busy.active()"
      [hasUnsavedWork]="edited()"
    >
      @if (editing(); as entry) {
        <form
          id="stall-review-form"
          class="flex flex-col gap-4"
          novalidate
          (submit)="$event.preventDefault(); accept()"
        >
          <p class="text-sm text-base-content/70">{{ entry.reason }}</p>
          @for (line of draft(); track line.key) {
            <label class="flex flex-col gap-1">
              <span class="text-sm font-medium">{{ line.question }}</span>
              <input
                class="input input-bordered w-full"
                [attr.data-review-answer]="line.key"
                [value]="line.value"
                (input)="setDraft(line.key, $any($event.target).value)"
              />
            </label>
          }
          @if (refusal(); as why) {
            <p class="text-sm text-error" role="alert">{{ why }}</p>
          }
        </form>
      }
      <div pc-modal-footer class="flex gap-2">
        <button
          type="button"
          class="btn btn-outline btn-accent"
          [disabled]="busy.active()"
          (click)="dialog.requestClose()"
        >
          Cancel
        </button>
        <button type="submit" form="stall-review-form" class="btn btn-primary" [disabled]="busy.active()">
          @if (busy.visible()) {
            <span class="loading loading-spinner loading-xs"></span>
          }
          Accept as a response
        </button>
      </div>
    </pc-modal-shell>
  `,
})
export class FormStallReview {
  public readonly formId = input.required<string>();
  /** The form's questions, for the labels and for the fields an entry left empty. */
  public readonly fields = input.required<FormField[]>();

  /** An entry became a response: the responses and their count are out of date. */
  public readonly accepted = output<void>();

  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly svc = inject(StallLinksService);
  private readonly guard = createRequestGuard(inject(DestroyRef));
  private readonly dialog = viewChild.required<ModalShell>('dialog');

  protected readonly canWrite = inject(CAN_WRITE);
  protected readonly busy = createLoadingGate();
  protected readonly entries = signal<StallReviewRow[]>([]);
  protected readonly failed = signal(false);
  protected readonly editing = signal<StallReviewRow | null>(null);
  protected readonly draft = signal<AnswerLine[]>([]);
  protected readonly edited = signal(false);
  /** Why the form refused the corrected entry, in the server's words. */
  protected readonly refusal = signal<string | null>(null);

  private readonly questions = computed(() => new Map(this.fields().map((field) => [field.key, field.label])));

  constructor() {
    effect(() => {
      const id = this.formId();
      untracked(() => void this.load(id));
    });
  }

  protected reasonTitle(entry: StallReviewRow): string {
    return REASON_TITLES[entry.reason_code];
  }

  protected linesOf(entry: StallReviewRow): AnswerLine[] {
    const questions = this.questions();
    return Object.entries(entry.answers)
      .filter(([, value]) => value !== '')
      .map(([key, value]) => ({ key, question: questions.get(key) ?? key, value }));
  }

  protected reload(): void {
    void this.load(this.formId());
  }

  protected open(entry: StallReviewRow): void {
    // Every question of the form, so a required one the entry lacks can be filled in, then anything
    // the entry holds that the form no longer asks.
    const lines = this.fields()
      .filter((field) => field.on)
      .map((field) => ({ key: field.key, question: field.label, value: entry.answers[field.key] ?? '' }));
    const asked = new Set(lines.map((line) => line.key));
    for (const [key, value] of Object.entries(entry.answers)) {
      if (!asked.has(key)) lines.push({ key, question: key, value });
    }
    this.draft.set(lines);
    this.edited.set(false);
    this.refusal.set(null);
    this.editing.set(entry);
    this.dialog().show();
  }

  protected setDraft(key: string, value: string): void {
    this.draft.update((lines) => lines.map((line) => (line.key === key ? { ...line, value } : line)));
    this.edited.set(true);
    this.refusal.set(null);
  }

  protected async accept(): Promise<void> {
    const entry = this.editing();
    if (!entry || this.busy.active()) return;
    const answers: Record<string, string> = {};
    for (const line of this.draft()) {
      if (line.value.trim() !== '') answers[line.key] = line.value.trim();
    }
    using _ = this.busy.begin();
    try {
      await this.svc.acceptReview(entry.id, answers);
      this.remove(entry.id);
      this.accepted.emit();
      this.alerts.showSuccess('Entry accepted. It is now a response.');
    } catch (err: unknown) {
      if (getServerErrorCode(err) === 'CONFLICT') {
        // Someone else decided it in the meantime.
        this.alerts.showError(getUserErrorMessage(err, 'Someone already decided this entry.'));
        this.remove(entry.id);
        await this.load(this.formId());
        return;
      }
      this.refusal.set(getUserErrorMessage(err, 'We couldn’t accept the entry. Try again.'));
    }
  }

  protected async discard(entry: StallReviewRow): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      title: 'Discard this entry?',
      message:
        'The answers are erased and can’t be brought back. The person is not added to your people and gets no email.',
      variant: 'danger',
      confirmText: 'Discard entry',
    });
    if (!confirmed || this.busy.active()) return;
    using _ = this.busy.begin();
    try {
      await this.svc.discardReview(entry.id);
      this.remove(entry.id);
      this.alerts.showSuccess('Entry discarded.');
    } catch (err: unknown) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t discard the entry. Try again.'));
      await this.load(this.formId());
    }
  }

  private remove(id: string): void {
    this.entries.update((entries) => entries.filter((entry) => entry.id !== id));
    if (this.editing()?.id === id) {
      this.edited.set(false);
      this.editing.set(null);
      this.dialog().close();
    }
  }

  private async load(formId: string): Promise<void> {
    const isCurrent = this.guard.begin();
    try {
      const entries = await this.svc.reviewList(formId);
      if (!isCurrent()) return;
      this.entries.set(entries);
      this.failed.set(false);
    } catch {
      if (isCurrent()) this.failed.set(true);
    }
  }
}
