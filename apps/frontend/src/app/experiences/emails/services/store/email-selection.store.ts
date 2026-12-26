import { Service, computed, inject, linkedSignal, signal } from '@angular/core';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ConfirmDialogService } from '@uxcommon/components/confirm-dialog.service';
import { countOf } from '@uxcommon/number-text';
import { CAN_WRITE } from '@uxcommon/write-access';

import { ALL_FOLDERS, type EmailStatus } from '../../../../../../../../libs/common/src/lib/emails';
import { EmailsService } from '../emails-service';
import { EmailActionsStore } from './email-actions.store';
import { EmailCacheStore } from './email-cache.store';
import { EmailStateStore } from './email-state.store';

/** "1 email", "12 emails". */
function emailCount(ids: readonly string[]): string {
  return countOf(ids.length, 'email');
}

/**
 * The emails ticked in the list, and what can be done to all of them at once. This is apart from the
 * email that is open: opening one ticks nothing, and ticking one opens nothing.
 */
@Service()
export class EmailSelectionStore {
  private readonly actions = inject(EmailActionsStore);
  private readonly alerts = inject(AlertService);
  private readonly cache = inject(EmailCacheStore);
  private readonly canWrite = inject(CAN_WRITE);
  private readonly dialogs = inject(ConfirmDialogService);
  private readonly state = inject(EmailStateStore);
  private readonly svc = inject(EmailsService);

  /** Everything ticked in the open folder. Another folder starts with nothing ticked. */
  private readonly ticked = linkedSignal<string | null, ReadonlySet<string>>({
    source: () => this.state.activeFolderId(),
    computation: () => new Set<string>(),
  });

  private readonly listedIds = computed(() => this.state.emailIdsByFolderId()[this.state.activeFolderId() ?? ''] ?? []);

  /** True while an action on the ticked emails is on its way. */
  public readonly busy = signal(false);

  /** A Viewer has nothing to do with a selection, and the ids in Drafts name drafts, not emails. */
  public readonly available = computed(() => this.canWrite() && this.state.activeFolderId() !== ALL_FOLDERS.DRAFTS);

  /** The ticked emails that the list still shows, in its order. */
  public readonly ids = computed(() => {
    const ticked = this.ticked();
    return this.available() ? this.listedIds().filter((id) => ticked.has(id)) : [];
  });

  public readonly count = computed(() => this.ids().length);

  /** Every loaded email of the folder is ticked. */
  public readonly allTicked = computed(() => this.count() > 0 && this.count() === this.listedIds().length);

  /** Every ticked email is done already, so the action offered is to reopen them. */
  public readonly allClosed = computed(
    () => this.count() > 0 && this.ids().every((id) => this.state.readEmail(id)?.status === 'closed'),
  );

  public isTicked(id: string): boolean {
    return this.ticked().has(id);
  }

  public toggle(id: string): void {
    if (!this.available()) return;
    this.ticked.update((before) => {
      const next = new Set(before);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  /** Ticks every loaded email of the folder, or none when they all are. */
  public toggleAll(): void {
    this.ticked.set(this.allTicked() ? new Set() : new Set(this.listedIds()));
  }

  public clear(): void {
    this.ticked.set(new Set());
  }

  /** @param name the assignee as the message names them ("you", "Ana"); unused when unassigning. */
  public assign(userId: string | null, name: string): Promise<void> {
    return this.act('The emails were not assigned. Try again.', async (ids) => {
      const changed = await this.svc.assignMany(ids, userId);
      this.settle(changed, { assigned_to: userId ?? undefined });
      if (changed.length === 0) {
        this.alerts.showInfo(userId ? `Already assigned to ${name}.` : 'Nobody was assigned to these emails.');
      } else {
        this.alerts.showSuccess(
          userId ? `Assigned ${emailCount(changed)} to ${name}.` : `Unassigned ${emailCount(changed)}.`,
        );
      }
    });
  }

  public setStatus(status: EmailStatus): Promise<void> {
    return this.act('The emails were not changed. Try again.', async (ids) => {
      const changed = await this.svc.setStatusMany(ids, status);
      this.settle(changed, { status });
      if (changed.length === 0) return;
      const back: EmailStatus = status === 'closed' ? 'open' : 'closed';
      this.alerts.showSuccess(
        status === 'closed' ? `Marked ${emailCount(changed)} done.` : `Reopened ${emailCount(changed)}.`,
        { label: 'Undo', run: () => void this.undoStatus(changed, back) },
      );
    });
  }

  /** Moves the ticked emails to Trash. In Trash it deletes them for good, after asking. */
  public async delete(): Promise<void> {
    const permanent = this.state.activeFolderId() === ALL_FOLDERS.TRASH;
    // What the question names is what is deleted, even if the list changes while it is on screen.
    const asked = this.ids();
    if (permanent && !(await this.confirmDeleteForever(asked))) return;
    await this.act(
      'The emails were not deleted. Try again.',
      async (ids) => {
        await this.svc.deleteMany(ids, permanent);
        this.forget(ids);
        if (permanent) {
          this.alerts.showSuccess(`Deleted ${emailCount(ids)} forever.`);
          return;
        }
        this.alerts.showSuccess(`Moved ${emailCount(ids)} to Trash.`, {
          label: 'Undo',
          run: () => void this.undoDelete(ids),
        });
      },
      asked,
    );
  }

  public restore(): Promise<void> {
    return this.act('The emails were not restored. Try again.', async (ids) => {
      const restored = await this.svc.restoreFromTrash(ids);
      this.forget(ids);
      if (restored < ids.length) {
        this.alerts.showInfo(`Restored ${restored} of ${emailCount(ids)}. The others were no longer in Trash.`);
      } else {
        this.alerts.showSuccess(`Restored ${emailCount(ids)}.`);
      }
    });
  }

  /**
   * Runs one action on the ticked emails. When it is accepted, nothing stays ticked and the folder
   * is reloaded; when it is refused, the message is shown and the emails stay ticked, for another try.
   */
  private async act(failure: string, run: (ids: string[]) => Promise<void>, ids: string[] = this.ids()): Promise<void> {
    if (ids.length === 0 || this.busy()) return;
    this.busy.set(true);
    try {
      await run(ids);
      this.clear();
    } catch (e) {
      this.alerts.showError(getUserErrorMessage(e, failure));
      return;
    } finally {
      this.busy.set(false);
    }
    await this.actions.refreshAfterChange({ folder: true, counts: true });
  }

  private async undoStatus(ids: string[], status: EmailStatus): Promise<void> {
    await this.undo('The emails were not changed back. Try again.', async () => {
      this.settle(await this.svc.setStatusMany(ids, status), { status });
    });
  }

  private async undoDelete(ids: string[]): Promise<void> {
    await this.undo('The emails are still in Trash. Try again.', async () => {
      await this.svc.restoreFromTrash(ids);
      this.forget(ids);
    });
  }

  private async undo(failure: string, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (e) {
      this.alerts.showError(getUserErrorMessage(e, failure));
      return;
    }
    await this.actions.refreshAfterChange({ folder: true, counts: true });
  }

  /** Shows a change the server has accepted, and keeps it if a list asked for earlier arrives later. */
  private settle(ids: string[], patch: { assigned_to?: string; status?: EmailStatus }): void {
    for (const id of ids) {
      const change = this.state.beginChange(id, patch);
      if (change) this.state.settleChange(change, true);
      this.cache.invalidateActivities(id);
    }
  }

  /** Takes emails that have left the folder out of the loaded lists. */
  private forget(ids: string[]): void {
    for (const id of ids) {
      this.state.removeEmail(id);
      this.cache.invalidateActivities(id);
    }
  }

  private confirmDeleteForever(ids: string[]): Promise<boolean> {
    return this.dialogs.confirm({
      title: `Delete ${emailCount(ids)} forever?`,
      message:
        (ids.length === 1 ? 'It is removed from pplCRM with its' : 'They are removed from pplCRM with their') +
        ' comments and attachments. You cannot undo this. The copies in the connected mailbox are not affected.',
      variant: 'danger',
      icon: 'trash-forever',
      confirmText: 'Delete forever',
      cancelText: 'Cancel',
      allowBackdropClose: false,
    });
  }
}
