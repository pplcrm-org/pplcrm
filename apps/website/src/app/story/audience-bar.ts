import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { OrgMode } from '@common';

import { AUDIENCE_NAV } from '../ui/site-nav';

/** Links to the page of each kind of organization, below the site header. */
@Component({
  selector: 'pc-audience-bar',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    <nav aria-label="Choose your organization" class="audience-bar px-4 py-2">
      <div class="mx-auto grid w-full max-w-[25rem] grid-cols-2 gap-1 sm:flex sm:w-fit sm:max-w-none">
        @for (item of audiences; track item.id) {
          <a
            [routerLink]="item.path"
            [scroll]="inPlace() ? 'manual' : undefined"
            [attr.data-audience]="item.id"
            [attr.aria-current]="current() === item.id ? 'page' : null"
            class="rounded-lg px-1 py-2.5 text-center text-sm font-semibold sm:px-4"
            >{{ item.label }}</a
          >
        }
      </div>
    </nav>
  `,
  styles: `
    .audience-bar {
      background: #1d466b;
    }
    .audience-bar a {
      color: #fff;
    }
    .audience-bar a:hover {
      background: #2a5a85;
    }
    .audience-bar a[aria-current='page'] {
      background: var(--audience-accent);
      color: #021223;
    }
    .audience-bar a:focus-visible {
      outline: 2px solid #fff;
      outline-offset: 2px;
    }
    @media (max-width: 639px) {
      .audience-bar a {
        align-content: center;
        min-height: 44px;
      }
    }
    @media (max-width: 359px) {
      .audience-bar a {
        font-size: 0.78rem;
      }
    }
  `,
})
export class AudienceBar {
  public readonly current = input<OrgMode | null>(null);
  /** Set on the pages the links switch between, which change in place: they stay where they are scrolled to. */
  public readonly inPlace = input(false);

  protected readonly audiences = AUDIENCE_NAV;
}
