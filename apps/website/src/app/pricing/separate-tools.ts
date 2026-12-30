import { DecimalPipe } from '@angular/common';
import { Component } from '@angular/core';

import {
  EXAMPLE_ROW,
  FEATURE_ROWS,
  INBOX_USERS,
  PRICES_CHECKED_ON,
  PRICE_ROWS,
  PRICE_SOURCES,
  SUBSCRIBERS_ONLY,
} from './separate-tools-content';

const CELL = 'border-b border-[#b9d3e6] py-4.5 pr-4';

/** Movement beside the separate tools a campaign or an office would otherwise pay for. */
@Component({
  selector: 'pc-separate-tools',
  imports: [DecimalPipe],
  host: { class: 'block' },
  template: `
    <h2 class="story-display max-w-[900px]">What separate tools would cost</h2>
    <p class="mt-6 max-w-[820px] text-lg leading-normal">
      Movement includes newsletters, canvassing and a shared inbox. You pay only for the people subscribed to your
      newsletters. Mailchimp and Ecanvasser charge for every contact.
    </p>
    <p class="mt-4 max-w-[820px] text-lg leading-normal">
      Say you have {{ example.contacts | number }} contacts, and {{ example.subscribers | number }} of them are
      subscribers. Movement costs {{ '$' + example.pplcrm }} a month. Mailchimp and Ecanvasser together cost
      {{ '$' + example.campaign.total }}, and Mailchimp and Help Scout cost {{ '$' + example.office.total }}.
    </p>
    <div class="mt-10 overflow-x-auto" role="region" aria-label="Cost of separate tools" tabindex="0">
      <table
        aria-label="Movement compared with separate tools"
        class="w-full min-w-[760px] border-separate border-spacing-0 text-left text-[17px] leading-snug"
      >
        <thead>
          <tr class="align-top text-lg">
            <th scope="col" [class]="cell + ' w-[22%]'">Monthly price</th>
            <th scope="col" [class]="cell + ' w-[24%] rounded-t-2xl bg-mint pl-5'">pplCRM Movement</th>
            <th scope="col" [class]="cell + ' w-[27%] pl-5'">
              Mailchimp + Ecanvasser
              <span class="block text-[15px] font-normal text-base-content/75">For a campaign</span>
            </th>
            <th scope="col" [class]="cell + ' w-[27%]'">
              Mailchimp + Help Scout
              <span class="block text-[15px] font-normal text-base-content/75">For an office</span>
            </th>
          </tr>
        </thead>
        <tbody>
          @for (row of prices; track row.contacts) {
            <tr class="align-top tabular-nums">
              <th scope="row" [class]="cell + ' font-semibold'">
                <span class="block">{{ row.contacts | number }} contacts,</span>
                <span class="block">{{ row.subscribers | number }} subscribers</span>
              </th>
              <td [class]="cell + ' bg-mint pl-5'">
                <span class="block text-2xl font-bold">{{ '$' + row.pplcrm }}</span>
                <span class="text-[15px]">for {{ row.subscribers | number }} subscribers</span>
              </td>
              <td [class]="cell + ' pl-5'">
                <span class="block text-2xl font-bold">{{ '$' + row.campaign.total }}</span>
                <span class="text-[15px] text-base-content/75">{{ row.campaign.parts }}</span>
              </td>
              <td [class]="cell">
                <span class="block text-2xl font-bold">{{ '$' + row.office.total }}</span>
                <span class="text-[15px] text-base-content/75">{{ row.office.parts }}</span>
              </td>
            </tr>
          }
          @for (row of features; track row.label) {
            <tr class="align-top">
              <th scope="row" [class]="cell + ' font-semibold'">{{ row.label }}</th>
              <td [class]="cell + ' bg-mint pl-5'">{{ row.pplcrm }}</td>
              <td [class]="cell + ' pl-5'">{{ row.campaign }}</td>
              <td [class]="cell">{{ row.office }}</td>
            </tr>
          }
        </tbody>
      </table>
    </div>
    <p class="mt-6 max-w-[900px] text-[15px] leading-relaxed text-base-content/75">
      These prices keep all of your contacts in each tool. If you put only your subscribers in Mailchimp, the example
      with {{ example.contacts | number }} contacts costs {{ '$' + subscribersOnly.campaign }} with Ecanvasser or
      {{ '$' + subscribersOnly.office }} with Help Scout.
    </p>
    <p class="mt-3 max-w-[900px] text-[15px] leading-relaxed text-base-content/75">
      Regular prices in US dollars, billed monthly, before tax and discounts, for Mailchimp Standard, Ecanvasser Core,
      and Help Scout Standard with {{ inboxUsers }} users. Annual billing costs less with pplCRM, Ecanvasser and Help
      Scout, and Mailchimp takes 15% off for non-profits. Each tool also has features that pplCRM doesn’t. We checked
      the prices on {{ checkedOn }}:
      @for (source of sources; track source.url; let last = $last) {
        <a [href]="source.url" class="font-semibold text-primary hover:underline">{{ source.name }}</a>{{
          last ? '.' : ', '
        }}
      }
    </p>
  `,
})
export class SeparateTools {
  protected readonly cell = CELL;
  protected readonly prices = PRICE_ROWS;
  protected readonly example = EXAMPLE_ROW;
  protected readonly subscribersOnly = SUBSCRIBERS_ONLY;
  protected readonly features = FEATURE_ROWS;
  protected readonly sources = PRICE_SOURCES;
  protected readonly inboxUsers = INBOX_USERS;
  protected readonly checkedOn = PRICES_CHECKED_ON;
}
