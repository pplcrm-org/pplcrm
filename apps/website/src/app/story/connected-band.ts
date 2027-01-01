import { Component, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { OrgMode } from '@common';

import { PriceChoices } from '../pricing/price-choices';

interface Scenario {
  readonly heading: string;
  readonly apart: readonly string[];
  readonly together: readonly string[];
  /** What it needs beyond the Free plan. */
  readonly plan: string;
  readonly link: { readonly label: string; readonly path: string };
}

/*
 * Each line under `together` is something the product does. Check these before changing one: list rules
 * (list-rule-fields.ts), automation triggers and giving receipts (help/articles/outreach.ts, engagement.ts), and
 * answers at the door (companion-side-effects.service.ts).
 */
const VOLUNTEERS: Scenario = {
  heading: 'What happens when Elena volunteers?',
  apart: [
    'Someone adds her shift to the volunteer spreadsheet.',
    'Someone else updates the mailing list.',
    'You check the donor database to see whether she has given.',
    'Someone works out which record is right.',
  ],
  together: [
    'She signs up on your page, and the shift goes on her record.',
    'If you have a list of people who volunteer, she’s on it the next time you use it.',
    'Her past donations are already there.',
    'After the shift, her attendance and hours are there too.',
  ],
  plan: 'Included from Grassroots.',
  link: { label: 'See volunteers', path: '/features/volunteers' },
};

const SCENARIOS: Readonly<Record<OrgMode, Scenario>> = {
  campaign: {
    heading: 'What happens when Elena asks for a lawn sign at the door?',
    apart: [
      'The canvasser writes it down or texts the office.',
      'Someone copies her address into the sign spreadsheet.',
      'The delivery team gets a new version of the list.',
      'Someone updates the canvassing results.',
    ],
    together: [
      'The canvasser taps her answer on their phone, even offline.',
      'When the phone reconnects, a request is ready for your delivery team.',
      'The visit and her answers are on her record.',
      'When the sign is delivered, an automation can thank her.',
    ],
    plan: 'Needs the Campaign add-on, with a paid plan.',
    link: { label: 'See deliveries', path: '/deliveries' },
  },
  office: {
    heading: 'What happens when Elena calls about a problem that isn’t fixed?',
    apart: [
      'You ask her to explain it again.',
      'Someone searches a colleague’s mailbox for her first message.',
      'You check a spreadsheet to see who took the case.',
      'You promise to call back.',
    ],
    together: [
      'You open her record and see her earlier emails.',
      'The task shows who is looking after it and when it’s due.',
      'You comment on her email, so your colleague knows she called.',
      'Her family’s records are one click away in the household.',
    ],
    plan: 'The shared inbox needs Movement.',
    link: { label: 'See casework', path: '/features/casework' },
  },
  nonprofit: {
    heading: 'What happens when Elena, a subscriber, gives for the first time?',
    apart: [
      'Someone downloads the gift from the donation page.',
      'They look for her in the donor database.',
      'Someone moves her to the donor list in the newsletter tool.',
      'Someone sends a thank-you.',
    ],
    together: [
      'The gift goes on the record you already have for her email address.',
      'She gets a donation receipt by email.',
      'An automation can thank her and tag her as a donor.',
      'If you have a list of donors, she’s on it the next time you use it.',
    ],
    plan: 'Included from Grassroots.',
    link: { label: 'See fundraising', path: '/features/fundraising' },
  },
  church: {
    heading: 'What happens when Elena’s family comes to an event and offers to help?',
    apart: [
      'Someone copies the sign-up sheet into a spreadsheet.',
      'Someone updates the family directory.',
      'The volunteer schedule is in another tool.',
      'Someone checks that all three agree.',
    ],
    together: [
      'Each person who registers has the event on their record.',
      'New people who give their address join the household there.',
      'They pick a shift on your sign-up page.',
      'Events, shifts and gifts are all on the same record.',
    ],
    plan: 'Included from Grassroots.',
    link: { label: 'See events', path: '/features/events' },
  },
};

/** One everyday moment, with tools that aren't connected and with pplCRM. It follows the chosen organization. */
@Component({
  selector: 'pc-connected-band',
  imports: [RouterLink],
  host: { class: 'block' },
  template: `
    @let story = scenario();
    <section class="story bg-night text-white">
      <div class="story-wrap px-6 py-14 md:py-20">
        <h2 class="story-panel-title max-w-[820px]">{{ story.heading }}</h2>
        <div class="mt-8 grid gap-5 md:grid-cols-2">
          <div class="rounded-[28px] border border-white/35 p-[clamp(22px,2.6vw,32px)]">
            <h3 class="text-xl font-bold">With tools that aren’t connected</h3>
            <ul class="mt-3 text-[17px] leading-snug">
              @for (line of story.apart; track line) {
                <li class="border-t border-white/25 py-3">{{ line }}</li>
              }
            </ul>
          </div>
          <div class="rounded-[28px] bg-mint p-[clamp(22px,2.6vw,32px)] text-night">
            <h3 class="text-xl font-bold">With pplCRM</h3>
            <ul class="mt-3 text-[17px] leading-snug">
              @for (line of story.together; track line) {
                <li class="border-t border-night/20 py-3">{{ line }}</li>
              }
            </ul>
          </div>
        </div>
        <p class="mt-6 max-w-[900px] leading-normal text-white/85">
          {{ story.plan }} Separate tools can often be connected too, but someone has to set that up and keep it
          working.
          <a [routerLink]="story.link.path" class="font-semibold text-white underline">{{ story.link.label }}</a>
        </p>
      </div>
    </section>
  `,
})
export class ConnectedBand {
  private readonly choices = inject(PriceChoices);

  protected readonly scenario = computed(() => {
    const audience = this.choices.audience();
    return audience ? SCENARIOS[audience] : VOLUNTEERS;
  });
}
