import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { AuthHint } from './auth-hint';
import { NavMenu } from './nav-menu';
import { ALL_FEATURES, DASHBOARD_URL, FEATURE_NAV, LOGIN_URL, PRIMARY_NAV, SIGNUP_URL } from './site-nav';
import { SiteIcon } from './site-icon';
import { SiteLogo } from './site-logo';

type HeaderVariant = 'over-hero' | 'solid';

/**
 * Site header. Two looks from one component, both with dark text now that the
 * home hero is light:
 *  - `over-hero`  frosted, borderless bar that lets the hero's tint show
 *                 through, so the header reads as part of the hero (Home)
 *  - `solid`      white bar with a hairline border (FAQ, pricing, stubs)
 * Below `md` the nav collapses behind a hamburger toggle.
 */
@Component({
  selector: 'pc-site-header',
  imports: [RouterLink, SiteLogo, SiteIcon, NavMenu],
  template: `
    <header [class]="barClass()">
      <div class="site-wrap flex items-center justify-between gap-4 px-5 py-3.5 sm:px-8">
        <a routerLink="/" class="flex items-center" aria-label="pplCRM home" (click)="open.set(false)">
          <pc-site-logo />
        </a>

        <!-- Desktop nav -->
        <nav class="hidden items-center gap-5 text-[13.5px] font-medium lg:flex xl:gap-6">
          <pc-nav-menu label="Features" [groups]="featureGroups" [items]="[allFeatures]" />
          @for (link of nav; track link.path) {
            <a [routerLink]="link.path" class="text-base-content hover:text-primary">{{ link.label }}</a>
          }
          @if (signedIn()) {
            <a [href]="dashboardUrl" class="btn btn-primary btn-sm rounded-field font-semibold">Dashboard</a>
          } @else {
            <a [href]="loginUrl" class="btn btn-outline btn-sm rounded-field">Log in</a>
            <a [href]="signupUrl()" class="btn btn-primary btn-sm rounded-field font-semibold">Start free</a>
          }
        </nav>

        <!-- Mobile toggle -->
        <button
          type="button"
          class="btn btn-square btn-ghost btn-sm lg:hidden"
          [attr.aria-expanded]="open()"
          aria-label="Toggle menu"
          (click)="open.set(!open())"
        >
          @if (open()) {
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M6 6l12 12M18 6L6 18" stroke-linecap="round" />
            </svg>
          } @else {
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M4 7h16M4 12h16M4 17h16" stroke-linecap="round" />
            </svg>
          }
        </button>
      </div>

      <!-- Mobile menu -->
      @if (open()) {
        <nav
          class="max-h-[calc(100dvh-4rem)] overflow-y-auto border-t border-line bg-base-100 text-base-content lg:hidden"
        >
          <div class="px-5 pt-4">
            <!-- The three pages most visitors want, where a thumb finds them first. -->
            <div class="grid grid-cols-3 gap-2">
              @for (link of quickLinks; track link.path) {
                <a
                  [routerLink]="link.path"
                  class="rounded-lg bg-mist px-2 py-2.5 text-center text-sm font-semibold text-night"
                  (click)="open.set(false)"
                  >{{ link.label }}</a
                >
              }
            </div>
            <!-- No accordion: one column with every feature in view, so nothing hides behind another tap. -->
            @for (group of featureGroups; track group.label) {
              <div class="mt-4 border-t border-line pt-3">
                <p class="eyebrow">{{ group.label }}</p>
                @for (item of group.items; track item.path) {
                  <a
                    [routerLink]="item.path"
                    class="flex items-center gap-3 py-2 text-[15px] font-medium hover:text-primary"
                    (click)="open.set(false)"
                  >
                    @if (item.icon; as icon) {
                      <pc-site-icon class="flex-none text-primary" [name]="icon" [size]="20" />
                    }
                    {{ item.label }}
                  </a>
                }
              </div>
            }
          </div>
          <!-- Stays in view while the list scrolls. -->
          <div
            class="sticky bottom-0 mt-3 grid auto-cols-fr grid-flow-col gap-2 border-t border-line bg-base-100 px-5 py-3"
          >
            @if (signedIn()) {
              <a [href]="dashboardUrl" class="btn btn-primary rounded-field font-semibold">Dashboard</a>
            } @else {
              <a [href]="loginUrl" class="btn btn-outline rounded-field">Log in</a>
              <a [href]="signupUrl()" class="btn btn-primary rounded-field font-semibold">Start free</a>
            }
          </div>
        </nav>
      }
    </header>
  `,
})
export class SiteHeader {
  public readonly variant = input<HeaderVariant>('solid');

  private readonly auth = inject(AuthHint);

  protected readonly nav = PRIMARY_NAV;
  protected readonly featureGroups = FEATURE_NAV;
  protected readonly allFeatures = ALL_FEATURES;
  /** The top of the phone menu. The feature pages follow in their groups. */
  protected readonly quickLinks = [...PRIMARY_NAV].reverse().concat(ALL_FEATURES);
  protected readonly loginUrl = LOGIN_URL;
  public readonly signupUrl = input(SIGNUP_URL);
  protected readonly dashboardUrl = DASHBOARD_URL;
  protected readonly signedIn = this.auth.signedIn;
  protected readonly open = signal(false);

  /**
   * Over the hero the bar rides the hero canvas and fades its frosted backing in on scroll
   * (the `.hero-bar` rule in styles.css); everywhere else it is a white bar with a hairline
   * rule. An open mobile menu forces the backing on regardless, so the panel and the bar it
   * hangs from read as one opaque surface.
   */
  protected readonly barClass = computed<string>(() => {
    if (this.variant() !== 'over-hero') return 'sticky top-0 z-50 border-b border-line bg-base-100/90 backdrop-blur-md';
    return this.open() ? 'sticky top-0 z-50 bg-base-100' : 'sticky top-0 z-50 hero-bar';
  });
}
