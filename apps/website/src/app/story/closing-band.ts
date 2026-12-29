import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import { SIGNUP_URL } from '../ui/site-nav';
import type { ClosingStory } from './story-types';

/** Initials of the people in the sample workspace that the homepage screenshot shows. */
const INITIALS = 'ER MR SR HB JB BO DO DO KL ML PN SN AB FB CM RM GA TA PD SD AN CN KH LH NH OH'.split(' ');
const COLORS = [
  'bg-mint text-night',
  'bg-sky text-night',
  'bg-night-soft text-white',
  'bg-mist text-night',
  'bg-primary text-white',
] as const;
const CROWD_SIZE = 52;
/** Steps through the initials and colors so that neighbours in the grid differ. */
const CROWD = Array.from({ length: CROWD_SIZE }, (_, i) => ({
  id: i,
  initials: INITIALS[(i * 7) % INITIALS.length],
  color: COLORS[(i * 3 + Math.floor(i / 7)) % COLORS.length],
}));

/** The last band of a page: try the sample workspace. */
@Component({
  selector: 'pc-closing-band',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    <section class="story bg-night px-6 py-20 text-center text-white md:py-[120px]">
      @if (showCrowd()) {
        <div aria-hidden="true" class="crowd mx-auto mb-14 flex max-w-[850px] flex-wrap justify-center gap-3">
          @for (person of crowd; track person.id) {
            <span class="grid h-12 w-12 place-items-center rounded-full text-[15px] font-bold" [class]="person.color">{{
              person.initials
            }}</span>
          }
        </div>
      }
      <h2 class="story-display mx-auto max-w-[860px]">{{ story().heading }}</h2>
      <p class="mx-auto mt-6 max-w-[520px] text-xl leading-normal text-white/85">
        {{ story().body }}
        <a routerLink="/docs/demo-mode" class="whitespace-nowrap underline">How the demo works</a>
      </p>
      <div class="mt-8 flex flex-wrap justify-center gap-3.5">
        <a
          [href]="signupUrl()"
          class="story-accent rounded-[10px] px-7.5 py-4.5 text-lg font-bold text-night hover:brightness-110"
          >Get started for free</a
        >
        @if (showWalkthrough()) {
          <a
            href="mailto:hello@pplcrm.com"
            class="rounded-[10px] border border-white px-7.5 py-4.5 text-lg font-semibold hover:bg-night-soft"
            >Request a walkthrough</a
          >
        }
      </div>
      <p class="mt-4.5 text-sm text-white/85">
        No credit card required. <a routerLink="/docs/beta-approval" class="underline">Beta signups are reviewed.</a>
      </p>
    </section>
  `,
  styles: `
    /* The full crowd would fill the whole screen of a phone. */
    @media (max-width: 639px) {
      .crowd > :nth-child(n + 25) {
        display: none;
      }
    }
  `,
})
export class ClosingBand {
  public readonly story = input.required<ClosingStory>();
  public readonly signupUrl = input(SIGNUP_URL);
  public readonly showCrowd = input(true);
  public readonly showWalkthrough = input(false);

  protected readonly crowd = CROWD;
}
