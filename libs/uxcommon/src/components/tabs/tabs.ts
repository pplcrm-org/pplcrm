import { Component, computed, input, model } from '@angular/core';
import { type IsActiveMatchOptions, RouterLink, RouterLinkActive } from '@angular/router';

import { formatNumber } from '../../number-text';

export interface PcTabOption {
  id: string;
  label: string;
  badge?: string | number;
  disabled?: boolean;
  /**
   * Hover explanation. On a disabled tab it renders as the DaisyUI tooltip naming the unmet
   * condition; on an enabled one it is a native title — say what a badge counts when the bare
   * number would read as something else.
   */
  tooltip?: string;
  /** When set, the pill renders as a router link (page-level tabs that navigate) instead of a stateful button. */
  route?: string;
  /** Match the route exactly for the active state (default false). */
  exact?: boolean;
  /**
   * A live surface: a pulsing live-accent dot precedes the label and the active state uses
   * the `live` token instead of primary, so the tab is tellable at a glance from ordinary
   * ones. The dot and badge only render while `badge` is set — hide both by omitting it.
   */
  live?: boolean;
}

/** Which of the two house tab looks a bar renders in. */
export type PcTabVariant = 'pill' | 'underline';

// On a phone a long row of tabs stays on one line and scrolls sideways.
const PHONE_ROW = 'max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:overflow-y-hidden max-sm:[scrollbar-width:none]';
const PILL_ROW = `flex flex-wrap gap-1 ${PHONE_ROW}`;
const PILL_BASE =
  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap h-8 rounded-lg px-3 text-xs font-medium transition-colors';
const PILL_ACTIVE = 'bg-primary/10 text-primary';
const PILL_INACTIVE = 'text-base-content/70';
const PILL_BADGE_ACTIVE = 'text-2xs font-medium tabular-nums';
const PILL_BADGE_INACTIVE = 'text-2xs font-medium tabular-nums text-base-content/60';

const UNDERLINE_ROW = `flex flex-wrap items-center gap-x-5 border-b border-line ${PHONE_ROW}`;
// The base carries no border/text color: those come from the state classes below, because two
// competing color utilities on one element resolve by stylesheet order, not by class order.
const UNDERLINE_BASE =
  '-mb-px flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 max-sm:mb-0 bg-transparent px-0.5 py-2 text-xs transition-colors';
const UNDERLINE_ACTIVE = 'border-primary font-semibold text-base-content';
const UNDERLINE_INACTIVE = 'border-transparent font-medium text-base-content/70 hover:text-base-content';
const UNDERLINE_BADGE = 'text-2xs font-medium tabular-nums text-base-content/60';

/**
 * The house tab bar (design §4) in its two looks, with count badges ("numbers before
 * clicks", §1). Stateful tabs bind `[(activeTab)]`; tabs that navigate set `route` on the
 * option instead.
 *
 * - `variant="underline"` (the grain-tabs look) is for **surface switching** — the tabs that
 *   swap which dataset or page you are looking at (People / Households / Companies,
 *   Forms / Responses, Requests / Routes).
 * - `variant="pill"` (the default) is for tabs **within** one record or view — the person
 *   view's sections, a status filter row over a list.
 */
@Component({
  selector: 'pc-tab-bar',
  imports: [RouterLink, RouterLinkActive],
  host: { class: 'block' },
  template: `
    <div [attr.role]="hasLinks() ? 'group' : 'tablist'" [class]="rowClass()" [attr.aria-label]="label() || null">
      @for (tab of tabs(); track tab.id) {
        @if (tab.route) {
          <!-- A link that opens another page, not a tab over content on this one. -->
          <a
            [routerLink]="tab.route"
            [routerLinkActive]="activeLinkClass()"
            ariaCurrentWhenActive="page"
            [routerLinkActiveOptions]="tab.exact ? samePage : { exact: false }"
            [class]="linkClass()"
            [attr.title]="tab.tooltip || null"
          >
            <span>{{ tab.label }}</span>
            @if (tab.badge !== undefined && tab.badge !== null) {
              <span [class]="badgeClass(false)">{{ badgeText(tab.badge) }}</span>
            }
          </a>
        } @else {
          <button
            type="button"
            role="tab"
            [attr.aria-selected]="activeTab() === tab.id"
            [attr.aria-disabled]="tab.disabled || null"
            [class]="tabClass(tab)"
            [class.tooltip]="tab.disabled && tab.tooltip"
            [attr.data-tip]="tab.disabled && tab.tooltip ? tab.tooltip : null"
            [attr.title]="!tab.disabled && tab.tooltip ? tab.tooltip : null"
            (click)="!tab.disabled && selectTab(tab.id)"
          >
            @if (tab.live && tab.badge !== undefined && tab.badge !== null) {
              <span class="inline-block h-[7px] w-[7px] animate-pulse rounded-full bg-live" aria-hidden="true"></span>
            }
            <span>{{ tab.label }}</span>
            @if (tab.badge !== undefined && tab.badge !== null) {
              <span [class]="badgeClass(activeTab() === tab.id, tab.live === true)">{{ badgeText(tab.badge) }}</span>
            }
          </button>
        }
      }
    </div>
  `,
})
export class TabBar {
  public tabs = input.required<PcTabOption[]>();
  public activeTab = model<string>('');
  public variant = input<PcTabVariant>('pill');
  /** Accessible name for the row (what this row switches between). */
  public label = input<string>('');

  /** The same page, whatever filters its address carries: a filtered list is still the list. */
  protected readonly samePage: IsActiveMatchOptions = {
    paths: 'exact',
    queryParams: 'ignored',
    fragment: 'ignored',
    matrixParams: 'ignored',
  };

  protected readonly hasLinks = computed(() => this.tabs().some((tab) => !!tab.route));

  protected readonly rowClass = computed(() => (this.variant() === 'underline' ? UNDERLINE_ROW : PILL_ROW));

  /** Classes routerLinkActive adds on the matching route; `!` so they beat the base state. */
  protected readonly activeLinkClass = computed(() =>
    this.variant() === 'underline'
      ? '!border-primary !font-semibold !text-base-content'
      : '!bg-primary/10 !text-primary',
  );

  protected readonly linkClass = computed(() =>
    this.variant() === 'underline'
      ? `${UNDERLINE_BASE} ${UNDERLINE_INACTIVE} cursor-pointer`
      : `${PILL_BASE} ${PILL_INACTIVE} cursor-pointer hover:bg-base-content/5`,
  );

  protected badgeText(badge: string | number): string {
    return typeof badge === 'number' ? formatNumber(badge) : badge;
  }

  protected badgeClass(active: boolean, live = false): string {
    if (live) return 'rounded-full bg-live/15 px-1.5 text-xs font-semibold tabular-nums text-live';
    if (this.variant() === 'underline') return UNDERLINE_BADGE;
    return active ? PILL_BADGE_ACTIVE : PILL_BADGE_INACTIVE;
  }

  protected selectTab(id: string): void {
    this.activeTab.set(id);
  }

  protected tabClass(tab: PcTabOption): string {
    const active = this.activeTab() === tab.id;
    const cursor = tab.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer';
    if (this.variant() === 'underline') {
      const activeClass = tab.live ? 'border-live font-semibold text-live' : UNDERLINE_ACTIVE;
      const inactiveClass = tab.live ? 'border-transparent text-base-content/70 hover:text-live' : UNDERLINE_INACTIVE;
      return `${UNDERLINE_BASE} ${active ? activeClass : inactiveClass} ${cursor}`;
    }
    const hover = !tab.disabled && !active ? 'hover:bg-base-content/5' : '';
    return `${PILL_BASE} ${active ? PILL_ACTIVE : PILL_INACTIVE} ${cursor} ${hover}`;
  }
}

/** The sections of a record: an underlined tab row with the content of the open section directly under it. */
@Component({
  selector: 'pc-tabs',
  imports: [TabBar],
  host: { class: 'flex flex-grow flex-col gap-5' },
  template: `
    <pc-tab-bar [tabs]="tabs()" [(activeTab)]="activeTab" [variant]="variant()" />
    <div>
      <ng-content></ng-content>
    </div>
  `,
})
export class Tabs {
  public tabs = input.required<PcTabOption[]>();
  public activeTab = model.required<string>();
  public variant = input<PcTabVariant>('underline');
}

@Component({
  selector: 'pc-tab-panel',
  template: `
    @if (isActive()) {
      <div class="space-y-4">
        <ng-content></ng-content>
      </div>
    }
  `,
})
export class TabPanel {
  public id = input.required<string>();
  public activeTab = input.required<string>();

  protected isActive = computed(() => this.activeTab() === this.id());
}
