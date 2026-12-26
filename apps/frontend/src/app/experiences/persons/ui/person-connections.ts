import type { RouterOutputs } from '../../../services/api/trpc-types';
import { EmptyState } from '@uxcommon/components/empty-state/empty-state';
import { LoadFailed } from '@uxcommon/components/load-failed/load-failed';
import { LoadingBlock } from '@uxcommon/components/loading-block/loading-block';
import { Component, effect, inject, input, output, signal, untracked } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@uxcommon/components/icons/icon';
import { createLoadingGate } from '@uxcommon/loading-gate';
import { CanWriteDirective } from '@uxcommon/write-access';
import { ConnectionsService } from '../../../services/api/connections-service';
import { ConfirmDialogService } from '../../../services/shared-dialog.service';
import { AddConnectionDrawer } from './add-connection-drawer';
import { ConnectionCard } from './connection-card';

@Component({
  selector: 'pc-person-connections',
  imports: [CanWriteDirective, EmptyState, ConnectionCard, AddConnectionDrawer, Icon, LoadFailed, LoadingBlock],
  template: `
    <div class="flex flex-col gap-4">
      <!-- Header — the section title lives on the host page; this row only offers the add action -->
      <div class="flex items-center justify-end">
        <button *pcCanWrite type="button" class="btn btn-xs btn-primary gap-1.5" (click)="showAddDrawer.set(true)">
          <pc-icon name="plus" [size]="4"></pc-icon>
          Add connection
        </button>
      </div>

      <!-- Loading skeleton -->
      @if (isLoading()) {
        <pc-loading-block label="Loading the connections" [gated]="true" [count]="2" />
      } @else if (loadFailed()) {
        <pc-load-failed
          [compact]="true"
          message="We couldn’t load connections."
          [busy]="refetching()"
          (retry)="load()"
        />
      } @else if (loaded() && !(refetching() && connections().length === 0)) {
        <!-- Only decide empty-vs-list once a fetch has finished, so a sub-300ms
             load (which never trips the skeleton) can't flash the empty state. -->
        @if (connections().length === 0) {
          <pc-empty-state
            icon="users"
            [bordered]="false"
            title="No connections yet"
            hint="Add one to record who this person knows."
          />
        } @else {
          <div class="flex flex-col gap-2">
            @for (conn of connections(); track conn.id) {
              <pc-connection-card
                [connection]="conn"
                [currentPersonId]="personId()"
                (remove)="onRemove($event)"
              ></pc-connection-card>
            }
          </div>
        }
      }
    </div>

    <pc-add-connection-drawer
      [personId]="personId()"
      [isOpen]="showAddDrawer()"
      (closeDrawer)="showAddDrawer.set(false)"
      (saved)="onConnectionAdded()"
    ></pc-add-connection-drawer>
  `,
})
export class PersonConnections {
  readonly personId = input.required<string>();
  /** Null when the connections could not be loaded, so that no number is shown for them. */
  readonly countChange = output<number | null>();

  private readonly connectionsSvc = inject(ConnectionsService);
  private readonly alertSvc = inject(AlertService);
  private readonly dialogs = inject(ConfirmDialogService);

  private readonly _loading = createLoadingGate();
  protected readonly isLoading = this._loading.visible;
  protected readonly loaded = this._loading.loaded;
  protected readonly refetching = this._loading.active;
  protected readonly connections = signal<RouterOutputs['connections']['getForPerson']>([]);
  protected readonly loadFailed = signal(false);
  protected readonly showAddDrawer = signal(false);

  constructor() {
    // The person page is reused when the user moves to the next or previous person, so the list
    // follows `personId`. The previous person's rows are removed at once: they must not stay on
    // screen, with working Remove buttons, under another person's name.
    effect(() => {
      this.personId();
      untracked(() => {
        this.connections.set([]);
        this.loadFailed.set(false);
        this.showAddDrawer.set(false);
        void this.load();
      });
    });
  }

  protected async load() {
    const personId = this.personId();
    using _ = this._loading.begin();
    try {
      const result = await this.connectionsSvc.getForPerson(personId, { skipErrorHandler: true });
      // A slow answer for a person who is no longer the one shown.
      if (this.personId() !== personId) return;
      this.loadFailed.set(false);
      this.connections.set(result);
      this.countChange.emit(result.length);
    } catch (err) {
      console.error('Failed to load connections', err);
      if (this.personId() !== personId) return;
      this.loadFailed.set(true);
      this.countChange.emit(null);
    }
  }

  protected onConnectionAdded() {
    void this.load();
  }

  protected async onRemove(id: string) {
    const confirmed = await this.dialogs.confirm({
      title: 'Remove connection',
      message: 'Are you sure you want to remove this connection?',
      confirmText: 'Remove',
      variant: 'danger',
    });
    if (!confirmed) return;
    try {
      await this.connectionsSvc.remove(id);
      this.connections.update((list) => list.filter((c) => c.id !== id));
      this.countChange.emit(this.connections().length);
      this.alertSvc.showSuccess('Connection removed');
    } catch {
      this.alertSvc.showError('We couldn’t remove the connection. Try again.');
    }
  }
}
