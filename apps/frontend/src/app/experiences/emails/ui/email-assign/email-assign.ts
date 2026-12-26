import { Component, effect, inject, input, signal } from '@angular/core';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Icon } from '@uxcommon/components/icons/icon';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';
import { CanWriteDirective, ReadOnlyDirective } from '@uxcommon/write-access';

import type { IAuthUser } from '../../../../../../../../libs/common/src';
import { EmailType } from '../../../../../../../../libs/common/src/lib/models';
import { AuthService } from '../../../../auth/auth-service';
import { getUserErrorMessage } from '../../../../services/api/user-message';
import { UserService } from '../../../../services/user.service';
import { injectAssignablePeople } from '../../services/assignable-people';
import { EmailsStore } from '../../services/store/emailstore';

@Component({
  selector: 'pc-email-assign',
  imports: [ReadOnlyDirective, CanWriteDirective, Icon, Menu, MenuTrigger],
  template: `<div class="flex items-center gap-2 mt-1">
    <span i18n class="text-xs text-base-content/70">Owner:</span>
    <span *pcReadOnly class="badge badge-sm badge-info badge-outline text-xs">{{ getUserName(assignedTo()) }}</span>
    <button
      *pcCanWrite
      type="button"
      class="badge badge-sm text-xs badge-info badge-outline cursor-pointer"
      [pcMenuTrigger]="menu"
    >
      <span>{{ getUserName(assignedTo()) }}</span>
      <span><pc-icon name="chevron-down" [size]="4"></pc-icon></span>
    </button>

    <ul pcMenu #menu="pcMenu" class="dropdown pc-dropdown-sheet menu bg-base-100 sm:rounded-box sm:w-44 p-2 shadow">
      @for (user of assignable(); track user.id) {
        <li>
          <button type="button" (click)="assign(user.id)">{{ isMe(user.id) ? 'Me' : user.first_name }}</button>
        </li>
      }
      @if (assignedTo()) {
        <li><button i18n type="button" (click)="assign(null)">Unassign</button></li>
      }
    </ul>
  </div>`,
})
export class EmailAssign {
  private alertSvc = inject(AlertService);
  private auth = inject(AuthService);
  private store = inject(EmailsStore);
  private userService = inject(UserService);

  protected assignedTo = signal<string | null>(null);

  public email = input.required<EmailType | null>();
  public users = signal<IAuthUser[]>([]);

  /** Who may be given this email. `users` keeps everyone, to name an owner from before the rule. */
  protected readonly assignable = injectAssignablePeople(this.users);

  constructor() {
    void this.userService.getUsers().then((u) => this.users.set(u));
    // Can't use computed because assignedTo is settable
    effect(() => {
      this.assignedTo.set(this.email()?.assigned_to || null);
    });
  }

  public async assign(userId: string | number | null) {
    const email = this.email();
    if (!email) return;

    const normalizedUserId = userId != null ? String(userId) : null;
    const assigneeName = normalizedUserId
      ? (this.users().find((u) => String(u.id) === normalizedUserId)?.first_name ?? null)
      : null;

    try {
      await this.store.assignEmailToUser(email.id, normalizedUserId, assigneeName);
      // The user may have opened another email meanwhile; this control now shows that one's owner.
      if (this.email()?.id === email.id) this.assignedTo.set(normalizedUserId);
    } catch (err) {
      this.alertSvc.showError(getUserErrorMessage(err, 'The email was not assigned. Please try again.'));
      if (this.email()?.id === email.id) this.assignedTo.set(email.assigned_to || null);
    }
  }

  public getUserName(id: string | null = null) {
    if (!id) return 'Unassigned';
    if (this.isMe(id)) return 'Me';
    return this.users().find((u) => String(u.id) === String(id))?.first_name || 'Unknown';
  }

  /** The current user sees themselves as "Me" — the activity log still records the real name. */
  public isMe(id: string | number | null | undefined) {
    const currentId = this.auth.getUser()?.id;
    return id != null && currentId != null && String(id) === String(currentId);
  }
}
