import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';

/** Where records are kept, who can see them and how to take them away. */
@Component({
  selector: 'pc-data-band',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    <section class="story bg-mist">
      <div class="story-wrap grid items-center gap-x-[72px] gap-y-10 px-6 py-16 md:grid-cols-2 md:py-[88px]">
        <h2 class="story-display story-display-sm">Your list is stored in Canada, and you can export it any time</h2>
        <div class="text-lg leading-normal">
          <p>
            You decide which staff have access. On any plan, you can download your contacts and households as CSV files.
          </p>
          <p class="mt-3 text-[15px] text-base-content/75">
            Some services, including email delivery, may process data outside Canada.
          </p>
          <div class="mt-5 flex flex-wrap gap-x-6 gap-y-2 text-base text-primary">
            <a routerLink="/security" class="story-more">Security →</a>
            <a routerLink="/data-ownership" class="story-more">Your data →</a>
            <a routerLink="/switch" class="story-more">Bring your contacts →</a>
            <a routerLink="/faq" class="story-more">Questions →</a>
          </div>
        </div>
      </div>
    </section>
  `,
})
export class DataBand {}
