import type { OrgMode } from '@common';

import type { PageStory, RecordQuestion, RecordStep } from './story-types';

/*
 * The homepage and the four audience pages show the same sections. Only the samples below
 * change, so that they sound like that kind of organization. Every person here is made up.
 * The lines about the plans have to match GATED_FEATURES in libs/common/src/lib/billing/plans.ts.
 */
interface Samples {
  /** What Elena wrote about in spring, and what is left to do about it. */
  readonly email: string;
  readonly task: string;
  readonly welcome: string;
  /** What she does in December. The office leaves donations to the campaign. */
  readonly december: RecordStep;
  readonly questions: readonly [RecordQuestion, RecordQuestion, RecordQuestion];
  readonly shift: string;
  readonly event: string;
  readonly question: string;
  readonly answer: string;
  readonly field: {
    readonly heading: string;
    readonly visit: string;
    readonly answer: string;
  };
  readonly movement: string;
  readonly campaign: string;
}

const GIVES: RecordStep = {
  when: 'December',
  label: 'Donor',
  event: 'She gives $50 online',
  result: 'When you thank her, you can see everything she did for you this year.',
  link: { label: 'Donations', path: '/features/fundraising' },
};

/* Every rule below is a field in the list builder: check list-rule-fields.ts before adding one. */
const LAPSED_DONORS: RecordQuestion = {
  question: 'Who last gave more than a year ago?',
  rules: ['Last donation: more than 365 days ago'],
  next: 'Write to them about what you’ve done since.',
};
const READERS: RecordQuestion = {
  question: 'Who reads our newsletters but has never volunteered?',
  rules: ['Opened a newsletter in the last 30 days', 'Has never taken a shift'],
  next: 'Invite them to a shift.',
};
const DOORS: RecordQuestion = {
  question: 'Which homes haven’t we visited in two months?',
  rules: ['Last door knock: more than 60 days ago, or never'],
  next: 'Send a volunteer there this weekend.',
};
const GUESTS: RecordQuestion = {
  question: 'Who comes to our events but has never volunteered?',
  rules: ['Registered for an event in the last 90 days', 'Has never taken a shift'],
  next: 'Ask them to help at the next one.',
};

const GENERAL: Samples = {
  email: 'a broken streetlight',
  task: 'call the city',
  welcome: 'Thanks for signing up!',
  shift: 'food drive',
  event: 'your town hall',
  december: GIVES,
  questions: [READERS, LAPSED_DONORS, DOORS],
  question: 'The streetlight’s out again.',
  answer: 'Thanks, I’ve reported it. A crew is coming on Thursday.',
  field: {
    heading: 'You can canvass without a signal',
    visit: 'She asks a volunteer at her door for a yard sign',
    answer: 'Wants a sign',
  },
  movement: 'Adds a shared inbox, so your team can answer email together.',
  campaign: 'Adds canvassing, deliveries and an app for your volunteers.',
};

const AUDIENCE_SAMPLES: Record<OrgMode, Samples> = {
  office: {
    ...GENERAL,
    welcome: 'Welcome to the riding update',
    december: {
      when: 'December',
      label: 'Household',
      event: 'Her daughter Sofia signs up from the same address',
      result: 'They share one household record, which also shows the riding they live in.',
      link: { label: 'Contacts and households', path: '/features/contacts' },
    },
    questions: [
      {
        question: 'Who reads our newsletters but has never come to an event?',
        rules: ['Opened a newsletter in the last 30 days', 'Has never registered for an event'],
        next: 'Invite them to your next town hall.',
      },
      GUESTS,
      DOORS,
    ],
    shift: 'tax clinic',
    field: {
      heading: 'You can go door to door without a signal',
      visit: 'She tells a visitor at her door that she’d like to help',
      answer: 'Wants to volunteer',
    },
    movement: 'Adds a shared inbox for your team, and finds the riding for 500 new addresses a month.',
    campaign: 'Adds door-to-door visits and an app for your volunteers. Keep election work in a separate workspace.',
  },
  campaign: {
    ...GENERAL,
    email: 'your transit plan',
    task: 'send her the details',
    welcome: 'Thanks for joining the campaign!',
    shift: 'door knocking',
    event: 'your campaign kickoff',
    questions: [
      {
        question: 'Which supporters haven’t volunteered yet?',
        rules: ['Support level: Strong', 'Has never taken a shift'],
        next: 'Invite them to knock on doors.',
      },
      LAPSED_DONORS,
      DOORS,
    ],
    question: 'Could I get a yard sign?',
    answer: 'Of course! We’ll drop it off on Thursday.',
    campaign: 'Adds canvassing, yard sign deliveries and an app for your volunteers. Remove it after election day.',
  },
  nonprofit: {
    ...GENERAL,
    email: 'winter coats she’d like to donate',
    task: 'arrange a time to pick them up',
    event: 'your fundraiser',
    question: 'I have a few winter coats to donate.',
    answer: 'Thank you! We can pick them up on Thursday.',
    field: {
      ...GENERAL.field,
      visit: 'She tells a visitor at her door that she’d like to help',
      answer: 'Wants to volunteer',
    },
  },
  church: {
    ...GENERAL,
    email: 'hosting the Bible study',
    task: 'let the group know',
    welcome: 'Welcome! Here’s what’s on this week',
    shift: 'community lunch',
    event: 'your community dinner',
    questions: [GUESTS, READERS, DOORS],
    question: 'I can host the Bible study this week.',
    answer: 'That would be lovely, thank you! I’ll let the group know.',
    field: {
      heading: 'You can make home visits without a signal',
      visit: 'She tells a visitor at her door that she’d like to help',
      answer: 'Wants to volunteer',
    },
    campaign: 'Adds home visits, flyer drop-offs and an app for your volunteers.',
  },
};

function storyWith(samples: Samples): PageStory {
  return {
    record: {
      heading: 'The more you use pplCRM, the better you know Elena',
      intro:
        'Each time she gets in touch or takes part, it’s added to her record. By December, you know much more than her email address.',
      firstName: 'Elena',
      lastName: 'Ramos',
      steps: [
        {
          when: 'March',
          label: 'Subscriber',
          event: 'She signs up for your newsletter',
          result: `She gets your welcome email: “${samples.welcome}”`,
          link: { label: 'Newsletters', path: '/features/email' },
        },
        {
          when: 'April',
          label: 'Caller',
          event: `She writes about ${samples.email}`,
          result: `Her message is on her record, next to the task you made: ${samples.task}. Whoever answers when she calls can see both.`,
          link: { label: 'Inbox and casework', path: '/features/casework' },
        },
        {
          when: 'June',
          label: 'Volunteer',
          event: `She takes a Saturday shift: ${samples.shift}`,
          result: 'Her hours are on her record, so you know who to ask next time.',
          link: { label: 'Volunteers', path: '/features/volunteers' },
        },
        {
          when: 'September',
          label: 'Guest',
          event: `She registers for ${samples.event}`,
          result: 'You check her in at the door, so you know she really came.',
          link: { label: 'Events', path: '/features/events' },
        },
        {
          when: 'October',
          label: 'Neighbour',
          event: samples.field.visit,
          result: `Her answer goes straight onto her record: “${samples.field.answer}”.`,
          link: { label: 'Canvassing', path: '/canvassing' },
        },
        samples.december,
      ],
    },
    questions: { heading: 'Then ask who to talk to next', questions: samples.questions },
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
    plans: {
      grassroots: 'Adds lists, forms, donations, events, volunteer shifts and automated emails.',
      movement: samples.movement,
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
