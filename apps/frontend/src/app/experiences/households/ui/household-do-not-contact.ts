import { DatePipe } from '@angular/common';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { AuthService } from '../../../auth/auth-service';
import { getUserErrorMessage } from '../../../services/api/user-message';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { HouseholdsService } from '../services/households-service';

/**
 * The household's own do-not-contact mark, which a canvasser sets at the door, and the way to remove
 * it. Shows nothing for a household without the mark. A Viewer sees the mark but not the button.
 */
@Component({
  selector: 'pc-household-do-not-contact',
  imports: [DatePipe, Icon],
  template: `
    @if (marked()) {
      <section
        class="flex flex-wrap items-start gap-3 rounded-lg border border-error/30 bg-error/10 px-4 py-3"
        aria-label="Do not contact"
      >
        <pc-icon name="shield-exclamation" [size]="5" class="mt-0.5 shrink-0 text-error"></pc-icon>
        <div class="min-w-0 flex-1 text-sm">
          <p class="font-medium text-error">Do not contact this household</p>
          <p class="text-base-content/70">
            Recorded{{ markedBy() ? ' by ' + markedBy() : '' }}
            @if (markedAt(); as at) {
              on {{ at | date: 'MMM d, y' }}
            }
            during canvassing. New turfs and deliveries leave this address out.
          </p>
        </div>
        @if (canClear()) {
          <button type="button" class="btn btn-outline btn-error btn-sm" [disabled]="sending()" (click)="clear()">
            Remove mark
          </button>
        }
      </section>
    }
  `,
})
export class HouseholdDoNotContact {
  private readonly households = inject(HouseholdsService);
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly user = inject(AuthService).getUserSignal();

  public readonly householdId = input.required<string>();
  public readonly marked = input<boolean | null | undefined>(false);
  public readonly markedAt = input<Date | string | null | undefined>(null);
  public readonly markedBy = input<string | null | undefined>(null);
  /** The mark is gone; carries the household it belonged to. */
  public readonly cleared = output<string>();

  protected readonly sending = signal(false);
  protected readonly canClear = computed(() => {
    const role = this.user()?.role;
    return !!role && role !== 'viewer';
  });

  protected async clear(): Promise<void> {
    if (this.sending()) return;
    // Read before the question: the page can move to another household while it is open.
    const id = this.householdId();
    this.sending.set(true);
    try {
      const confirmed = await this.dialogs.confirm({
        title: 'Remove the do-not-contact mark?',
        message:
          'Turfs and deliveries can include this address again. The people who live here keep their own do-not-contact marks. To write to or call one of them again, change it on their page.',
        variant: 'warning',
        confirmText: 'Remove mark',
      });
      if (!confirmed) return;
      await this.households.clearDoNotContact(id);
      this.alerts.showSuccess('Do-not-contact mark removed');
      this.cleared.emit(id);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'Could not remove the mark. Please try again.'));
    } finally {
      this.sending.set(false);
    }
  }
}
