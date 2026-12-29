import type { OrgMode } from '@common';

import type { PageStory, StoryArt } from './story-types';

/*
 * The copy and sample records of the homepage and the four audience pages. Every person here
 * is made up. Each page's `planNote` says which plan its tools need: keep it in step with
 * FEATURE_MATRIX in libs/common/src/lib/billing/plans.ts.
 */

const CASEWORK = { label: 'Inbox and casework', path: '/features/casework' } as const;
const NEWSLETTERS = { label: 'Email and newsletters', path: '/features/email' } as const;
const DONATIONS = { label: 'Donations and receipts', path: '/features/fundraising' } as const;
const VOLUNTEERS = { label: 'Volunteers and shifts', path: '/features/events' } as const;
const EVENTS = { label: 'Events and guest lists', path: '/features/events' } as const;
const HOUSEHOLDS = { label: 'Contacts and households', path: '/features/contacts' } as const;

const SEE_VOLUNTEERS = { label: 'See volunteers', path: '/features/events' } as const;
const SEE_DONATIONS = { label: 'See donations', path: '/features/fundraising' } as const;
const SEE_NEWSLETTERS = { label: 'See newsletters', path: '/features/email' } as const;

const DONATIONS_CHART: StoryArt = { kind: 'chart', caption: 'Sample donations by month' };

export const HOME_STORY: PageStory = {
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
            { text: 'Streetlight out on Cooper', tag: 'Email' },
            { text: 'Prefers a call after 5', tag: 'Note' },
            { text: 'Follow up with the city', tag: 'Open task', look: 'highlight' },
          ],
        },
        link: CASEWORK,
      },
      {
        label: 'Subscriber',
        heading: 'When she joins your list, she gets a welcome email',
        art: { kind: 'email', to: 'Elena Ramos', subject: 'Thanks for signing up!' },
        link: NEWSLETTERS,
      },
      {
        label: 'Donor',
        heading: 'Check what she’s given before you call to thank her',
        art: {
          kind: 'gifts',
          label: 'Elena’s sample giving history: the same gift for five months, then a larger one in December',
        },
        link: DONATIONS,
      },
      {
        label: 'Volunteer',
        heading: 'She signed up for Saturday morning',
        art: {
          kind: 'rows',
          rows: [
            { text: '10 am · Food drive', tag: 'Elena', look: 'highlight' },
            { text: '1 pm · Front desk', tag: 'Kenneth' },
            { text: '4 pm · Clean-up', tag: 'Open', look: 'open' },
          ],
        },
        link: VOLUNTEERS,
      },
      {
        label: 'Guest',
        heading: 'She registered for the town hall, and she came',
        art: { kind: 'ticket', event: 'Winter town hall', guest: 'Elena Ramos', status: 'Checked in' },
        link: EVENTS,
      },
      {
        label: 'Neighbour',
        heading: 'Miguel and Sofia live there too',
        art: { kind: 'home', address: '174 Cooper Street', tags: ['Elena', 'Miguel', 'Sofia'] },
        link: HOUSEHOLDS,
      },
    ],
  },
  chat: {
    quote: 'Did anyone get back to Elena?',
    body: 'Connect your Gmail or Outlook mailbox, and everyone on your team can see who’s looking after each message.',
    link: { label: 'See the shared inbox', path: '/features/casework' },
    question: { from: 'Elena', text: 'The streetlight’s out again.' },
    between: 'Assigned to Priya',
    answer: { from: 'Priya', text: 'Thanks, I’ve reported it. A crew is coming on Thursday.' },
    result: 'Yes, Priya did.',
  },
  tiles: {
    heading: 'Volunteers, donations and newsletters, too',
    tiles: [
      {
        tone: 'night',
        label: 'Volunteer shifts',
        heading: 'See who’s coming on Saturday',
        body: 'Post your shifts and share the link. As people sign up, you can see which spots are still open.',
        link: SEE_VOLUNTEERS,
        art: {
          kind: 'shifts',
          shifts: [
            { name: 'Food drive', time: 'Saturday, 10 am', people: ['ER', 'HB', 'JB'], open: 0 },
            { name: 'Front desk', time: 'Saturday, 1 pm', people: ['KL'], open: 1 },
            { name: 'Clean-up', time: 'Saturday, 4 pm', people: ['GA', 'TA'], open: 2 },
          ],
        },
      },
      {
        tone: 'mint',
        label: 'Donations',
        heading: 'Take donations online',
        body: 'People can give once or every month through Stripe. Each gift shows up on the donor’s record.',
        link: SEE_DONATIONS,
        art: DONATIONS_CHART,
      },
      {
        tone: 'mist',
        label: 'Newsletters',
        heading: 'Tell people what you’ve been up to',
        body: 'Write your newsletter and send it now or schedule it for later. Afterwards, you can check whether it was delivered.',
        link: SEE_NEWSLETTERS,
        art: { kind: 'email', subject: 'What we got done this month' },
      },
    ],
    planNote:
      'Every plan includes newsletters. The shared inbox, donations, volunteer shifts and automatic welcome emails start with Grassroots. Canvassing is part of Movement.',
  },
  plans: {
    grassroots: 'Adds the shared inbox, forms, donations and volunteer shifts.',
    movement: 'Adds maps, canvassing and deliveries.',
  },
  closing: {
    heading: 'Have a look around first',
    body: 'Your workspace comes with sample contacts, so you can try things out before you add your own list.',
  },
};

const OFFICE_STORY: PageStory = {
  person: {
    heading: 'Kevin has written, called and dropped by',
    intro: 'His emails, calls and open cases are on one record, so anyone in the office can help him.',
    firstName: 'Kevin',
    lastName: 'O’Brien',
    roles: [
      {
        label: 'Letter writer',
        heading: 'He wrote in, and Carlos is looking after it',
        art: {
          kind: 'rows',
          rows: [
            { text: 'Parking pilot on Frank Street', tag: 'Email' },
            { text: 'Carlos', tag: 'Assigned to' },
            { text: 'First reply', tag: 'Due in 8 hours', look: 'highlight' },
          ],
        },
        link: CASEWORK,
      },
      {
        label: 'Subscriber',
        heading: 'When he joins your list, he gets a welcome email',
        art: { kind: 'email', to: 'Kevin O’Brien', subject: 'Welcome to the riding update' },
        link: NEWSLETTERS,
      },
      {
        label: 'Guest',
        heading: 'He signed up for the tax clinic',
        art: { kind: 'ticket', event: 'Saturday tax clinic', guest: 'Kevin O’Brien', status: 'Registered' },
        link: EVENTS,
      },
      {
        label: 'Volunteer',
        heading: 'He’s helping at the town hall',
        art: {
          kind: 'rows',
          rows: [
            { text: '5 pm · Set-up', tag: 'Kevin', look: 'highlight' },
            { text: '6 pm · Welcome table', tag: 'Devon' },
            { text: '8 pm · Clean-up', tag: 'Open', look: 'open' },
          ],
        },
        link: VOLUNTEERS,
      },
      {
        label: 'Resident',
        heading: 'You can see which riding he lives in',
        art: { kind: 'home', address: '18 Frank Street', tags: ['Kevin', 'Ottawa Centre'] },
        link: { label: 'Ridings and districts', path: '/districts' },
      },
      {
        label: 'Caller',
        heading: 'When he calls back, you can see the last reply',
        art: {
          kind: 'rows',
          rows: [
            { text: 'Asked about the pilot', tag: 'Call' },
            { text: 'Sent the meeting date', tag: 'Email' },
            { text: 'Call him on Friday', tag: 'Open task', look: 'highlight' },
          ],
        },
        link: CASEWORK,
      },
    ],
  },
  chat: {
    quote: 'I already explained this to Carlos.',
    body: 'Calls, emails and tasks are on the resident’s record, so whoever covers the desk can pick up the case.',
    link: { label: 'See casework', path: '/features/casework' },
    question: { from: 'Kevin', text: 'Any news on my application?' },
    between: 'Carlos is away, so Priya opens the record',
    answer: { from: 'Priya', text: 'They need one more document. I’ll call you on Friday.' },
    result: 'Kevin only had to explain it once',
  },
  tiles: {
    heading: 'Newsletters, clinics and volunteers',
    tiles: [
      {
        tone: 'mist',
        label: 'Newsletters',
        heading: 'Send your riding update',
        body: 'Write to the residents who signed up. You can schedule it ahead of time and check what was delivered.',
        link: SEE_NEWSLETTERS,
        art: { kind: 'email', subject: 'Your December riding update' },
      },
      {
        tone: 'night',
        label: 'Volunteer shifts',
        heading: 'Find helpers for the tax clinic',
        body: 'Share a sign-up link for each shift and see who’s coming.',
        link: SEE_VOLUNTEERS,
        art: {
          kind: 'shifts',
          shifts: [
            { name: 'Tax clinic', time: 'Saturday, 10 am', people: ['DC', 'JL'], open: 1 },
            { name: 'Town hall', time: 'Tuesday, 6 pm', people: ['KO'], open: 2 },
          ],
        },
      },
      {
        tone: 'mint',
        label: 'Separate workspaces',
        heading: 'Keep campaign donations separate',
        body: 'Do your election work in a second workspace, with its own contacts, staff and plan.',
        link: { label: 'See pplCRM for campaigns', path: '/for/campaigns' },
        art: {
          kind: 'workspaces',
          spaces: [
            { name: 'Your office', holds: 'Cases, calls and clinics' },
            { name: 'Your campaign', holds: 'Contributions and receipts' },
          ],
        },
      },
    ],
    planNote:
      'Every plan includes newsletters and tasks. The shared inbox, registration pages, volunteer shifts and automatic welcome emails start with Grassroots. Looking up a resident’s riding needs Movement.',
  },
  plans: {
    grassroots: 'Connect your office mailbox, publish registration forms and set up automatic follow-ups.',
    movement: 'Adds maps of your riding, field visits and deliveries.',
  },
  closing: {
    heading: 'Try the sample inbox',
    body: 'Assign a message and check when the reply is due before you connect your own mailbox.',
  },
};

const CAMPAIGN_STORY: PageStory = {
  person: {
    heading: 'Kenneth might do more than vote for you',
    intro: 'He could ask for a sign, make a donation or come out to canvass. It’s all on his record.',
    firstName: 'Kenneth',
    lastName: 'Liu',
    roles: [
      {
        label: 'Voter',
        heading: 'He and Margaret each have their own record',
        art: { kind: 'home', address: '41 Arlington Avenue', tags: ['Kenneth', 'Margaret'] },
        link: HOUSEHOLDS,
      },
      {
        label: 'Supporter',
        heading: 'On Saturday, he said you have his vote',
        art: {
          kind: 'rows',
          rows: [
            { text: 'Supporter', tag: 'Door visit' },
            { text: 'Cares about transit', tag: 'Note' },
            { text: 'Remind him to vote', tag: 'Open task', look: 'highlight' },
          ],
        },
        link: { label: 'Canvassing', path: '/canvassing' },
      },
      {
        label: 'Donor',
        heading: 'You can see what he’s donated',
        art: {
          kind: 'gifts',
          label: 'Kenneth’s sample donations: the same amount for five months, then a larger one',
        },
        link: DONATIONS,
      },
      {
        label: 'Volunteer',
        heading: 'He’s canvassing on Saturday morning',
        art: {
          kind: 'rows',
          rows: [
            { text: '10 am · Somerset', tag: 'Kenneth', look: 'highlight' },
            { text: '1 pm · Somerset', tag: 'Grace, Tobi' },
            { text: '4 pm · Rideau-Vanier', tag: 'Open', look: 'open' },
          ],
        },
        link: VOLUNTEERS,
      },
      {
        label: 'Subscriber',
        heading: 'He gets your campaign updates',
        art: { kind: 'email', to: 'Kenneth Liu', subject: 'Three weeks to go' },
        link: NEWSLETTERS,
      },
      {
        label: 'Sign host',
        heading: 'He asked for a lawn sign',
        art: {
          kind: 'rows',
          rows: [
            { text: 'Asked at the door', tag: 'Request' },
            { text: 'Sunday’s outing', tag: 'Delivery' },
            { text: 'Sign is up', tag: 'Done', look: 'highlight' },
          ],
        },
        link: { label: 'Yard signs and deliveries', path: '/deliveries' },
      },
    ],
  },
  chat: {
    quote: 'Want a lawn sign?',
    body: 'If they say yes, the request goes on the delivery list. Your drivers can see which signs still need to go out.',
    link: { label: 'See yard signs', path: '/deliveries' },
    question: { from: 'Kenneth', text: 'Sure, put one out front.' },
    between: 'Added to the delivery list',
    answer: { from: 'Siobhan', text: 'Dropped it off. Looks great.' },
    result: 'Sign delivered',
  },
  tiles: {
    heading: 'Volunteers, donations and updates',
    tiles: [
      {
        tone: 'night',
        label: 'Volunteer shifts',
        heading: 'See who’s knocking on Saturday',
        body: 'People pick a shift from your sign-up link. When you assign them a route, they open it on their own phone.',
        link: SEE_VOLUNTEERS,
        art: {
          kind: 'shifts',
          shifts: [
            { name: 'Door knocking', time: 'Saturday, 10 am', people: ['KL', 'GA', 'TA'], open: 1 },
            { name: 'Sign delivery', time: 'Sunday, 1 pm', people: ['PD', 'SD'], open: 0 },
            { name: 'Data entry', time: 'Sunday, 4 pm', people: ['RM'], open: 2 },
          ],
        },
      },
      {
        tone: 'mint',
        label: 'Donations',
        heading: 'Take donations online',
        body: 'Collect donations through Stripe and record the cheques yourself. Check which receipts we support where you are.',
        link: { label: 'Which receipts we support', path: '/docs/donation-receipts' },
        art: DONATIONS_CHART,
      },
      {
        tone: 'mist',
        label: 'Newsletters',
        heading: 'Keep your supporters up to date',
        body: 'Send campaign news to the people who signed up, and check afterwards what was delivered.',
        link: SEE_NEWSLETTERS,
        art: { kind: 'email', subject: 'Saturday’s canvass, and how to join' },
      },
    ],
    planNote:
      'Every plan includes newsletters. Donations, volunteer shifts and forms start with Grassroots. Canvassing, sign deliveries and the volunteer app are part of Movement.',
  },
  plans: {
    grassroots: 'Adds donations, forms, volunteer shifts and the shared inbox.',
    movement: 'Adds canvassing, yard sign deliveries and the volunteer app.',
  },
  closing: {
    heading: 'Practise with sample voters',
    body: 'Look around the field report in the demo. Live canvassing and deliveries need the Movement plan.',
  },
};

const NONPROFIT_STORY: PageStory = {
  person: {
    heading: 'June gives money, and she gives her Saturdays',
    intro: 'Her donations and her volunteer shifts are on the same record.',
    firstName: 'June',
    lastName: 'Benning',
    roles: [
      {
        label: 'Donor',
        heading: 'She gives every month',
        art: {
          kind: 'gifts',
          label: 'June’s sample giving history: the same gift for five months, then a larger one in December',
        },
        link: DONATIONS,
      },
      {
        label: 'Volunteer',
        heading: 'She packs boxes on Saturdays',
        art: {
          kind: 'rows',
          rows: [
            { text: '10 am · Packing', tag: 'June', look: 'highlight' },
            { text: '1 pm · Packing', tag: 'Harold, Colin' },
            { text: '4 pm · Drop-off', tag: 'Open', look: 'open' },
          ],
        },
        link: VOLUNTEERS,
      },
      {
        label: 'Subscriber',
        heading: 'She hears how the food drive went',
        art: { kind: 'email', to: 'June Benning', subject: 'You helped fill the pantry' },
        link: NEWSLETTERS,
      },
      {
        label: 'Guest',
        heading: 'She came to the winter fundraiser',
        art: { kind: 'ticket', event: 'Winter fundraiser', guest: 'June Benning', status: 'Checked in' },
        link: EVENTS,
      },
      {
        label: 'Neighbour',
        heading: 'She and Harold share an address',
        art: { kind: 'home', address: '288 MacLaren Street', tags: ['June', 'Harold'] },
        link: HOUSEHOLDS,
      },
      {
        label: 'Caller',
        heading: 'When she calls, you can see what she asked last time',
        art: {
          kind: 'rows',
          rows: [
            { text: 'Asked about her receipt', tag: 'Call' },
            { text: 'Prefers the phone', tag: 'Note' },
            { text: 'Thank her for Saturday', tag: 'Open task', look: 'highlight' },
          ],
        },
        link: CASEWORK,
      },
    ],
  },
  chat: {
    quote: 'Did anyone thank Eleanor?',
    body: 'Write your thank-you email once. It goes out when someone makes a one-time gift or starts giving monthly.',
    link: { label: 'How automatic emails work', path: '/docs/automations' },
    question: { from: 'Eleanor', text: 'I’ve just sent $50 for the food drive.' },
    between: 'Thank-you email sent',
    answer: { from: 'Your organization', text: 'Thank you, Eleanor. Your gift came through today.' },
    result: 'Sent automatically',
  },
  tiles: {
    heading: 'Donations, volunteers and newsletters',
    tiles: [
      {
        tone: 'mint',
        label: 'Donations',
        heading: 'Let people give every month',
        body: 'Donors can give once or monthly through Stripe. Registered Canadian charities can prepare official receipts for eligible gifts.',
        link: SEE_DONATIONS,
        art: DONATIONS_CHART,
      },
      {
        tone: 'night',
        label: 'Volunteer shifts',
        heading: 'See who’s packing on Saturday',
        body: 'Share the link and people choose a shift. You can see who’s coming and where you’re short.',
        link: SEE_VOLUNTEERS,
        art: {
          kind: 'shifts',
          shifts: [
            { name: 'Morning packing', time: 'Saturday, 9 am', people: ['JB', 'HB', 'CM'], open: 0 },
            { name: 'Afternoon packing', time: 'Saturday, 1 pm', people: ['RM'], open: 2 },
          ],
        },
      },
      {
        tone: 'mist',
        label: 'Newsletters',
        heading: 'Show people what their help did',
        body: 'Write to your supporters now or schedule it for later, and check afterwards what was delivered.',
        link: SEE_NEWSLETTERS,
        art: { kind: 'email', subject: 'What your December gifts did' },
      },
    ],
    planNote:
      'Every plan includes newsletters. Donations, volunteer shifts, event registration and automatic thank-you emails start with Grassroots.',
  },
  plans: {
    grassroots: 'Adds donations, volunteer shifts, forms and automatic emails.',
    movement: 'Adds door-to-door canvassing and deliveries.',
  },
  closing: {
    heading: 'Look through a sample donor record',
    body: 'Your workspace comes with made-up donors and volunteers, so you can try it before you bring in your own.',
  },
};

const CHURCH_STORY: PageStory = {
  person: {
    heading: 'You know Blessing from the choir',
    intro: 'She also gives, helps in the kitchen and brings her family. It’s all on one record.',
    firstName: 'Blessing',
    lastName: 'Okafor',
    roles: [
      {
        label: 'Member',
        heading: 'You can see who’s in her family',
        art: { kind: 'home', address: '92 Frank Street', tags: ['Blessing', 'Daniel', 'David'] },
        link: HOUSEHOLDS,
      },
      {
        label: 'Singer',
        heading: 'She sings in the choir',
        art: {
          kind: 'rows',
          rows: [
            { text: 'Blessing', tag: 'Choir' },
            { text: 'Chidi', tag: 'Choir' },
            { text: 'Ask Chidi about Sunday', tag: 'Open task', look: 'highlight' },
          ],
        },
        link: { label: 'How teams work', path: '/docs/teams' },
      },
      {
        label: 'Giver',
        heading: 'Her gifts are on file for year-end receipts',
        art: {
          kind: 'gifts',
          label: 'Blessing’s sample giving history: the same gift for five months, then a larger one in December',
        },
        link: DONATIONS,
      },
      {
        label: 'Volunteer',
        heading: 'She’s in the kitchen for the community lunch',
        art: {
          kind: 'rows',
          rows: [
            { text: '10 am · Set-up', tag: 'Daniel' },
            { text: '11 am · Kitchen', tag: 'Blessing', look: 'highlight' },
            { text: '2 pm · Clean-up', tag: 'Open', look: 'open' },
          ],
        },
        link: VOLUNTEERS,
      },
      {
        label: 'Guest',
        heading: 'She’s coming on the spring retreat',
        art: { kind: 'ticket', event: 'Spring retreat', guest: 'Blessing Okafor', status: 'Registered' },
        link: EVENTS,
      },
      {
        label: 'Subscriber',
        heading: 'She gets the weekly bulletin',
        art: { kind: 'email', to: 'Blessing Okafor', subject: 'This Sunday at church' },
        link: NEWSLETTERS,
      },
    ],
  },
  chat: {
    quote: 'Who’s calling the new family?',
    body: 'Assign the call to someone and give it a date, so everyone knows who’s doing it.',
    link: { label: 'How tasks work', path: '/docs/tasks' },
    question: { from: 'New visitor', text: 'We loved Sunday. How do we join the choir?' },
    between: 'Assigned to Ruth, due Thursday',
    answer: { from: 'Ruth', text: 'I called them. They’re coming to practice!' },
    result: 'Ruth did.',
  },
  tiles: {
    heading: 'Serving, giving and keeping in touch',
    tiles: [
      {
        tone: 'night',
        label: 'Volunteer shifts',
        heading: 'See who’s helping on Sunday',
        body: 'Share a sign-up link for each shift, and see where you still need someone.',
        link: SEE_VOLUNTEERS,
        art: {
          kind: 'shifts',
          shifts: [
            { name: 'Welcome team', time: 'Sunday, 9 am', people: ['BO', 'PN'], open: 0 },
            { name: 'Community lunch', time: 'Sunday, 11 am', people: ['DO', 'AN', 'CN'], open: 1 },
            { name: 'Clean-up', time: 'Sunday, 2 pm', people: ['GA'], open: 2 },
          ],
        },
      },
      {
        tone: 'mint',
        label: 'Giving',
        heading: 'Record gifts as they come in',
        body: 'People can give online through Stripe, and you can add cash and cheques. Registered Canadian charities can prepare official receipts for eligible gifts.',
        link: { label: 'See giving', path: '/features/fundraising' },
        art: { kind: 'chart', caption: 'Sample giving by month' },
      },
      {
        tone: 'mist',
        label: 'Newsletters',
        heading: 'Send the weekly bulletin',
        body: 'Write it during the week and schedule it for whenever you like. You can check afterwards what was delivered.',
        link: SEE_NEWSLETTERS,
        art: { kind: 'email', subject: 'Lunch after the service' },
      },
    ],
    planNote:
      'Every plan includes the family directory, tasks and newsletters. Giving, volunteer shifts, teams and event registration start with Grassroots.',
  },
  plans: {
    grassroots: 'Adds giving, volunteer shifts, teams and event registration.',
    movement: 'Adds home visits and flyer drop-offs.',
  },
  closing: {
    heading: 'Try it with a sample congregation',
    body: 'Look up a family or assign a phone call before you add your own directory.',
  },
};

export const AUDIENCE_STORIES: Record<OrgMode, PageStory> = {
  office: OFFICE_STORY,
  campaign: CAMPAIGN_STORY,
  nonprofit: NONPROFIT_STORY,
  church: CHURCH_STORY,
};
