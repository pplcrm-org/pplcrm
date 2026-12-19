import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';

import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';

import { CanvassStore } from './canvass-store';

const CLOCK_TICK_MS = 30_000;

/**
 * Me tab (spec §3.6): identity + provenance, today's derived stats, top
 * issues heard, and the sync card (queue, work-offline, sync now). "End shift
 * on this device" signs out and deletes the turf copy behind the project confirm dialog; unsent
 * results stay on the phone.
 */
@Component({
  selector: 'pc-canvass-me',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex flex-col gap-4 p-4">
      <header class="flex flex-col gap-0.5">
        <p class="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-base-content/50">
          {{ store.payload()?.campaign_name }}
        </p>
        <h1 class="text-xl font-bold">{{ store.payload()?.canvasser_name }}</h1>
      </header>

      <div class="flex flex-col gap-3 rounded-lg border border-base-300 bg-base-100 p-4">
        <p class="text-xs text-base-content/70">
          Signed in through your assignment link. Your organizer can revoke it. This phone keeps a copy of the names and
          addresses in your turf, so the app works with no signal. Ending your shift signs this phone out and deletes
          that copy. Results that have not been sent stay on this phone, with the name or address they belong to, until
          they are sent or you discard them.
        </p>
        <button type="button" class="btn btn-outline btn-error w-full" (click)="endShift()">
          End shift on this device
        </button>
      </div>

      <div class="rounded-lg border border-base-300 bg-base-100 p-4">
        <p class="text-xs text-base-content/60">Doors you logged this shift</p>
        <p class="text-2xl font-bold tabular-nums">{{ store.myDoorCount() }}</p>
        <p class="mt-1 text-xs text-base-content/60">{{ shiftFootnote() }}</p>
      </div>

      <p class="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-base-content/50">
        This turf, everyone together
      </p>

      <div class="grid grid-cols-2 gap-2">
        @for (card of statCards(); track card.label) {
          <div class="rounded-lg border border-base-300 bg-base-100 p-3">
            <p class="text-xs text-base-content/60">{{ card.label }}</p>
            <p class="text-lg font-bold tabular-nums">{{ card.value }}</p>
          </div>
        }
      </div>

      <div class="rounded-lg border border-base-300 bg-base-100 p-4">
        <p class="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-base-content/50">
          Top issues heard on this turf
        </p>
        @if (stats().top_issues.length > 0) {
          <ul class="mt-2 flex flex-col gap-1.5">
            @for (item of topIssues(); track item.issue) {
              <li class="flex items-center justify-between text-sm">
                <span>{{ item.issue }}</span>
                <span class="tabular-nums text-base-content/70">{{ item.count }}</span>
              </li>
            }
          </ul>
        } @else {
          <p class="mt-2 text-xs text-base-content/60">No issues recorded yet. They appear as you log conversations.</p>
        }
      </div>

      <div class="flex flex-col gap-3 rounded-lg border border-base-300 bg-base-100 p-4">
        <div class="flex items-center justify-between">
          <p class="text-[10.5px] font-semibold uppercase tracking-[0.07em] text-base-content/50">Sync</p>
          <span [class]="syncChip().cls">{{ syncChip().label }}</span>
        </div>
        <p class="text-xs text-base-content/70">{{ lastSyncedLabel() }}</p>

        @if (store.queue().length > 0) {
          <div>
            <p class="text-xs font-medium text-base-content/80">Waiting to sync</p>
            <ul class="mt-1 flex flex-col gap-1">
              @for (entry of store.queue(); track entry.op.op_id) {
                <li class="truncate text-xs text-base-content/70">{{ entry.label }}</li>
              }
            </ul>
          </div>
        }

        @if (store.othersWaiting() > 0) {
          <p class="text-xs text-base-content/70">
            Another volunteer left {{ store.othersWaiting() }}
            {{ store.othersWaiting() === 1 ? 'unsent result' : 'unsent results' }} on this phone. To send
            {{ store.othersWaiting() === 1 ? 'it' : 'them' }}, that volunteer must sign in here.
          </p>
        }

        @if (store.blocked().length > 0) {
          <div class="rounded-lg border border-error/40 bg-error/5 p-3">
            <p class="text-xs font-medium text-error">
              {{ store.blocked().length }} {{ store.blocked().length === 1 ? 'result is' : 'results are' }} still on
              this phone. Review {{ store.blocked().length === 1 ? 'it' : 'them' }} before you end your shift.
            </p>
            <ul class="mt-2 flex flex-col gap-2">
              @for (held of store.blocked(); track held.entry.op.op_id) {
                <li class="flex flex-col gap-1 border-t border-base-300 pt-2 first:border-0 first:pt-0">
                  <span class="text-xs font-medium">{{ held.entry.label }}</span>
                  <span class="text-xs text-base-content/70">{{ held.reason }}</span>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs self-start"
                    (click)="store.discardBlocked(held.entry.op.op_id)"
                  >
                    Discard this one
                  </button>
                </li>
              }
            </ul>
            @if (retryableCount() > 0) {
              <button type="button" class="btn btn-outline btn-error btn-sm mt-3 w-full" (click)="retryBlocked()">
                Try {{ retryableCount() === 1 ? 'it' : 'them' }} again ({{ retryableCount() }})
              </button>
            }
          </div>
        }

        <label class="flex min-h-11 items-center justify-between gap-3">
          <span>
            Work offline
            <span class="block text-xs text-base-content/60">Hold results on this phone until you sync</span>
          </span>
          <input
            type="checkbox"
            class="toggle toggle-primary"
            [checked]="store.workOffline()"
            (change)="onWorkOffline($event)"
          />
        </label>

        <button
          type="button"
          class="btn btn-outline btn-primary w-full"
          [disabled]="store.queue().length === 0"
          (click)="syncNow()"
        >
          {{ syncButtonLabel() }}
        </button>
      </div>
    </div>
  `,
})
export class CanvassMe {
  private readonly alerts = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);
  protected readonly store = inject(CanvassStore);

  protected readonly stats = computed(() => this.store.stats());
  protected readonly topIssues = computed(() => this.stats().top_issues.slice(0, 5));

  /**
   * The four turf-wide numbers, in the mode's own words. A GOTV shift is measured in
   * reminders given and ballots already found cast, not in supporter IDs — the storage is
   * the same survey rows either way; only the words change.
   */
  protected readonly statCards = computed<{ label: string; value: string }[]>(() => {
    const s = this.stats();
    const attempted = `${s.doors_attempted} of ${s.doors_total}`;
    if (this.store.mode() === 'delivery') {
      // Counted straight off each door's delivery state (local taps overlaid) — the same
      // numbers the office sees once the queue drains.
      const doors = this.store.households();
      const delivered = doors.filter((h) => h.delivery_status === 'delivered').length;
      const failed = doors.filter((h) => h.delivery_status === 'undeliverable').length;
      return [
        { label: 'Doors on this outing', value: String(doors.length) },
        { label: 'Delivered', value: String(delivered) },
        { label: "Couldn't deliver", value: String(failed) },
        { label: 'Still waiting', value: String(Math.max(0, doors.length - delivered - failed)) },
      ];
    }
    if (this.store.mode() === 'gotv') {
      return [
        { label: 'Doors attempted', value: attempted },
        { label: 'Reminded to vote', value: String(s.supporters) },
        { label: 'Already voted', value: String(s.already_voted) },
        { label: 'Contact rate', value: `${s.contact_rate}%` },
      ];
    }
    return [
      { label: 'Doors attempted', value: attempted },
      { label: 'Conversations', value: String(s.conversations) },
      { label: "Supporters ID'd", value: String(s.supporters) },
      { label: 'Contact rate', value: `${s.contact_rate}%` },
    ];
  });
  /** Held results that a re-send could still fix; the rest can only be read and discarded. */
  protected readonly retryableCount = computed(() => this.store.blocked().filter((b) => b.retryable).length);

  /**
   * Several volunteers can walk one turf, and the turf payload carries all of their
   * knocks. Saying so keeps the big number above from reading as the turf's total —
   * and stops the turf's totals below from reading as this volunteer's own work.
   */
  protected readonly shiftFootnote = computed(() => {
    const mine = this.store.myDoorCount();
    const turf = this.stats().doors_attempted;
    if (mine === 0) return 'Nothing logged from this phone yet.';
    if (turf > mine) return `${turf} doors attempted on this turf in total, including other canvassers.`;
    return 'Counted from this phone, so results logged elsewhere are not included.';
  });

  /** Ticks so "Last synced N min ago" stays honest while the tab sits open. */
  private readonly now = signal(Date.now());

  protected readonly lastSyncedLabel = computed(() => {
    const at = this.store.lastSyncedAt();
    if (at == null) return 'Not synced yet this visit';
    const minutes = Math.floor((this.now() - at.getTime()) / 60_000);
    if (minutes < 1) return 'Last synced just now';
    if (minutes < 60) return `Last synced ${minutes} min ago`;
    const hours = Math.floor(minutes / 60);
    return `Last synced ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  });

  protected readonly syncChip = computed<{ label: string; cls: string }>(() => {
    const status = this.store.syncStatus();
    switch (status) {
      case 'syncing':
        return { label: 'Syncing…', cls: 'badge badge-info' };
      case 'offline':
        return { label: 'No signal', cls: 'badge badge-warning' };
      case 'error':
        return { label: 'Sync issue', cls: 'badge badge-error' };
      case 'idle':
        if (this.store.queue().length > 0) return { label: 'Waiting to sync', cls: 'badge badge-warning' };
        // Held results are off the queue but not in pplCRM, so an empty queue alone is not "up to date".
        return this.store.blocked().length > 0
          ? { label: 'Needs review', cls: 'badge badge-error' }
          : { label: 'Up to date', cls: 'badge badge-success' };
      default: {
        const _exhaustive: never = status;
        return _exhaustive;
      }
    }
  });

  protected readonly syncButtonLabel = computed<string>(() => {
    if (this.store.queue().length > 0) return 'Sync now';
    return this.store.unsyncedCount() > 0 ? 'Nothing waiting to sync' : 'All synced';
  });

  constructor() {
    const timer = setInterval(() => this.now.set(Date.now()), CLOCK_TICK_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected async endShift(): Promise<void> {
    // Try to send the work first. The common case — a queue that simply had not flushed
    // yet — needs no warning at all once it has gone out.
    if (this.store.queue().length > 0) await this.store.flush(true);

    // Counts held results too: they are recorded work that is not in pplCRM either.
    const unsynced = this.store.unsyncedCount();
    const confirmed = await this.dialogs.confirm({
      title: 'End shift on this device?',
      message: this.endShiftMessage(unsynced),
      variant: 'danger',
      confirmText: 'End shift',
      cancelText: 'Keep walking',
    });
    if (!confirmed) return;
    // Read before endShift() tears the state down, so the confirmation can honestly say
    // sharing stopped — and never claims it for a volunteer who kept location off.
    const wasSharing = this.store.locationSharing();
    await this.store.endShift();
    this.alerts.showSuccess(
      wasSharing
        ? 'Shift ended. Location sharing stopped and this phone is signed out'
        : 'Shift ended. This phone is signed out',
    );
  }

  private endShiftMessage(unsynced: number): string {
    const what = 'This signs this phone out and deletes your turf from it.';
    if (unsynced === 0) {
      return `${what} Everything you recorded is already in pplCRM. Your organizer can send you a new link whenever you want to walk again.`;
    }
    const count = `${unsynced} ${unsynced === 1 ? 'result has' : 'results have'} not reached pplCRM`;
    const them = unsynced === 1 ? 'it' : 'them';
    // The one case where ending the shift does lose work: the browser refused to store it.
    if (this.store.resultsNotSaved()) {
      return `${what} ${count}, and this phone can't store ${them}. You will lose ${them} if you end your shift now.`;
    }
    return `${what} ${count}. ${unsynced === 1 ? 'It stays' : 'They stay'} on this phone. To send ${them}, sign in here again.`;
  }

  protected retryBlocked(): void {
    void this.store.retryBlocked();
  }

  protected onWorkOffline(event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) this.store.setWorkOffline(target.checked);
  }

  protected syncNow(): void {
    void this.store.flush(true);
  }
}
