import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import type { ChatStory } from './story-types';

/** A question people ask at work, and how the record answers it. Takes the page's accent color. */
@Component({
  selector: 'pc-chat-band',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    @let chat = story();
    <section class="story story-accent">
      <div class="story-wrap grid items-center gap-x-[72px] gap-y-14 px-6 py-20 md:grid-cols-[1.25fr_1fr] md:py-28">
        <div>
          <h2 class="story-display">“{{ chat.quote }}”</h2>
          <p class="mt-7 max-w-[460px] text-xl leading-normal">{{ chat.body }}</p>
          <a [routerLink]="chat.link.path" class="story-more mt-5 text-[17px]">{{ chat.link.label }} →</a>
        </div>
        <div class="flex flex-col gap-3.5 text-[17px] leading-snug">
          <p class="max-w-[85%] self-start rounded-[22px] rounded-bl-[5px] bg-white px-5.5 py-4.5">
            <strong class="block">{{ chat.question.from }}</strong>{{ chat.question.text }}
          </p>
          <p class="self-center py-1 text-center text-[15px] font-semibold">{{ chat.between }}</p>
          <p class="max-w-[85%] self-end rounded-[22px] rounded-br-[5px] bg-night px-5.5 py-4.5 text-white">
            <strong class="block">{{ chat.answer.from }}</strong>{{ chat.answer.text }}
          </p>
          <p class="flex items-center gap-2.5 self-end pt-1.5 font-bold">
            <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true" class="shrink-0">
              <circle cx="13" cy="13" r="13" class="fill-night" />
              <path
                d="m7.5 13.5 3.7 3.7 7.3-8"
                fill="none"
                class="stroke-mint"
                stroke-width="2.6"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
            {{ chat.result }}
          </p>
        </div>
      </div>
    </section>
  `,
})
export class ChatBand {
  public readonly story = input.required<ChatStory>();
}
