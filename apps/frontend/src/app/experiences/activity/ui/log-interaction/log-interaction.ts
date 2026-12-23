import { Component, ElementRef, inject, input, output, signal, viewChild } from '@angular/core';
import { INTERACTION_TYPE_LABELS, INTERACTION_TYPES } from '@common';
import type { InteractionType } from '@common';
import { Icon } from '@icons/icon';
import type { PcIconNameType } from '@icons/icons.index';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { ActivityService } from '@experiences/activity/services/activity.service';

/** Feeds the unique `id`/`anchor-name` pair each instance needs to anchor its popover menu. */
let nextLogInteractionId = 0;

interface InteractionOption {
  value: InteractionType;
  label: string;
  icon: PcIconNameType;
}

/**
 * Shared "Log an interaction" control: a split-button whose menu offers the
 * four interaction types (call / door knock / note / meeting). Picking one
 * opens a small modal to capture an optional note, then writes a
 * `user_activity` row via `activity.logInteraction` and emits `logged` so the
 * host page can refresh its activity feed. Reused on person, household and
 * company views (households phrase the feed as "Activity at this door").
 */
@Component({
  selector: 'pc-log-interaction',
  imports: [Icon, ModalShell],
  templateUrl: './log-interaction.html',
  styles: `
    :host {
      display: inline-block;
    }

    /* Near the bottom of the viewport, drop the menu above the trigger. Scoped to sm+
       so the pc-dropdown-sheet fallback below sm is not overridden (mirrors pc-row-actions). */
    @media (width >= 40rem) {
      ul[popover] {
        position-try-fallbacks: flip-block;
      }
    }
  `,
})
export class LogInteraction {
  /** DB table the record lives in: 'persons' | 'households' | 'companies'. */
  public readonly entity = input.required<string>();
  public readonly entityId = input.required<string>();
  public readonly label = input<string>('Log an interaction');

  /** Emitted after a successful log so the host can reload its feed. */
  public readonly logged = output<void>();

  private readonly menu = viewChild.required<ElementRef<HTMLElement>>('menu');

  protected readonly anchorName = `--pc-log-interaction-${nextLogInteractionId}`;
  protected readonly menuId = `pc-log-interaction-${nextLogInteractionId++}`;

  private readonly activitySvc = inject(ActivityService);
  private readonly alertSvc = inject(AlertService);

  private readonly _loading = createLoadingGate();
  protected readonly saving = this._loading.visible;

  protected readonly options: InteractionOption[] = INTERACTION_TYPES.map((value) => ({
    value,
    label: INTERACTION_TYPE_LABELS[value],
    icon: this.iconFor(value),
  }));

  protected readonly open = signal(false);
  protected readonly selected = signal<InteractionOption | null>(null);
  protected readonly note = signal('');
  /** The record the window was opened for. The page can move to the next record under an open window. */
  private target: { entity: string; entityId: string } | null = null;

  protected choose(option: InteractionOption): void {
    this.target = { entity: this.entity(), entityId: this.entityId() };
    this.selected.set(option);
    this.note.set('');
    this.open.set(true);
    // A click inside the popover menu is not a light-dismiss, so close it explicitly.
    // (The `in` guard keeps this safe in test DOMs without the Popover API.)
    const menu = this.menu().nativeElement;
    if ('hidePopover' in menu) menu.hidePopover();
  }

  /**
   * Syncs state after the shell's dialog has closed (X, ESC, backdrop). While a
   * save is in flight the shell is non-dismissible, so a close here is final.
   */
  protected close(): void {
    this.open.set(false);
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
      this.open.set(false);
      this.selected.set(null);
      this.logged.emit();
    } catch {
      this.alertSvc.showError('Could not log the interaction. Please try again.');
    } finally {
      end();
    }
  }

  private iconFor(type: InteractionType): PcIconNameType {
    switch (type) {
      case 'call':
        return 'phone';
      case 'door_knock':
        return 'map-pin';
      case 'note':
        return 'envelope';
      case 'meeting':
        return 'user-group';
    }
  }
}
