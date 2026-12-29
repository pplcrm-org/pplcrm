import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';

import type { NavGroup, NavLink } from './site-nav';

/**
 * A menu of page links in the header. The `lg` row also carries Compare, Pricing and both sign-in
 * buttons, so the feature pages stand behind one word.
 */
@Component({
  selector: 'pc-nav-menu',
  imports: [Menu, MenuTrigger, RouterLink],
  template: `
    <button
      type="button"
      class="flex cursor-pointer items-center gap-1 text-[13.5px] font-medium text-base-content hover:text-primary"
      [pcMenuTrigger]="menu"
    >
      <span>{{ label() }}</span>
      <svg
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    <div pcMenu #menu="pcMenu" class="dropdown pc-overlay mt-2 w-[460px] rounded-box p-2">
      <div class="grid grid-cols-2 gap-1">
        @for (group of groups(); track group.label) {
          <div>
            <p class="px-3 pb-1 pt-2 text-[12px] font-semibold text-base-content/70">{{ group.label }}</p>
            <ul class="menu w-full p-0">
              @for (item of group.items; track item.path) {
                <li>
                  <a [routerLink]="item.path" class="text-[13.5px]">{{ item.label }}</a>
                </li>
              }
            </ul>
          </div>
        }
      </div>
      <ul class="menu mt-2 w-full border-t border-line p-0 pt-2">
        @for (item of items(); track item.path) {
          <li>
            <a [routerLink]="item.path" class="text-[13.5px]">{{ item.label }}</a>
          </li>
        }
      </ul>
    </div>
  `,
})
export class NavMenu {
  public readonly label = input.required<string>();
  /** Links under headings, in two columns above the plain links. */
  public readonly groups = input.required<readonly NavGroup[]>();
  public readonly items = input.required<readonly NavLink[]>();
}
