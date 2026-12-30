import type { OrgMode } from '@common';

import type { PageStory, PersonRole, ShiftRow } from './story-types';

/*
 * The homepage and the four audience pages show the same sections. Only the samples below
 * change, so that they sound like that kind of organization. Every person here is made up.
 * The plan note says which plan the tools need: keep it in step with GATED_FEATURES in
 * libs/common/src/lib/billing/plans.ts.
 */
interface Samples {
  /** What Elena wrote last week, and what is left to do about it. */
  readonly email: string;
  readonly task: string;
  readonly welcome: string;
  /** Replaces the donor role on the office page: an office leaves donations to the campaign. */
  readonly riding?: PersonRole;
  readonly shifts: readonly [string, string, string];
  readonly event: { readonly name: string; readonly heading: string };
  readonly question: string;
  readonly answer: string;
  readonly field: { readonly heading: string; readonly answer: string; readonly plan: string };
  readonly donations: string;
  readonly newsletter: string;
  readonly campaign: string;
}

const GENERAL: Samples = {
  email: 'Streetlight out on Cooper',
  task: 'Follow up with the city',
  welcome: 'Thanks for signing up!',
  shifts: ['Food drive', 'Front desk', 'Clean-up'],
  event: { name: 'Winter town hall', heading: 'She registered for the town hall, and she came' },
  question: 'The streetlight’s out again.',
  answer: 'Thanks, I’ve reported it. A crew is coming on Thursday.',
  field: { heading: 'You can canvass without a signal', answer: 'Wants a sign', plan: 'Canvassing is' },
  donations: 'People can give once or every month through Stripe. Each gift shows up on the donor’s record.',
  newsletter: 'What we got done this month',
  campaign: 'Adds canvassing, deliveries and an app for your volunteers.',
};

const AUDIENCE_SAMPLES: Record<OrgMode, Samples> = {
  office: {
    ...GENERAL,
    welcome: 'Welcome to the riding update',
    riding: {
      label: 'Resident',
      heading: 'You can see which riding she lives in',
      art: { kind: 'home', address: '174 Cooper Street', tags: ['Elena', 'Ottawa Centre'] },
      link: { label: 'Ridings and districts', path: '/districts' },
    },
    shifts: ['Tax clinic', 'Front desk', 'Clean-up'],
    field: {
      heading: 'You can go door to door without a signal',
      answer: 'Wants to volunteer',
      plan: 'Door-to-door visits are',
    },
    donations:
      'Set up a separate workspace for your campaign, and keep its donations away from your office’s casework. People can give through Stripe.',
    newsletter: 'Your December riding update',
    campaign: 'Adds door-to-door visits and an app for your volunteers. Add it for as many months as you need.',
  },
  campaign: {
    ...GENERAL,
    email: 'I’d like a yard sign on Cooper',
    task: 'Drop off her sign',
    welcome: 'Thanks for joining the campaign!',
    shifts: ['Door knocking', 'Phone calls', 'Sign delivery'],
    event: { name: 'Campaign kickoff', heading: 'She registered for the kickoff, and she came' },
    question: 'Could I get a yard sign?',
    answer: 'Of course! We’ll drop it off on Thursday.',
    newsletter: 'Three weeks to go',
    campaign: 'Adds canvassing, yard sign deliveries and an app for your volunteers. Remove it after election day.',
  },
  nonprofit: {
    ...GENERAL,
    email: 'I have winter coats to donate',
    task: 'Arrange a time to pick them up',
    event: { name: 'Winter fundraiser', heading: 'She registered for the fundraiser, and she came' },
    question: 'I have a few winter coats to donate.',
    answer: 'Thank you! We can pick them up on Thursday.',
    field: { ...GENERAL.field, answer: 'Wants to volunteer' },
    newsletter: 'You helped fill the pantry',
  },
  church: {
    ...GENERAL,
    email: 'I can host the Bible study on Cooper',
    task: 'Let the group know',
    welcome: 'Welcome! Here’s what’s on this week',
    shifts: ['Community lunch', 'Front desk', 'Clean-up'],
    event: { name: 'Christmas concert', heading: 'She registered for the concert, and she came' },
    question: 'I can host the Bible study this week.',
    answer: 'That would be lovely, thank you! I’ll let the group know.',
    field: {
      heading: 'You can make home visits without a signal',
      answer: 'Wants to volunteer',
      plan: 'Home visits are',
    },
    newsletter: 'This Sunday at church',
    campaign: 'Adds home visits, flyer drop-offs and an app for your volunteers.',
  },
};

function storyWith(samples: Samples): PageStory {
  const [morning, afternoon, evening] = samples.shifts;
  const shifts: readonly ShiftRow[] = [
    { name: morning, time: 'Saturday, 10 am', people: ['ER', 'HB', 'JB'], open: 0 },
    { name: afternoon, time: 'Saturday, 1 pm', people: ['KL'], open: 1 },
    { name: evening, time: 'Saturday, 4 pm', people: ['GA', 'TA'], open: 2 },
  ];
  const donor: PersonRole = {
    label: 'Donor',
    heading: 'Check what she’s given before you call to thank her',
    art: {
      kind: 'gifts',
      label: 'Elena’s sample giving history: the same gift for five months, then a larger one in December',
    },
    link: { label: 'Donations and receipts', path: '/features/fundraising' },
  };
  return {
    person: {
      heading: 'You know Elena a few different ways',
      intro: 'Maybe she called last week, and she helped out in the spring. In pplCRM, it’s all on one record.',
      firstName: 'Elena',
      lastName: 'Ramos',
      roles: [
        {
          label: 'Caller',
          heading: 'When she calls, you can see what she wrote last week',
          art: {
            kind: 'rows',
            rows: [
              { text: samples.email, tag: 'Email' },
              { text: 'Prefers a call after 5', tag: 'Note' },
              { text: samples.task, tag: 'Open task', look: 'highlight' },
            ],
          },
          link: { label: 'Inbox and casework', path: '/features/casework' },
        },
        {
          label: 'Subscriber',
          heading: 'When she joins your list, she gets a welcome email',
          art: { kind: 'email', to: 'Elena Ramos', subject: samples.welcome },
          link: { label: 'Email and newsletters', path: '/features/email' },
        },
        samples.riding ?? donor,
        {
          label: 'Volunteer',
          heading: 'She signed up for Saturday morning',
          art: {
            kind: 'rows',
            rows: [
              { text: '10 am · ' + morning, tag: 'Elena', look: 'highlight' },
              { text: '1 pm · ' + afternoon, tag: 'Kenneth' },
              { text: '4 pm · ' + evening, tag: 'Open', look: 'open' },
            ],
          },
          link: { label: 'Volunteers and shifts', path: '/features/volunteers' },
        },
        {
          label: 'Guest',
          heading: samples.event.heading,
          art: { kind: 'ticket', event: samples.event.name, guest: 'Elena Ramos', status: 'Checked in' },
          link: { label: 'Events and guest lists', path: '/features/events' },
        },
        {
          label: 'Neighbour',
          heading: 'Miguel and Sofia live there too',
          art: { kind: 'home', address: '174 Cooper Street', tags: ['Elena', 'Miguel', 'Sofia'] },
          link: { label: 'Contacts and households', path: '/features/contacts' },
        },
      ],
    },
    chat: {
      quote: 'Did anyone get back to Elena?',
      body: 'Connect your Gmail or Outlook mailbox, and everyone on your team can see who’s looking after each message.',
      link: { label: 'See the shared inbox', path: '/features/casework' },
      question: { from: 'Elena', text: samples.question },
      between: 'Assigned to Priya',
      answer: { from: 'Priya', text: samples.answer },
      result: 'Yes, Priya did.',
    },
    field: { heading: samples.field.heading, answer: samples.field.answer },
    tiles: {
      heading: 'Volunteers, donations and newsletters, too',
      tiles: [
        {
          tone: 'night',
          label: 'Volunteer shifts',
          heading: 'See who’s coming on Saturday',
          body: 'Post your shifts and share the link. As people sign up, you can see which spots are still open.',
          link: { label: 'See volunteers', path: '/features/volunteers' },
          art: { kind: 'shifts', shifts },
        },
        {
          tone: 'mint',
          label: 'Donations',
          heading: 'Take donations online',
          body: samples.donations,
          link: { label: 'See donations', path: '/features/fundraising' },
          art: { kind: 'chart', caption: 'Sample donations by month' },
        },
        {
          tone: 'mist',
          label: 'Newsletters',
          heading: 'Tell people what you’ve been up to',
          body: 'Write your newsletter and send it now or schedule it for later. Afterwards, you can check whether it was delivered.',
          link: { label: 'See newsletters', path: '/features/email' },
          art: { kind: 'email', subject: samples.newsletter },
        },
      ],
      planNote: `Every plan includes newsletters. Donations, volunteer shifts and automatic welcome emails start with Grassroots. The shared inbox is part of Movement. ${samples.field.plan} part of the Campaign add-on.`,
    },
    plans: {
      grassroots: 'Adds forms, donations, volunteer shifts and automated emails.',
      movement: 'Adds a shared inbox, so your team can answer email together.',
      campaign: samples.campaign,
    },
    closing: {
      heading: 'Have a look around first',
      body: 'Your workspace comes with sample contacts, so you can try things out before you add your own list.',
    },
  };
}

export const HOME_STORY = storyWith(GENERAL);
export const AUDIENCE_STORIES: Record<OrgMode, PageStory> = {
  office: storyWith(AUDIENCE_SAMPLES.office),
  campaign: storyWith(AUDIENCE_SAMPLES.campaign),
  nonprofit: storyWith(AUDIENCE_SAMPLES.nonprofit),
  church: storyWith(AUDIENCE_SAMPLES.church),
};
