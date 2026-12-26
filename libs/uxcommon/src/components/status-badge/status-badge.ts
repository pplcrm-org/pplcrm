import { Component, computed, input } from '@angular/core';

export type PcStatusType = 'success' | 'warning' | 'error' | 'info' | 'neutral' | 'ghost';
export type PcStatusSize = 'xs' | 'sm' | 'md' | 'lg';

const TYPE_CLASSES: Record<PcStatusType, string> = {
  success: 'badge-success',
  warning: 'badge-warning',
  error: 'badge-error',
  info: 'badge-info',
  neutral: 'badge-neutral',
  ghost: 'badge-ghost',
};

const SIZE_CLASSES: Record<PcStatusSize, string> = {
  xs: 'badge-xs',
  sm: 'badge-sm',
  md: 'badge-md',
  lg: 'badge-lg',
};

/** The classes of a status badge, for a grid cell written as HTML text, where no component can be used. */
export function statusBadgeClass(type: PcStatusType, size: PcStatusSize = 'xs'): string {
  return `badge whitespace-nowrap font-semibold ${SIZE_CLASSES[size]} ${TYPE_CLASSES[type]}`;
}

@Component({
  selector: 'pc-status-badge',
  template: `
    <span [class]="badgeClass()">
      <ng-content></ng-content>
    </span>
  `,
})
export class StatusBadge {
  public type = input<PcStatusType>('ghost');
  public size = input<PcStatusSize>('xs');

  protected badgeClass = computed(() => statusBadgeClass(this.type(), this.size()));
}
