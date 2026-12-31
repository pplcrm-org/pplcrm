import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { PLANS_BY_KEY } from '@common';
import type { OrgMode } from '@common';

/**
 * The dark band at the top of a page, with the drawing of connected people behind it. With a
 * signup address it also shows the buttons. Anything inside the element comes below the copy:
 * the product screenshot, or a link marked `heroNote` right under the summary.
 */
@Component({
  selector: 'pc-network-hero',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    <section
      class="network-hero px-5 text-center sm:px-8"
      [class.compact]="!signupUrl()"
      [class.short]="short() || slim()"
      [class.slim]="slim()"
    >
      <div class="hero-copy mx-auto max-w-[850px]">
        <input
          class="motion-toggle"
          type="checkbox"
          aria-label="Pause background animation"
          title="Pause or resume animation"
        />
        <h1 class="mx-auto text-balance font-bold">{{ heading() }}</h1>
        <p
          class="hero-summary mx-auto mt-4 max-w-[630px] text-pretty text-[17.5px] leading-relaxed text-base-content/80"
        >
          {{ summary() }}
        </p>
        @if (signupUrl(); as url) {
          <p class="mt-4 text-sm font-semibold">Free for up to {{ freeContacts }} contacts · Canadian hosting</p>
          <div class="mt-6 flex flex-wrap justify-center gap-3">
            <a [href]="url" [attr.data-audience]="audience()" class="btn btn-primary rounded-field px-5"
              >Get started for free</a
            >
            <a [routerLink]="[]" fragment="features" class="btn btn-outline rounded-field px-5">See features</a>
          </div>
          <p class="mt-3 text-sm text-base-content/75">
            No credit card required.
            <a routerLink="/docs/beta-approval" class="underline">Beta signups are reviewed.</a>
          </p>
        }
        <ng-content select="[heroNote]" />
      </div>
      <ng-content />
    </section>
  `,
  styleUrl: './network-hero.css',
})
export class NetworkHero {
  protected readonly freeContacts = PLANS_BY_KEY.free.contacts?.toLocaleString('en-US');
  public readonly heading = input.required<string>();
  public readonly summary = input.required<string>();
  public readonly signupUrl = input<string>();
  /** A lower band with a smaller headline, for a page whose first task is below it. */
  public readonly short = input(false);
  /** The lowest band, without the drawing on small screens, for a page that starts with its numbers. */
  public readonly slim = input(false);
  public readonly audience = input<OrgMode | null>(null);
}
