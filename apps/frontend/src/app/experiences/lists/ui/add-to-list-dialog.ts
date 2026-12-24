import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  type OnInit,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { getUserErrorMessage } from '@frontend/services/api/user-message';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { ModalShell } from '@uxcommon/components/modal-shell/modal-shell';
import { createRequestGuard } from '@uxcommon/request-guard';

import { MAX_PAGE_SIZE } from '../../../../../../../libs/common/src';
import { type ListObject, memberCountText } from '../services/list-member-actions';
import { ListsService } from '../services/lists-service';

/** The longest name the server takes. */
const MAX_LIST_NAME = 100;
/** The value of the "New list" choice. List ids are numbers, so none can be equal to it. */
const NEW_LIST = 'new';

interface StaticList {
  id: string;
  name: string;
  size: number;
}

/**
 * Put the selected people or households on a static list, or on a new one. Smart lists are not
 * offered: they pick their own members.
 */
@Component({
  selector: 'pc-add-to-list-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalShell],
  template: `
    <pc-modal-shell
      [open]="true"
      [dismissible]="!saving()"
      (closed)="cancel()"
      [title]="'Add ' + countText() + ' to a list'"
      icon="queue-list"
    >
      @if (loading()) {
        <p class="flex items-center gap-2 text-xs text-base-content/60" role="status">
          <span class="loading loading-spinner loading-xs"></span>
          Loading your lists…
        </p>
      } @else {
        <form id="add-to-list-form" class="space-y-4" (submit)="$event.preventDefault(); save()">
          @if (lists().length) {
            <div>
              <label for="add-to-list-choice" class="text-xs font-medium">List</label>
              <select
                id="add-to-list-choice"
                class="select select-bordered select-sm mt-1.5 w-full"
                aria-describedby="add-to-list-help"
                (change)="choice.set($any($event.target).value)"
              >
                <option value="" disabled [selected]="choice() === ''">Choose a list</option>
                @for (list of lists(); track list.id) {
                  <option [value]="list.id" [selected]="choice() === list.id">
                    {{ list.name }} ({{ list.size.toLocaleString() }})
                  </option>
                }
                <option [value]="newList" [selected]="choice() === newList">New list…</option>
              </select>
              <p id="add-to-list-help" class="mt-1.5 text-xs text-base-content/60">
                Only static lists are shown. Smart lists pick their own members.
              </p>
            </div>
          }
          @if (choice() === newList) {
            <div>
              <label for="add-to-list-name" class="text-xs font-medium">Name of the new list</label>
              <input
                id="add-to-list-name"
                type="text"
                autocomplete="off"
                class="input input-bordered input-sm mt-1.5 w-full"
                [attr.maxlength]="maxName"
                [value]="name()"
                (input)="name.set($any($event.target).value)"
              />
              @if (!lists().length) {
                <p class="mt-1.5 text-xs text-base-content/60">You have no static list of {{ object() }} yet.</p>
              }
            </div>
          }
        </form>
      }

      <div pc-modal-footer class="flex gap-2">
        <button type="button" class="btn btn-outline btn-accent" [disabled]="saving()" (click)="cancel()">
          Cancel
        </button>
        <button
          type="submit"
          form="add-to-list-form"
          class="btn btn-primary"
          [disabled]="saving() || !ready()"
          [title]="ready() ? '' : notReadyReason()"
        >
          @if (saving()) {
            <span class="loading loading-spinner loading-sm"></span>
          }
          {{ choice() === newList ? 'Create list' : 'Add to list' }}
        </button>
      </div>
    </pc-modal-shell>
  `,
})
export class AddToListDialog implements OnInit {
  private readonly alerts = inject(AlertService);
  private readonly listsSvc = inject(ListsService);

  public readonly ids = input.required<string[]>();
  public readonly object = input.required<ListObject>();

  /** The dialog is done: true when the records are on a list now. */
  public readonly done = output<boolean>();

  protected readonly choice = signal('');
  protected readonly lists = signal<StaticList[]>([]);
  protected readonly loading = signal(true);
  protected readonly maxName = MAX_LIST_NAME;
  protected readonly name = signal('');
  protected readonly newList = NEW_LIST;
  protected readonly saving = signal(false);

  protected readonly countText = computed(() => memberCountText(this.object(), this.ids().length));
  protected readonly notReadyReason = computed(() =>
    this.choice() === NEW_LIST ? 'Enter a name for the new list' : 'Choose a list',
  );
  protected readonly ready = computed(
    () => !this.loading() && (this.choice() === NEW_LIST ? this.name().trim() !== '' : this.choice() !== ''),
  );

  /** A dialog that is gone cannot tell the page anything: emitting then throws. */
  private readonly guard = createRequestGuard(inject(DestroyRef));

  public ngOnInit(): void {
    void this.loadLists();
  }

  /** Also called when the dialog is closed with Escape. While saving, `save` reports the end. */
  protected cancel(): void {
    if (!this.saving()) this.done.emit(false);
  }

  protected save(): void {
    if (this.saving() || !this.ready()) return;
    void this.addToChosenList();
  }

  private async addToChosenList(): Promise<void> {
    const isOnPage = this.guard.begin();
    this.saving.set(true);
    let added = false;
    try {
      this.alerts.showSuccess(this.choice() === NEW_LIST ? await this.createList() : await this.extendList());
      this.listsSvc.triggerRefresh();
      added = true;
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'Could not change the list. Please try again.'));
    } finally {
      this.saving.set(false);
    }
    if (added && isOnPage()) this.done.emit(true);
  }

  private async createList(): Promise<string> {
    const name = this.name().trim();
    await this.listsSvc.add({ name, object: this.object(), is_dynamic: false, member_ids: this.ids() });
    return `Created “${name}” with ${this.countText()}.`;
  }

  /** Says how many were on the list already, so the numbers add up to the selection. */
  private async extendList(): Promise<string> {
    const list_id = this.choice();
    const name = this.lists().find((list) => list.id === list_id)?.name ?? 'the list';
    const { added, already } = await this.listsSvc.addMembers({ list_id, member_ids: this.ids() });
    const were = `${memberCountText(this.object(), already)} ${already === 1 ? 'was' : 'were'} already on`;
    if (added === 0 && already > 0) return `${were} “${name}”.`;
    const rest = already > 0 ? ` ${were} it.` : '';
    return `Added ${memberCountText(this.object(), added)} to “${name}”.${rest}`;
  }

  private async loadLists(): Promise<void> {
    const isOnPage = this.guard.begin();
    try {
      const { rows } = await this.listsSvc.getAll(
        { startRow: 0, endRow: MAX_PAGE_SIZE, sortModel: [{ colId: 'name', sort: 'asc' }] },
        { skipErrorHandler: true },
      );
      if (!isOnPage()) return;
      this.lists.set(
        rows
          .filter((row) => row['is_dynamic'] !== true && row['object'] === this.object())
          .map((row) => ({
            id: String(row['id']),
            name: String(row['name'] ?? ''),
            size: Number(row['list_size'] ?? 0),
          })),
      );
      if (this.lists().length === 0) this.choice.set(NEW_LIST);
      this.loading.set(false);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'Could not load your lists. Please try again.'));
      if (isOnPage()) this.done.emit(false);
    }
  }
}
