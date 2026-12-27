import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Menu, MenuTrigger } from '@uxcommon/directives/menu.directive';

/**
 * A menu of page links in the header. The `lg` row also carries Compare, Pricing and both sign-in
 * buttons, so the feature pages and the audience pages each stand behind one word.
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
    <ul pcMenu #menu="pcMenu" class="dropdown menu mt-2 w-56 rounded-box border border-line bg-base-100 p-2 shadow-lg">
      @for (item of items(); track item.path) {
        <li>
          <a [routerLink]="item.path" class="text-[13.5px]">{{ item.label }}</a>
        </li>
      }
    </ul>
  `,
})
export class NavMenu {
  public readonly label = input.required<string>();
  public readonly items = input.required<readonly { path: string; label: string }[]>();
}
