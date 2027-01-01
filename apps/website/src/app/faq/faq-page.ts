import { Component, DestroyRef, inject } from '@angular/core';
import { RouterLink } from '@angular/router';

import {
  ANNUAL_MONTHS_FREE,
  CAMPAIGN_ADDON,
  CUSTOM_DOMAIN_ADDON,
  customDomainPriceLabel,
  EXTRA_SEAT_MONTHLY_PRICE,
  PLANS_BY_KEY,
  emailCapForQuantity,
  priceForQuantity,
  subscriberCapForQuantity,
} from '@common';

import { SeoService } from '../ui/seo';
import { SiteFooter } from '../ui/site-footer';
import { SiteHeader } from '../ui/site-header';
import { SIGNUP_URL } from '../ui/site-nav';

interface Qa {
  readonly q: string;
  readonly a: string;
}

interface Group {
  readonly label: string;
  readonly items: readonly Qa[];
}

@Component({
  selector: 'pc-faq-page',
  imports: [SiteHeader, SiteFooter, RouterLink],
  templateUrl: './faq-page.html',
})
export class FaqPage {
  protected readonly signupUrl = SIGNUP_URL;
  protected readonly mailto = 'mailto:hello@pplcrm.com';

  private readonly seo = inject(SeoService);

  constructor() {
    // FAQPage rich-result data, built from the same Q&A shown on the page.
    this.seo.setJsonLd(
      'faq',
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: this.groups.flatMap((group) =>
          group.items.map((item) => ({
            '@type': 'Question',
            name: item.q,
            acceptedAnswer: { '@type': 'Answer', text: item.a },
          })),
        ),
      },
      inject(DestroyRef),
    );
  }

  protected readonly groups: readonly Group[] = [
    {
      label: 'Getting started',
      items: [
        {
          q: 'When can I sign in?',
          a: 'Verify your email after signup. If your workspace is waiting for approval, we’ll email you when the review is complete.',
        },
        {
          q: 'What can I try in the demo?',
          a: 'New workspaces include sample records for your type of organization. Try paid features such as the shared inbox and canvassing. Live sending, staff invitations, API access, mailbox connections and Stripe setup are unavailable in the demo.',
        },
        {
          q: 'How do I switch to my own data?',
          a: 'Select Set up my workspace on the dashboard. Remove the sample data, choose Free or a paid plan, then add people or import a CSV file. You’ll have access to the features included in that plan.',
        },
        {
          q: 'Can I stay on Free?',
          a: `Yes. Free includes up to ${PLANS_BY_KEY.free.contacts?.toLocaleString('en-US')} contacts, unlimited households, ${PLANS_BY_KEY.free.seats} staff seats and up to ${emailCapForQuantity('free', 1).toLocaleString('en-US')} emails a month. If you exceed ${subscriberCapForQuantity('free', 1).toLocaleString('en-US')} email subscribers, newsletters pause until you reduce the count or upgrade. Your contacts stay on file.`,
        },
      ],
    },
    {
      label: 'Pricing',
      items: [
        {
          q: 'Which plan do I need?',
          a: `Grassroots adds forms, donations, automations and volunteer management for up to ${PLANS_BY_KEY.grassroots.seats} staff. Movement adds the shared inbox and includes ${PLANS_BY_KEY.movement.seats} staff, then USD $${EXTRA_SEAT_MONTHLY_PRICE} a month for each one more. For canvassing and deliveries, add the Campaign add-on to either plan. Monthly billing starts at USD $${priceForQuantity('grassroots', 1)} for Grassroots and USD $${priceForQuantity('movement', 1)} for Movement. The Campaign add-on is USD $${CAMPAIGN_ADDON.monthlyPrice} a month. Prices in other currencies are estimates.`,
        },
        {
          q: 'Can we have the Campaign add-on for an election only?',
          a: `Yes. Add it to Grassroots or Movement in any month, and remove it when the campaign is over. You pay USD $${CAMPAIGN_ADDON.monthlyPrice} for each month, also with annual billing, and we don’t refund a month that has started. It includes ${CAMPAIGN_ADDON.seats} more staff seats. After it ends, your canvassing results stay in pplCRM for you to view and export.`,
        },
        {
          q: 'Can we have a website on our own domain?',
          a: `Grassroots and Movement include a one-page website at your own pplforms.com address, built from a layout for a congregation, a candidate or a constituency office. To use a domain you own, such as www.yourname.org, add the Custom domain add-on for USD $${CUSTOM_DOMAIN_ADDON.monthlyPrice} a month, or ${customDomainPriceLabel('year').replace('$', 'USD $')} with an annual plan. It covers ${CUSTOM_DOMAIN_ADDON.domains} domain, and your forms, event and sign-up pages open there too.`,
        },
        {
          q: 'Who counts as an email subscriber?',
          a: 'We count each person who is subscribed to your newsletters, once, however many active campaigns they’re subscribed in. Contacts who haven’t subscribed don’t count. Neither do people who unsubscribed, suppressed addresses or contacts marked “Do not contact”. When you import a list, you choose whether to subscribe the people in it, and you see the new price first.',
        },
        {
          q: 'How does annual billing work?',
          a: `Pay for the year up front and save ${ANNUAL_MONTHS_FREE} months. Your email allowance still resets monthly.`,
        },
        {
          q: 'What if my subscriber count changes?',
          a: 'If you move to a higher subscriber bracket, we charge the difference for the rest of your billing period right away. This applies to monthly and annual plans. If you move to a lower bracket, your price changes at renewal.',
        },
        {
          q: 'What are the donation fees?',
          a: 'Card donations through Stripe carry a 1% platform fee plus Stripe processing fees.',
        },
      ],
    },
    {
      label: 'Your data',
      items: [
        {
          q: 'Who owns our records?',
          a: 'Your organization owns its records. We use service providers to operate pplCRM and do not sell or rent your list.',
        },
        {
          q: 'What can we export?',
          a: 'All plans support CSV exports for people, households, tasks and other supported records. Available fields and permissions vary. Exports do not create a full workspace backup.',
        },
        {
          q: 'Should our constituency office and campaign share a workspace?',
          a: 'Use separate workspaces. Administrators and owners can access all campaigns within a workspace. Keep casework and correspondence separate from partisan activity.',
        },
        {
          q: 'Where is our data stored?',
          a: 'We host workspace databases and backups in Canada. On Movement, you can tell us if you need US or EU hosting. We record the request, but your workspace stays in Canada. Some service providers process data outside Canada.',
        },
        {
          q: 'What happens if we delete a login or workspace?',
          a: 'Scheduled deletions have a 30-day cancellation window. Removing a login clears identifying account details and keeps contributions under “Deleted user”. Workspace deletion removes workspace records from the live database. Database backups have a seven-day retention period.',
        },
      ],
    },
    {
      label: 'Newsletters',
      items: [
        {
          q: 'What do I need to send a newsletter?',
          a: 'Set a postal address, verify a mobile number in Canada or the US by text message, and use an authenticated sending domain. For your own domain, follow the SPF and DKIM instructions. During a new Free workspace’s first seven days, the limit is 100 emails per 24 hours.',
        },
        {
          q: 'How does pplCRM check deliverability?',
          a: 'A content check flags issues before sending and can use AI to review the draft. Delivery also depends on the recipient’s filters, your domain reputation and the shared sending infrastructure.',
        },
        {
          q: 'How are unsubscribes handled?',
          a: 'Every newsletter and automation email includes an unsubscribe link. When a person uses it, your organization stops sending them both, from every campaign. Their contact record stays, and only they can subscribe again. Sending also checks consent, bounces and do-not-contact preferences.',
        },
      ],
    },
    {
      label: 'Field apps',
      items: [
        {
          q: 'Do field volunteers need staff seats?',
          a: 'No. The Campaign add-on includes the app for unlimited volunteers. Without it, you can still organize teams and events on Grassroots or Movement.',
        },
        {
          q: 'Which records can volunteers see?',
          a: 'Volunteers see names, addresses and door history for their turf or delivery outing. With roaming enabled, unassigned volunteers without a campaign restriction may choose turfs across all active campaigns. You can limit roaming by workspace or volunteer.',
        },
        {
          q: 'Can we work without a signal?',
          a: 'Yes. Open the assignment while you’re online. You can reopen it offline for up to 24 hours after the last sync. Your phone saves visits and deliveries and sends them when you reconnect. You can also print walk sheets with numbered doors and space for notes.',
        },
      ],
    },
    {
      label: 'Ridings and districts',
      items: [
        {
          q: 'Can we use our own election terminology?',
          a: 'Yes. Choose a Canadian or US jurisdiction, or select Other. You can customize local terms such as riding, ward or precinct, and indicate an at-large race.',
        },
        {
          q: 'Which maps are included?',
          a: 'Choose Canadian federal ridings, Ontario or Alberta provincial ridings, or US congressional, state senate and state house districts. For municipal wards, precincts and other boundaries, upload GeoJSON or draw approximate areas on the map. Boundary maps come with Movement or the Campaign add-on.',
        },
        {
          q: 'Can I import district columns without geocoding?',
          a: 'Yes, on every plan. Import riding, ward, district or poll values directly from your CSV. You still need household coordinates to create canvassing turfs.',
        },
        {
          q: 'Does pplCRM issue US tax receipts or file campaign reports?',
          a: 'No. A donation confirmation is separate from a tax receipt. We do not issue US tax receipts or file federal or state campaign finance reports.',
        },
      ],
    },
  ];
}
