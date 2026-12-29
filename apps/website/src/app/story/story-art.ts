import { Component, input } from '@angular/core';

import type { ShiftRow, StoryArt as Art } from './story-types';

/** Sample monthly totals for the donations chart, as bar heights in its 160-unit viewBox. */
const CHART_BARS = [46, 58, 58, 74, 82, 104, 118, 150].map((height, index) => ({ height, x: index * 52 }));
/** Sample monthly gifts of one person: the same amount five times, then a larger one. */
const GIFT_BARS = [60, 60, 60, 60, 60, 140].map((height, index) => ({ height, x: index * 70 }));

/** Draws the illustration that goes with a piece of copy. All of them show sample data. */
@Component({
  selector: 'pc-story-art',
  host: { class: 'block' },
  template: `
    @let item = art();
    @switch (item.kind) {
      @case ('rows') {
        <ul class="flex flex-col gap-2.5">
          @for (row of item.rows; track row.text) {
            <li
              class="flex justify-between gap-4 rounded-[14px] border-2 px-4 py-3.5"
              [class]="
                row.look === 'highlight'
                  ? 'border-mint bg-mint'
                  : row.look === 'open'
                    ? 'border-dashed border-[#6f9bbd]'
                    : 'border-white bg-white'
              "
            >
              <strong>{{ row.text }}</strong><span class="shrink-0" [class.text-base-content/75]="!row.look">{{
                row.tag
              }}</span>
            </li>
          }
        </ul>
      }
      @case ('email') {
        <div class="flex flex-col gap-3.5 rounded-[18px] bg-white p-6 shadow-[0_14px_34px_rgba(16,46,74,.12)]">
          @if (item.to) {
            <span class="text-base-content/75">To: {{ item.to }}</span>
          }
          <strong class="text-2xl leading-tight tracking-tight">{{ item.subject }}</strong>
          <svg viewBox="0 0 300 44" aria-hidden="true" class="w-full" fill="#d5e6f2">
            <rect width="300" height="9" rx="4.5" />
            <rect y="17" width="270" height="9" rx="4.5" />
            <rect y="34" width="160" height="9" rx="4.5" />
          </svg>
          <span class="self-start rounded-full bg-mint px-3.5 py-1.5 text-sm font-semibold">Delivered</span>
        </div>
      }
      @case ('gifts') {
        <svg viewBox="0 0 400 150" role="img" [attr.aria-label]="item.label" class="w-full">
          @for (bar of giftBars; track bar.x) {
            <rect
              [attr.x]="bar.x"
              [attr.y]="150 - bar.height"
              width="50"
              [attr.height]="bar.height"
              rx="8"
              [class]="$last ? 'fill-mint' : 'fill-primary'"
            />
          }
        </svg>
      }
      @case ('ticket') {
        <div class="flex items-stretch rounded-[18px] bg-night text-white">
          <div class="flex flex-1 flex-col gap-2 p-6">
            <strong class="text-[26px] leading-tight tracking-tight">{{ item.event }}</strong>
            <span class="text-white/85">{{ item.guest }}</span>
          </div>
          <div class="flex items-center border-l-2 border-dashed border-[#6f9bbd] px-5 font-bold text-mint">
            {{ item.status }}
          </div>
        </div>
      }
      @case ('home') {
        <div class="flex flex-col gap-4 rounded-[14px] bg-white p-6">
          <strong class="text-[22px]">{{ item.address }}</strong>
          <ul class="flex flex-wrap gap-2 font-semibold">
            @for (tag of item.tags; track tag) {
              <li class="rounded-full px-4 py-2" [class]="$first ? 'bg-mint' : 'bg-[#d5e6f2]'">{{ tag }}</li>
            }
          </ul>
        </div>
      }
      @case ('shifts') {
        <ul class="flex flex-col gap-2.5">
          @for (shift of item.shifts; track shift.name) {
            <li
              class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 rounded-2xl bg-night-soft px-4.5 py-4 leading-snug text-white"
            >
              <span
                ><strong class="block">{{ shift.name }}</strong
                ><span class="text-white/85">{{ shift.time }}</span></span
              >
              <span
                role="img"
                [attr.aria-label]="shift.people.length + ' signed up, ' + shift.open + ' open'"
                class="flex gap-1.5"
              >
                @for (person of shift.people; track person) {
                  <span
                    class="grid h-9.5 w-9.5 place-items-center rounded-full bg-mint text-[13px] font-bold text-night"
                    >{{ person }}</span
                  >
                }
                @for (spot of openSpots(shift); track spot) {
                  <span class="h-9.5 w-9.5 rounded-full border-2 border-dashed border-sky"></span>
                }
              </span>
            </li>
          }
        </ul>
      }
      @case ('chart') {
        <figure class="flex flex-col gap-3.5">
          <svg viewBox="0 0 404 160" role="img" aria-label="Sample chart of growing donations" class="w-full">
            @for (bar of chartBars; track bar.x) {
              <rect
                [attr.x]="bar.x"
                [attr.y]="160 - bar.height"
                width="40"
                [attr.height]="bar.height"
                rx="8"
                [class]="$last ? 'fill-white' : 'fill-night'"
              />
            }
          </svg>
          <figcaption class="font-bold">{{ item.caption }}</figcaption>
        </figure>
      }
      @case ('workspaces') {
        <ul class="grid gap-4 sm:grid-cols-2">
          @for (space of item.spaces; track space.name) {
            <li class="rounded-2xl p-5" [class]="$first ? 'bg-white' : 'bg-night text-white'">
              <strong class="block text-[17px]">{{ space.name }}</strong>{{ space.holds }}
            </li>
          }
        </ul>
      }
    }
  `,
})
export class StoryArt {
  public readonly art = input.required<Art>();

  protected readonly chartBars = CHART_BARS;
  protected readonly giftBars = GIFT_BARS;

  protected openSpots(shift: ShiftRow): readonly number[] {
    return Array.from({ length: shift.open }, (_, index) => index);
  }
}
