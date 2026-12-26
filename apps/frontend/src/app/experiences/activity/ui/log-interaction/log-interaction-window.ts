import { Component, inject, input, output, signal } from '@angular/core';
import type { InteractionType } from '@common';
import { ActivityService } from '@experiences/activity/services/activity.service';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { createLoadingGate } from '@uxcommon/loading-gate';

import { INTERACTION_OPTIONS, type InteractionOption } from './interaction-options';

/**
 * The window that takes an optional note and logs the interaction the user chose in `pc-log-interaction`.
 * The page opens it with `open()`. It must stand in the page itself, not beside its button in the header:
 * on a phone the header's buttons are in a menu, and a window inside a menu disappears when the menu closes.
 */
@Component({
  selector: 'pc-log-interaction-window',
  // Only a dialog: out of the flow, so that a page's spacing does not count it as a block.
  host: { class: 'absolute' },
  imports: [ModalShell],
  templateUrl: './log-interaction-window.html',
})
export class LogInteractionWindow {
  /** DB table the record lives in: 'persons' | 'households' | 'companies'. */
  public readonly entity = input.required<string>();
  public readonly entityId = input.required<string>();

  /** Emitted after a successful log so the host can reload its feed. */
  public readonly logged = output<void>();

  private readonly activitySvc = inject(ActivityService);
  private readonly alertSvc = inject(AlertService);

  private readonly _loading = createLoadingGate();
  protected readonly saving = this._loading.visible;

  /** The chosen interaction. The window is open while there is one. */
  protected readonly selected = signal<InteractionOption | null>(null);
  protected readonly note = signal('');
  /** The record the window was opened for. The page can move to the next record under an open window. */
  private target: { entity: string; entityId: string } | null = null;

  public open(type: InteractionType): void {
    this.target = { entity: this.entity(), entityId: this.entityId() };
    this.note.set('');
    this.selected.set(INTERACTION_OPTIONS.find(({ value }) => value === type) ?? null);
  }

  /**
   * Syncs state after the shell's dialog has closed (X, ESC, backdrop). While a
   * save is in flight the shell is non-dismissible, so a close here is final.
   */
  protected close(): void {
    this.selected.set(null);
  }

  protected async save(): Promise<void> {
    const option = this.selected();
    const target = this.target;
    // `saving` turns on only after a short delay, so a double click gets past the disabled button.
    if (!option || !target || this._loading.active()) return;
    const end = this._loading.begin();
    try {
      await this.activitySvc.logInteraction({
        ...target,
        type: option.value,
        note: this.note().trim() || undefined,
      });
      this.alertSvc.showSuccess(`${option.label} logged`);
      this.close();
      this.logged.emit();
    } catch {
      this.alertSvc.showError('Could not log the interaction. Please try again.');
    } finally {
      end();
    }
  }
}
