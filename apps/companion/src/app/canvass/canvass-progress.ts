import { Component, DestroyRef, ElementRef, afterRenderEffect, computed, inject, input, signal } from '@angular/core';

import { Icon } from '@icons/icon';
import { ProgressBar } from '@uxcommon/components/progress-bar/progress-bar';

import { CanvassStore } from './canvass-store';
import { firstNameOf } from './canvass-ui';

/** How much of the card must be on screen before the celebration starts. */
const VISIBLE_SHARE = 0.9;

/** `waiting`: the page still scrolls to the card. `playing` stays on: every animation runs once. */
type Celebration = 'none' | 'waiting' | 'playing';

/**
 * The progress at the top of the walk list and the drive list, and the thank-you when the whole turf is
 * done. The thank-you stays for as long as the turf is finished. It is celebrated once: when the result
 * that this volunteer recorded was the last one.
 */
@Component({
  selector: 'pc-canvass-progress',
  imports: [Icon, ProgressBar],
  host: {
    class: 'block',
    '[class.waiting]': "celebration() === 'waiting'",
    '[class.playing]': "celebration() === 'playing'",
  },
  template: `
    <div role="status">
      @if (store.turfFinished()) {
        <div class="mb-4 flex flex-col items-center gap-1 pt-2 text-center">
          <span class="relative mb-1 flex h-14 w-14 items-center justify-center">
            <span
              class="ring absolute inset-1.5 rounded-full border-2 border-success opacity-0"
              aria-hidden="true"
            ></span>
            <pc-icon class="check text-success" name="check-circle" [size]="14" />
          </span>
          <p class="thanks text-lg font-bold">{{ title() }}</p>
          @if (thanks(); as text) {
            <p class="thanks text-base-content/70">{{ text }}</p>
          }
        </div>
      }
    </div>
    <p class="font-medium">{{ line() }}</p>
    <div class="relative mt-2">
      <pc-progress-bar [label]="label()" [value]="value()" [max]="max()" [valueText]="line()" />
      @if (store.turfFinished()) {
        <span class="sweep absolute inset-0 origin-left rounded-full bg-success" aria-hidden="true"></span>
      }
    </div>
  `,
  styles: `
    :host(.waiting) :is(.check, .thanks, .sweep) {
      opacity: 0;
    }
    :host(.playing) .sweep {
      animation: sweep 500ms cubic-bezier(0.2, 0, 0, 1) both;
    }
    :host(.playing) .check {
      animation: pop 350ms cubic-bezier(0.2, 0, 0, 1) 350ms both;
    }
    :host(.playing) .ring {
      animation: ring 600ms ease-out 500ms;
    }
    :host(.playing) .thanks {
      animation: rise 250ms cubic-bezier(0.2, 0, 0, 1) 600ms both;
    }
    @keyframes sweep {
      from {
        transform: scaleX(0);
      }
    }
    @keyframes pop {
      0% {
        opacity: 0;
        transform: scale(0.4);
      }
      65% {
        opacity: 1;
        transform: scale(1.12);
      }
    }
    @keyframes ring {
      from {
        opacity: 0.6;
        transform: scale(1);
      }
      to {
        opacity: 0;
        transform: scale(1.8);
      }
    }
    @keyframes rise {
      from {
        opacity: 0;
        transform: translateY(0.5rem);
      }
    }
  `,
})
export class CanvassProgress {
  /** "3 of 14 doors attempted on James Street". */
  public readonly line = input.required<string>();
  /** What the bar measures, for a screen reader. */
  public readonly label = input.required<string>();
  public readonly value = input.required<number>();
  public readonly max = input.required<number>();

  protected readonly store = inject(CanvassStore);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private observer: IntersectionObserver | undefined;

  protected readonly celebration = signal<Celebration>('none');
  protected readonly title = computed(() => (this.store.words().area === 'turf' ? 'Turf finished' : 'Outing finished'));
  /** Only for somebody who helped: a turf that others finished owes this volunteer no thanks. */
  protected readonly thanks = computed(() => {
    const count = this.store.myDoorCount();
    if (count === 0) return null;
    const { door, doors } = this.store.words();
    const name = firstNameOf(this.store.payload()?.canvasser_name ?? '');
    return `Thank you${name ? `, ${name}` : ''}. You did ${count} ${count === 1 ? door : doors}.`;
  });

  constructor() {
    afterRenderEffect(() => {
      if (!this.store.turfFinished()) this.stop();
      else if (this.store.takeCelebration()) this.celebrate();
    });
    inject(DestroyRef).onDestroy(() => this.observer?.disconnect());
  }

  /** The last door is often at the end of a long list, so the page goes to the card first. */
  private celebrate(): void {
    if (typeof IntersectionObserver === 'undefined') {
      this.celebration.set('playing');
      return;
    }
    this.celebration.set('waiting');
    this.observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        this.observer?.disconnect();
        this.celebration.set('playing');
      },
      { threshold: VISIBLE_SHARE },
    );
    this.observer.observe(this.host);
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.host.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
  }

  /** A result was undone, or a new door arrived. */
  private stop(): void {
    this.observer?.disconnect();
    this.celebration.set('none');
  }
}
