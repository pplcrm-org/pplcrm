import { Component, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { GATED_FEATURES, PLANS_BY_KEY, type GatedFeature } from '@common';
import { SiteHeader } from '../ui/site-header';
import { SiteFooter } from '../ui/site-footer';
import { BrowserFrame } from '../ui/browser-frame';
import { AUDIENCE_CONTENT, type Hero } from '../home/audience-content';
import { AudienceBar } from '../story/audience-bar';
import { ChatBand } from '../story/chat-band';
import { ClosingBand } from '../story/closing-band';
import { FeatureTiles } from '../story/feature-tiles';
import { FieldBand } from '../story/field-band';
import { NetworkHero } from '../story/network-hero';
import { HOME_STORY } from '../story/stories';
import { CORE_FEATURES } from './feature-list';

interface Guide {
  readonly gate?: GatedFeature;
  readonly shot?: Hero;
  readonly sections: readonly { title: string; body: string; doc: string }[];
}

const DETAILS: Record<(typeof CORE_FEATURES)[number]['href'] & `/features/${string}`, Guide> = {
  '/features/contacts': {
    shot: {
      ...AUDIENCE_CONTENT.church.hero,
      alt: 'Sample household directory with members, addresses and contact dates.',
    },
    sections: [
      {
        title: 'Import your contacts',
        body: 'Start with a small CSV from your current directory. Map the columns in the import wizard and check the preview, especially phone numbers and apartment numbers. Split large files into smaller batches.',
        doc: 'import',
      },
      {
        title: 'Review possible duplicates',
        body: 'Two people may use one email address. Compare their records before merging them. A couple can belong to the same household and still receive different communications.',
        doc: 'duplicates',
      },
      {
        title: 'Update a household',
        body: 'Open Households and find the shared address. If someone moves out, check who still lives there before changing the address for the whole family.',
        doc: 'households',
      },
      {
        title: 'Check the contact history',
        body: 'Before returning a call, open the person’s profile to review notes and previous activity. Record the outcome so the next staff member can pick up the conversation.',
        doc: 'person-profile',
      },
    ],
  },
  '/features/casework': {
    gate: 'inbox',
    shot: AUDIENCE_CONTENT.office.hero,
    sections: [
      {
        title: 'Connect your office mailbox',
        body: 'Choose the appropriate workspace and connect a Gmail or Microsoft 365 mailbox. Initial sync brings in recent mail from the last 48 hours. Keep your existing archive for older correspondence.',
        doc: 'inbox',
      },
      {
        title: 'Assign the request',
        body: 'Open an unassigned conversation, check the sender’s profile and choose the staff member who will reply. The conversation appears in their Mine folder.',
        doc: 'inbox',
      },
      {
        title: 'Track outstanding work',
        body: 'If a resident is waiting for a decision, create a task with a due date for the next call. Keep the task open after replying if the issue still needs attention. Tasks alone are available on Free.',
        doc: 'tasks',
      },
      {
        title: 'Review access before going live',
        body: 'Give staff only the access their work requires. Use separate workspaces for constituency service and partisan activities. Campaigns inside a workspace share contact records.',
        doc: 'users-roles',
      },
    ],
  },
  '/features/email': {
    sections: [
      {
        title: 'Choose a sender',
        body: 'After leaving the demo and selecting a plan, complete the sender checks. To use your own domain, add the DNS records provided for authentication. Sending limits apply, and inbox placement also depends on recipient filters and sending reputation.',
        doc: 'sending-protections',
      },
      {
        title: 'Collect newsletter consent',
        body: 'On Grassroots and above, publish a signup form and ask explicitly for newsletter permission. An event registration alone doesn’t give you that permission.',
        doc: 'forms',
      },
      {
        title: 'Review a newsletter',
        body: 'Choose a template, draft your message and check the audience. Review feedback on the content before scheduling the send. Check bounces afterwards to identify addresses that need attention.',
        doc: 'newsletters',
      },
      {
        title: 'Automate a welcome email',
        body: 'On Grassroots and above, choose the form submission trigger and select the signup form. Add a welcome email, review the enrolment conditions and activate the workflow.',
        doc: 'automations',
      },
    ],
  },
  '/features/fundraising': {
    gate: 'donations',
    shot: AUDIENCE_CONTENT.nonprofit.hero,
    sections: [
      {
        title: 'Record a gift or pledge',
        body: 'Find the donor and enter the amount and payment method for a gift you’ve received. Track a promise to give as a pledge until the payment arrives.',
        doc: 'donations',
      },
      {
        title: 'Accept donations online',
        body: 'Connect your organization’s Stripe account and publish a fundraising page. Donors can give once or set up recurring gifts. Online donations incur a 1% platform fee plus Stripe processing fees.',
        doc: 'donations',
      },
      {
        title: 'Check receipt eligibility',
        body: 'A payment acknowledgement is different from an official tax receipt. Before issuing receipts, confirm that your organization and gifts qualify under a supported Canadian charitable or political regime.',
        doc: 'donation-receipts',
      },
      {
        title: 'Follow up with donors',
        body: 'Use a donation trigger to create a task for a personal thank-you. Ask separately for permission to send fundraising newsletters.',
        doc: 'automations',
      },
    ],
  },
  '/features/events': {
    gate: 'volunteers',
    sections: [
      {
        title: 'Open registration',
        body: 'In Events, add a new event. Enter the location and time, leave ticket types empty for free registration and share the public link with guests.',
        doc: 'events-shifts',
      },
      {
        title: 'Staff the event',
        body: 'Create separate volunteer shifts for setup, registration and cleanup. Share the signup link for each shift so volunteers can choose the time that works for them.',
        doc: 'events-shifts',
      },
      {
        title: 'Organize regular volunteers',
        body: 'Use a team for people who help throughout the year. A team roster tells you whom to ask, while shift signups tell you who agreed to come this Saturday.',
        doc: 'teams',
      },
      {
        title: 'Check attendance',
        body: 'Compare registrations with attendance after the event. A staff member can also look up a guest’s past events on their profile. Volunteer access to mobile field assignments requires Movement.',
        doc: 'person-profile',
      },
    ],
  },
};

/** The tools on the Features page that have no large section of their own. */
const EXTRAS = [
  {
    title: 'Keep families together',
    body: 'People at one address are in the same household, and each has their own phone number, email preferences and history.',
    link: { label: 'Contacts and households', path: '/features/contacts' },
    border: 'border-mint',
  },
  {
    title: 'Deliver yard signs',
    body: 'Group the requests into outings, assign volunteers and see which stops were missed.',
    link: { label: 'Yard signs and deliveries', path: '/deliveries' },
    border: 'border-primary',
  },
  {
    title: 'Look up a riding or ward',
    body: 'Check whether we have a map for your area. If we don’t, you can import one or draw it.',
    link: { label: 'Ridings and districts', path: '/districts' },
    border: 'border-sky',
  },
  {
    title: 'Bring your list with you',
    body: 'Export a CSV from what you use now, and check which fields will carry over.',
    link: { label: 'Importing your contacts', path: '/switch' },
    border: 'border-night',
  },
] as const;

@Component({
  selector: 'pc-feature-page',
  imports: [
    SiteHeader,
    SiteFooter,
    RouterLink,
    BrowserFrame,
    AudienceBar,
    NetworkHero,
    FeatureTiles,
    ChatBand,
    FieldBand,
    ClosingBand,
  ],
  templateUrl: './feature-page.html',
})
export class FeaturePage {
  private readonly path = inject(ActivatedRoute).snapshot.routeConfig?.path;
  protected readonly feature = CORE_FEATURES.find((item) => item.href === '/' + this.path);
  protected readonly guide = this.feature && this.feature.href !== '/canvassing' ? DETAILS[this.feature.href] : null;
  protected readonly plan = this.guide?.gate
    ? PLANS_BY_KEY[GATED_FEATURES[this.guide.gate].minPlan].name + ' and above'
    : this.feature?.href === '/features/email'
      ? 'Newsletters on Free. Forms and automations on Grassroots and above'
      : 'All plans, including Free';
  protected readonly tiles = { ...HOME_STORY.tiles, heading: 'Look after volunteers, donations and newsletters' };
  protected readonly chat = HOME_STORY.chat;
  protected readonly field = HOME_STORY.field;
  protected readonly closing = HOME_STORY.closing;
  protected readonly extras = EXTRAS;
  protected readonly guideBorders = ['border-sky', 'border-primary', 'border-mint', 'border-night'];
}
