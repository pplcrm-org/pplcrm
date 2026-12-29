import { Component, computed, input, linkedSignal } from '@angular/core';
import { RouterLink } from '@angular/router';

import { StoryArt } from './story-art';
import type { PersonStory } from './story-types';

/** Height of the drawing's viewBox. Its width is 100, so an x value is also a percentage. */
const DRAWING_HEIGHT = 92;
/** Where the six buttons stand, clockwise from the top left. */
const PLACES = [
  { x: 26, y: 13 },
  { x: 74, y: 13 },
  { x: 84, y: 46 },
  { x: 74, y: 79 },
  { x: 26, y: 79 },
  { x: 16, y: 46 },
] as const;

/** One person in the middle, and the ways an organization knows them around it. */
@Component({
  selector: 'pc-person-map',
  imports: [RouterLink, StoryArt],
  host: { class: 'block' },
  template: `
    @let person = story();
    <section class="story story-wrap px-6 py-20 md:py-28">
      <h2 class="story-display max-w-[900px]">{{ person.heading }}</h2>
      <p class="mt-6 max-w-[560px] text-xl leading-relaxed text-base-content/80">{{ person.intro }}</p>
      <div class="mt-10 grid items-center gap-x-[72px] gap-y-10 md:grid-cols-2">
        <div class="drawing" role="group" [attr.aria-label]="'Ways you might know ' + person.firstName">
          <svg viewBox="0 0 100 92" aria-hidden="true" class="absolute inset-0 h-full w-full">
            <path
              d="M26 13 8 25 18 46 6 66 26 79 49 88 74 79 94 64 82 46 95 22 74 13 51 4Z"
              fill="none"
              stroke="#b9d3e6"
              stroke-width=".35"
            />
            <g class="fill-sky">
              <circle cx="8" cy="25" r="1.1" />
              <circle cx="6" cy="66" r="1.1" />
              <circle cx="49" cy="88" r="1.3" />
              <circle cx="94" cy="64" r="1.1" />
              <circle cx="95" cy="22" r="1.3" />
              <circle cx="51" cy="4" r="1.1" />
            </g>
            @for (role of roles(); track role.label) {
              <line
                x1="50"
                y1="46"
                [attr.x2]="role.x"
                [attr.y2]="role.y"
                stroke-width=".7"
                [attr.stroke]="selected() === $index ? '#18b892' : '#8fc4ea'"
              />
            }
            <circle cx="50" cy="46" r="13.5" class="fill-night" />
            <circle cx="50" cy="46" r="15.4" fill="none" stroke-width=".8" class="stroke-mint" />
          </svg>
          <div
            class="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 text-center text-[clamp(14px,1.7vw,22px)] font-bold leading-[1.1] text-white"
          >
            {{ person.firstName }}<br />{{ person.lastName }}
          </div>
          @for (role of roles(); track role.label) {
            <button
              type="button"
              class="role"
              [style.left.%]="role.x"
              [style.top.%]="role.top"
              [attr.aria-pressed]="selected() === $index"
              (click)="selected.set($index)"
            >
              {{ role.label }}
            </button>
          }
        </div>
        @if (current(); as role) {
          <div
            aria-live="polite"
            class="flex min-h-[460px] flex-col justify-between gap-7 rounded-[28px] bg-mist p-[clamp(24px,3.4vw,44px)] md:min-h-[530px]"
          >
            <h3 class="story-panel-title">{{ role.heading }}</h3>
            <pc-story-art [art]="role.art" />
            <a [routerLink]="role.link.path" class="story-more text-primary">{{ role.link.label }} →</a>
          </div>
        }
      </div>
    </section>
  `,
  styles: `
    /* The buttons sit on top of the drawing, at the ends of its lines. */
    .drawing {
      position: relative;
      aspect-ratio: 100 / 92;
    }
    .role {
      position: absolute;
      transform: translate(-50%, -50%);
      min-height: 46px;
      padding-inline: clamp(11px, 1.4vw, 20px);
      border: 2px solid var(--color-sky);
      border-radius: 999px;
      background: #fff;
      font-size: clamp(0.875rem, 1.2vw, 1.0625rem);
      font-weight: 600;
      white-space: nowrap;
      cursor: pointer;
      transition:
        background-color 150ms,
        border-color 150ms;
    }
    .role:hover {
      background: var(--color-mist);
    }
    .role[aria-pressed='true'] {
      border-color: var(--color-mint);
      background: var(--color-mint);
    }
  `,
})
export class PersonMap {
  public readonly story = input.required<PersonStory>();

  protected readonly roles = computed(() =>
    PLACES.map((place, index) => ({
      ...place,
      top: (place.y / DRAWING_HEIGHT) * 100,
      label: this.story().roles[index]?.label ?? '',
    })),
  );
  /** Another person starts again at their first role. */
  protected readonly selected = linkedSignal({ source: this.story, computation: () => 0 });
  protected readonly current = computed(() => this.story().roles[this.selected()]);
}
