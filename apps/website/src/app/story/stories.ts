import type { OrgMode } from '@common';

import type { FeaturesStory, PageStory, RecordQuestion, RecordStep, StoryBand } from './story-types';

/*
 * The homepage and the four audience pages are made of the same sections. Each page shows the ones its
 * organization uses, with a year of that organization's own work. Every person here is made up.
 *
 * Check before changing a line (pplcrm-website-claims):
 * - The plans: GATED_FEATURES in libs/common/src/lib/billing/plans.ts. Lists, forms, donations, events and
 *   shifts start with Grassroots, the shared inbox is Movement, canvassing and deliveries are the add-on.
 * - Answers at the door go onto the record by themselves. Staff make tasks and enter shift hours.
 * - An office has donations switched off until it turns them on, so its page leaves them out.
 * - Canvassing and deliveries are switched off for non-profits and churches (ORG_MODE_MODULE_DEFAULTS).
 */
interface Samples {
  readonly bands: readonly StoryBand[];
  readonly features: FeaturesStory;
  /** Where the year ends, in the introduction: "by December". */
  readonly ending: string;
  readonly steps: readonly [RecordStep, RecordStep, RecordStep, RecordStep, RecordStep, RecordStep];
  readonly questions: readonly [RecordQuestion, RecordQuestion, RecordQuestion];
  readonly inbox: string;
  readonly question: string;
  readonly answer: string;
  readonly field: { readonly heading: string; readonly answer: string };
  readonly movement: string;
  readonly campaign: string;
}

const LINKS = {
  newsletters: { label: 'Newsletters', path: '/features/email' },
  inbox: { label: 'Inbox and casework', path: '/features/casework' },
  calls: { label: 'Logging a call', path: '/docs/activity-log' },
  volunteers: { label: 'Volunteers', path: '/features/volunteers' },
  events: { label: 'Events', path: '/features/events' },
  canvassing: { label: 'Canvassing', path: '/canvassing' },
  deliveries: { label: 'Yard signs', path: '/deliveries' },
  donations: { label: 'Donations', path: '/features/fundraising' },
  households: { label: 'Contacts and households', path: '/features/contacts' },
  forms: { label: 'Forms', path: '/features/forms' },
} as const;

const subscribes = (when: string, welcome: string): RecordStep => ({
  when,
  label: 'Subscriber',
  event: 'She signs up for your newsletter',
  result: `Her record starts here, and she gets your welcome email: “${welcome}”`,
  link: LINKS.newsletters,
});
const writes = (when: string, label: string, about: string, task: string): RecordStep => ({
  when,
  label,
  event: `She writes ${about}`,
  result: `Her email is on her record beside the task you made: ${task}. Whoever answers when she phones can see both.`,
  link: LINKS.inbox,
});
const volunteers = (when: string, shift: string, next: string): RecordStep => ({
  when,
  label: 'Volunteer',
  event: `She takes a Saturday shift: ${shift}`,
  result: `Her hours are on her record, so you know who to ask ${next}.`,
  link: LINKS.volunteers,
});
const attends = (when: string, event: string): RecordStep => ({
  when,
  label: 'Guest',
  event: `She registers for ${event}`,
  result: 'You check her in at the door from a phone, so you know she came.',
  link: LINKS.events,
});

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

const ALL_GROUPS = ['People', 'Outreach', 'Events & giving', 'In the field'] as const;
const PLAN_MARKS = 'Each one is marked with the plan it needs.';

const GENERAL: Samples = {
  bands: ['chat', 'record', 'questions', 'features'],
  features: {
    heading: 'One subscription covers all of this',
    intro: `These take the place of a newsletter tool, a donation page, a sign-up sheet, a help desk and a canvassing app. ${PLAN_MARKS}`,
    groups: ALL_GROUPS,
    without: [],
    more: '',
  },
  ending: 'by December',
  steps: [
    subscribes('March', 'Thanks for signing up!'),
    writes('April', 'Caller', 'about a broken streetlight', 'call the city'),
    volunteers('June', 'food drive', 'next time'),
    attends('September', 'your town hall'),
    {
      when: 'October',
      label: 'Neighbour',
      event: 'She asks a volunteer at her door for a yard sign',
      result: 'The volunteer taps her answer on a phone. It’s on her record as soon as the phone is back online.',
      link: LINKS.canvassing,
    },
    {
      when: 'December',
      label: 'Donor',
      event: 'She gives $50 online',
      result: 'When you thank her, you can see everything she did for you this year.',
      link: LINKS.donations,
    },
  ],
  questions: [READERS, LAPSED_DONORS, DOORS],
  inbox:
    'Connect your Gmail or Outlook mailbox, and everyone on your team can see who’s looking after each message. The shared inbox is part of Movement.',
  question: 'The streetlight’s out again.',
  answer: 'Thanks, I’ve reported it. A crew is coming on Thursday.',
  field: { heading: 'You can canvass without a signal', answer: 'Wants a sign' },
  movement: 'Adds a shared inbox, so your team can answer email together.',
  campaign: 'Adds canvassing, deliveries and an app for your volunteers.',
};

const AUDIENCE_SAMPLES: Record<OrgMode, Samples> = {
  office: {
    ...GENERAL,
    bands: ['chat', 'record', 'questions', 'features'],
    features: {
      heading: 'What a constituency office gets',
      intro: `Casework runs through the shared inbox, tasks and each resident’s record. ${PLAN_MARKS}`,
      groups: ALL_GROUPS,
      without: ['/features/fundraising', '/deliveries'],
      more: 'Donations are switched off for offices until you turn them on.',
    },
    steps: [
      subscribes('March', 'Welcome to the riding update'),
      writes('April', 'Case', 'about a broken streetlight', 'call the city'),
      {
        when: 'May',
        label: 'Caller',
        event: 'She phones to say it’s still out',
        result:
          'A colleague logs the call on her record and sees that the task is due on Friday. Elena doesn’t have to explain it twice.',
        link: LINKS.calls,
      },
      volunteers('June', 'tax clinic', 'next year'),
      attends('September', 'your town hall'),
      {
        when: 'December',
        label: 'Household',
        event: 'Her daughter Sofia signs up from the same address',
        result: 'They share one household record, which also shows the riding they live in.',
        link: LINKS.households,
      },
    ],
    questions: [
      {
        question: 'Who reads our newsletters but has never come to an event?',
        rules: ['Opened a newsletter in the last 30 days', 'Has never registered for an event'],
        next: 'Invite them to your next town hall.',
      },
      {
        question: 'Who has told us they care about transit?',
        rules: ['Issues: Transit reliability'],
        next: 'Tell them about the new bus route.',
      },
      GUESTS,
    ],
    inbox:
      'Connect the office’s Gmail or Outlook mailbox. Each message shows who owns it and when the first reply is due, so a colleague can pick it up while you’re away. The shared inbox is part of Movement.',
    movement: 'Has the shared inbox, and shows the riding when you open a household, for 500 new addresses a month.',
    campaign: 'Adds door-to-door visits and an app for your volunteers. Keep election work in a separate workspace.',
  },
  campaign: {
    ...GENERAL,
    bands: ['field', 'record', 'questions', 'features'],
    features: {
      heading: 'What a campaign gets',
      intro: `Your canvassers, sign crew, fundraisers and email all work from the same voter list. ${PLAN_MARKS}`,
      groups: ['In the field', 'People', 'Outreach', 'Events & giving'],
      without: [],
      more: '',
    },
    ending: 'by election day',
    steps: [
      subscribes('May', 'Thanks for joining the campaign!'),
      {
        when: 'June',
        label: 'Supporter',
        event: 'She tells a canvasser at her door that she’ll vote for you',
        result:
          'The canvasser taps her answer on a phone. Her support level is on her record as soon as the phone is back online.',
        link: LINKS.canvassing,
      },
      {
        when: 'July',
        label: 'Sign request',
        event: 'She asks for a yard sign',
        result: 'The request is waiting for your sign crew, who mark it delivered from the driveway.',
        link: LINKS.deliveries,
      },
      {
        when: 'August',
        label: 'Donor',
        event: 'She gives $50 online',
        result: 'When you thank her, you can see the door knock and the sign as well.',
        link: LINKS.donations,
      },
      volunteers('September', 'door knocking', 'on election day'),
      attends('October', 'your election night party'),
    ],
    questions: [
      {
        question: 'Which supporters haven’t volunteered yet?',
        rules: ['Support level: Strong', 'Has never taken a shift'],
        next: 'Invite them to knock on doors.',
      },
      DOORS,
      LAPSED_DONORS,
    ],
    question: 'Could I get a yard sign?',
    answer: 'Of course! We’ll drop it off on Thursday.',
    campaign: 'Has canvassing, lawn sign deliveries and an app for your volunteers. Remove it after election day.',
  },
  nonprofit: {
    ...GENERAL,
    bands: ['record', 'questions', 'features'],
    features: {
      heading: 'What a non-profit gets',
      intro: `Donors, volunteers, guests and subscribers are the same people, so they’re on the same list. ${PLAN_MARKS}`,
      groups: ['Events & giving', 'Outreach', 'People'],
      without: [],
      more: 'Door-to-door visits and flyer drop-offs are there too, with the Campaign add-on.',
    },
    steps: [
      subscribes('March', 'Thanks for signing up!'),
      {
        when: 'April',
        label: 'Donor',
        event: 'She gives $50 online',
        result: 'The gift goes on the record you already have for her, so you don’t end up with two Elenas.',
        link: LINKS.donations,
      },
      volunteers('June', 'food drive', 'next time'),
      attends('September', 'your fundraiser'),
      {
        when: 'November',
        label: 'Monthly donor',
        event: 'She starts giving $25 a month',
        result: 'Each month’s gift is added to her record with the rest of her giving.',
        link: LINKS.donations,
      },
      writes('December', 'Caller', 'to offer some winter coats', 'arrange a time to pick them up'),
    ],
    questions: [LAPSED_DONORS, READERS, GUESTS],
    question: 'I have a few winter coats to donate.',
    answer: 'Thank you! We can pick them up on Thursday.',
  },
  church: {
    ...GENERAL,
    bands: ['record', 'questions', 'features'],
    features: {
      heading: 'What a church gets',
      intro: `The directory, giving, serving teams and events all use the same family records. ${PLAN_MARKS}`,
      groups: ['People', 'Events & giving', 'Outreach'],
      without: [],
      more: 'Home visits and drop-offs are there too, with the Campaign add-on.',
    },
    steps: [
      {
        when: 'March',
        label: 'Visitor',
        event: 'She fills in your welcome form on her first Sunday',
        result: 'Her answers start her record, and she gets your welcome email: “Here’s what’s on this week”',
        link: LINKS.forms,
      },
      {
        when: 'April',
        label: 'Family',
        event: 'Her daughter Sofia signs up from the same address',
        result: 'They share one household record, so the directory shows the family together.',
        link: LINKS.households,
      },
      volunteers('June', 'community lunch', 'next time'),
      attends('September', 'your community dinner'),
      writes('October', 'Host', 'to offer to host the Bible study', 'let the group know'),
      {
        when: 'December',
        label: 'Giver',
        event: 'She gives $50 online',
        result: 'Her giving for the year is in one place when you prepare year-end statements.',
        link: LINKS.donations,
      },
    ],
    questions: [GUESTS, READERS, LAPSED_DONORS],
    question: 'I can host the Bible study this week.',
    answer: 'That would be lovely, thank you! I’ll let the group know.',
    campaign: 'Adds home visits, flyer drop-offs and an app for your volunteers.',
  },
};

function storyWith(samples: Samples): PageStory {
  return {
    bands: samples.bands,
    features: samples.features,
    record: {
      heading: 'One record follows Elena all year',
      intro: `With separate tools, each of these would be kept somewhere different. Here they’re added to the same record, so ${samples.ending} you know much more than her email address.`,
      firstName: 'Elena',
      lastName: 'Ramos',
      steps: samples.steps,
    },
    questions: {
      heading: 'Then ask who to talk to next',
      intro:
        'Because it’s all on one record, a list can combine things that separate tools keep apart. Lists start with Grassroots, and each one updates before a newsletter goes out.',
      questions: samples.questions,
    },
    chat: {
      quote: 'Did anyone get back to Elena?',
      body: samples.inbox,
      link: { label: 'See the shared inbox', path: '/features/casework' },
      question: { from: 'Elena', text: samples.question },
      between: 'Assigned to Priya',
      answer: { from: 'Priya', text: samples.answer },
      result: 'Yes, Priya did.',
    },
    field: {
      heading: samples.field.heading,
      body: 'Open your route before you head out. Your visits are saved on your phone. When you’re back online, each answer is added to that person’s record.',
      answer: samples.field.answer,
    },
    plans: {
      movement: samples.movement,
      campaign: samples.campaign,
    },
    closing: {
      heading: 'Try it with sample contacts',
      body: 'Your workspace opens with sample contacts, so you can try things before you add your own list. We review beta signups first, so there can be a wait. To see it sooner, ask us for a walkthrough.',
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
