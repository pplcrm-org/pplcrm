import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

import type { QuestionsStory } from './story-types';

/** What the records are good for: a question, the list rule that answers it, and what to do next. */
@Component({
  selector: 'pc-questions-band',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    <section class="story bg-mist">
      <div class="story-wrap px-6 py-20 md:py-28">
        <h2 class="story-display max-w-[960px]">{{ story().heading }}</h2>
        <p class="mt-6 max-w-[680px] text-xl leading-relaxed text-base-content/80">
          Make a list from what people have done, like opening a newsletter, registering for an event or taking a shift.
          It updates before each newsletter goes out, so the right people get it.
        </p>
        <ul class="mt-12 grid gap-5 lg:grid-cols-3">
          @for (item of story().questions; track item.question) {
            <li class="flex flex-col rounded-[28px] bg-white p-[clamp(24px,2.6vw,34px)]">
              <h3 class="text-[26px] font-bold leading-[1.15] tracking-[-0.03em]">{{ item.question }}</h3>
              <ul class="mb-8 mt-5 flex flex-col items-start gap-2 text-[15px] font-semibold">
                @for (rule of item.rules; track rule) {
                  <li class="rounded-xl bg-mist px-3.5 py-2">{{ rule }}</li>
                }
              </ul>
              <p class="mt-auto rounded-2xl bg-mint px-4.5 py-3.5 text-[17px] font-semibold">{{ item.next }}</p>
            </li>
          }
        </ul>
        <a routerLink="/features/contacts" class="story-more mt-8 text-[17px] text-primary">See contacts and lists →</a>
      </div>
    </section>
  `,
})
export class QuestionsBand {
  public readonly story = input.required<QuestionsStory>();
}
