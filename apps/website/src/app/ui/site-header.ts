import { Component, computed, inject, input, signal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { AudienceMenu } from './audience-menu';
import { AuthHint } from './auth-hint';
import { FeatureMenu } from './feature-menu';
import { AUDIENCE_NAV, DASHBOARD_URL, FEATURE_NAV, LOGIN_URL, PRIMARY_NAV, SIGNUP_URL } from './site-nav';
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
  imports: [RouterLink, SiteLogo, AudienceMenu, FeatureMenu],
  template: `
    <header [class]="barClass()">
      <div class="site-wrap flex items-center justify-between gap-4 px-5 py-3.5 sm:px-8">
        <a routerLink="/" class="flex items-center" aria-label="pplCRM home">
          <pc-site-logo />
        </a>

        <!-- Desktop nav -->
        <nav class="hidden items-center gap-5 text-[13.5px] font-medium lg:flex xl:gap-6">
          <pc-feature-menu />
          <pc-audience-menu />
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
          class="max-h-[calc(100dvh-4rem)] overflow-y-auto border-t border-line bg-base-100 px-5 py-3 text-sm font-medium text-base-content lg:hidden"
        >
          <!-- No accordion: vertical space is free on mobile, so the groups are simply
               labelled rather than hidden behind another tap. -->
          <p class="pt-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-base-content/45">Features</p>
          @for (item of featurePages; track item.path) {
            <a [routerLink]="item.path" class="block py-2.5 pl-3 hover:text-primary" (click)="open.set(false)">{{
              item.label
            }}</a>
          }
          <div class="my-2 border-t border-line"></div>
          <p class="pt-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-base-content/45">Who it's for</p>
          @for (item of audiences; track item.id) {
            <a [routerLink]="item.path" class="block py-2.5 pl-3 hover:text-primary" (click)="open.set(false)">{{
              item.label
            }}</a>
          }
          <div class="my-2 border-t border-line"></div>
          @for (link of nav; track link.path) {
            <a [routerLink]="link.path" class="block py-2.5 hover:text-primary" (click)="open.set(false)">{{
              link.label
            }}</a>
          }
          <div class="mt-3 flex flex-col gap-2 border-t border-line pt-3">
            @if (signedIn()) {
              <a [href]="dashboardUrl" class="btn btn-primary btn-sm rounded-field font-semibold">Dashboard</a>
            } @else {
              <a [href]="loginUrl" class="btn btn-outline btn-sm rounded-field">Log in</a>
              <a [href]="signupUrl()" class="btn btn-primary btn-sm rounded-field font-semibold">Start free</a>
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
  protected readonly audiences = AUDIENCE_NAV;
  protected readonly featurePages = FEATURE_NAV;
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
