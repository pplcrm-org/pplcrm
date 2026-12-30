import { Component, computed, input, output } from '@angular/core';
import { RouterModule } from '@angular/router';
import { Icon } from '@uxcommon/components/icons/icon';
import { StatusBadge } from '@uxcommon/components/status-badge/status-badge';
import { UserAvatarComponent } from '@uxcommon/components/user-avatar/user-avatar';
import { CanWriteDirective } from '@uxcommon/write-access';
import { RELATION_TYPE_LABELS } from '../../../../../../../libs/common/src';

type ConnectionRow = {
  id: string;
  from_person_id: string;
  to_person_id: string;
  relation_type: string;
  custom_label: string | null;
  is_mutual: boolean;
  notes: string | null;
  from_first_name: string | null;
  from_last_name: string | null;
  to_first_name: string | null;
  to_last_name: string | null;
  created_at: Date | string;
  /** They are spouses, and the CRM has them in two households. */
  spouse_elsewhere?: boolean;
};

@Component({
  selector: 'pc-connection-card',
  imports: [CanWriteDirective, RouterModule, Icon, StatusBadge, UserAvatarComponent],
  template: `
    <div class="flex items-center gap-3 p-3 rounded-xl border border-line hover:bg-base-50 transition-colors group">
      <pc-user-avatar [name]="otherName()" [size]="9" aria-hidden="true" />

      <!-- Info -->
      <div class="flex-1 min-w-0">
        <a
          [routerLink]="['/people', otherPerson().id]"
          class="font-semibold text-sm hover:text-primary transition-colors block truncate"
        >
          {{ otherName() }}
        </a>
        <div class="flex items-center gap-2 mt-0.5 flex-wrap">
          <span class="text-xs text-faint">{{ directionLabel() }}</span>
          <pc-status-badge type="neutral">{{ relationLabel() }}</pc-status-badge>
          @if (connection().notes) {
            <span class="min-w-0 text-xs text-muted truncate">{{ connection().notes }}</span>
          }
        </div>
        @if (connection().spouse_elsewhere) {
          <p class="mt-1 text-xs text-muted">
            In another household. If they live together, edit one of them and choose the same household.
          </p>
        }
      </div>

      <!-- Remove -->
      <button
        *pcCanWrite
        type="button"
        class="btn btn-ghost btn-xs btn-circle tooltip tooltip-left text-base-content/70 hover:text-error"
        aria-label="Remove connection"
        (click)="remove.emit(connection().id)"
        data-tip="Remove connection"
        i18n-data-tip
      >
        <pc-icon name="x-mark" [size]="3"></pc-icon>
      </button>
    </div>
  `,
})
export class ConnectionCard {
  readonly connection = input.required<ConnectionRow>();
  readonly currentPersonId = input.required<string>();
  readonly remove = output<string>();

  protected readonly otherPerson = computed(() => {
    const c = this.connection();
    const isFrom = String(c.from_person_id) === String(this.currentPersonId());
    return {
      id: isFrom ? String(c.to_person_id) : String(c.from_person_id),
      first_name: isFrom ? c.to_first_name : c.from_first_name,
      last_name: isFrom ? c.to_last_name : c.from_last_name,
    };
  });

  protected readonly directionLabel = computed(() => {
    const c = this.connection();
    if (c.is_mutual) return '↔';
    return String(c.from_person_id) === String(this.currentPersonId()) ? '→' : '←';
  });

  protected readonly otherName = computed(() => {
    const p = this.otherPerson();
    return `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim() || 'No name';
  });

  protected readonly relationLabel = computed(() => {
    const c = this.connection();
    if (c.relation_type === 'custom' && c.custom_label) return c.custom_label;
    return RELATION_TYPE_LABELS[c.relation_type as keyof typeof RELATION_TYPE_LABELS] ?? c.relation_type;
  });
}
