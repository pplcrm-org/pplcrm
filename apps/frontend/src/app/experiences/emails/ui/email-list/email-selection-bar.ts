import { Component, computed, inject, input } from '@angular/core';
import type { IAuthUser } from '@common';
import { Icon } from '@uxcommon/components/icons/icon';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';

import { ALL_FOLDERS } from '../../../../../../../../libs/common/src/lib/emails';
import { AuthService } from '../../../../auth/auth-service';
import { injectAssignablePeople } from '../../services/assignable-people';
import { EmailSelectionStore } from '../../services/store/email-selection.store';
import { EmailStateStore } from '../../services/store/email-state.store';

/**
 * What can be done to the ticked emails. It takes the place of the folder name and the sort order
 * above the list, so ticking an email does not move the rows. The buttons drop their words where the
 * list is narrow; their names stay for screen readers and in the tooltips.
 */
@Component({
  selector: 'pc-email-selection-bar',
  imports: [Icon, Menu, MenuTrigger],
  host: { class: 'flex min-w-0 flex-1 items-center gap-1', role: 'group', 'aria-label': 'Selected emails' },
  template: `
    <span class="mr-auto truncate text-xs font-semibold tabular-nums" aria-live="polite">
      {{ selection.count() }} selected
    </span>
    @if (inTrash()) {
      <button
        type="button"
        class="btn btn-ghost btn-xs gap-1"
        title="Restore"
        aria-label="Restore"
        [disabled]="selection.busy()"
        (click)="selection.restore()"
      >
        <pc-icon name="restore-from-trash" [size]="4"></pc-icon><span class="hidden @[22rem]:inline">Restore</span>
      </button>
    } @else {
      <button
        type="button"
        class="btn btn-ghost btn-xs gap-1"
        title="Assign"
        aria-label="Assign"
        [pcMenuTrigger]="menu"
        [disabled]="selection.busy()"
      >
        <pc-icon name="user-plus" [size]="4"></pc-icon><span class="hidden @[22rem]:inline">Assign</span>
      </button>
      <ul pcMenu #menu="pcMenu" class="dropdown pc-dropdown-sheet menu bg-base-100 p-2 shadow sm:w-44 sm:rounded-box">
        @for (user of assignable(); track user.id) {
          <li>
            <button type="button" (click)="assign(user)">{{ isMe(user) ? 'Me' : user.first_name }}</button>
          </li>
        }
        <li><button type="button" (click)="assign(null)">Unassign</button></li>
      </ul>
      <button
        type="button"
        class="btn btn-ghost btn-xs gap-1"
        [title]="selection.allClosed() ? 'Reopen' : 'Mark as done'"
        [attr.aria-label]="selection.allClosed() ? 'Reopen' : 'Mark as done'"
        [disabled]="selection.busy()"
        (click)="selection.setStatus(selection.allClosed() ? 'open' : 'closed')"
      >
        <pc-icon name="check-circle" [size]="4"></pc-icon
        ><span class="hidden @[22rem]:inline">{{ selection.allClosed() ? 'Reopen' : 'Done' }}</span>
      </button>
    }
    <button
      type="button"
      class="btn btn-ghost btn-xs gap-1 text-error"
      [title]="inTrash() ? 'Delete forever' : 'Delete'"
      [attr.aria-label]="inTrash() ? 'Delete forever' : 'Delete'"
      [disabled]="selection.busy()"
      (click)="selection.delete()"
    >
      <pc-icon [name]="inTrash() ? 'trash-forever' : 'trash'" [size]="4"></pc-icon
      ><span class="hidden @[22rem]:inline">{{ inTrash() ? 'Delete forever' : 'Delete' }}</span>
    </button>
    <button
      type="button"
      class="btn btn-ghost btn-xs btn-circle"
      title="Clear selection"
      aria-label="Clear selection"
      (click)="selection.clear()"
    >
      <pc-icon name="x-mark" [size]="4"></pc-icon>
    </button>
  `,
})
export class EmailSelectionBar {
  private readonly auth = inject(AuthService);
  private readonly state = inject(EmailStateStore);

  protected readonly selection = inject(EmailSelectionStore);
  protected readonly inTrash = computed(() => this.state.activeFolderId() === ALL_FOLDERS.TRASH);

  /** Everyone in the workspace; the menu offers those who may be given an email. */
  public readonly users = input.required<IAuthUser[]>();
  protected readonly assignable = injectAssignablePeople(this.users);

  protected assign(user: IAuthUser | null): void {
    void this.selection.assign(
      user ? String(user.id) : null,
      user ? (this.isMe(user) ? 'you' : user.first_name) : 'nobody',
    );
  }

  protected isMe(user: IAuthUser): boolean {
    return String(user.id) === String(this.auth.getUser()?.id ?? '');
  }
}
