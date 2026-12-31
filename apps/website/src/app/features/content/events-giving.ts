import type { FeatureGuide } from '../feature-types';

export const EVENTS_GUIDE: FeatureGuide = {
  plan: 'Grassroots and above · Phone check-in with the Campaign add-on',
  summary:
    'Make a registration page, share the link and watch the guest list fill up. On the day, check people in from your phone.',
  sections: [
    {
      eyebrow: 'Registration page',
      heading: 'Share one link',
      intro: 'Say what’s happening, when and where. Publish the page and people can register themselves.',
      url: 'app.pplcrm.com/events',
      art: {
        kind: 'builder',
        title: 'Spring open house',
        settings: [
          { text: 'When', sub: 'Saturday, May 9, 2 to 4 pm' },
          { text: 'Where', sub: 'Alder Hall, 12 Main St' },
          { text: 'Places', sub: '80' },
          { text: 'Mobile number', sub: 'Optional', tone: 'plain' },
          { text: 'Reminder the day before', sub: 'On', tone: 'good' },
        ],
        page: {
          organization: 'Alder Community Group',
          heading: 'Spring open house',
          text: 'Saturday, May 9, 2 to 4 pm · Alder Hall',
          fields: [
            { label: 'First name', value: 'Elena' },
            { label: 'Email', value: 'elena@example.org' },
            { label: 'Ticket type', value: 'Adult' },
          ],
          button: 'Confirm RSVP',
        },
      },
      cards: [
        {
          icon: 'ticket',
          title: 'Ticket types',
          body: 'Add types such as adult, child or table of eight, each with its own limit. Leave them out for a simple RSVP.',
        },
        {
          icon: 'users',
          title: 'A guest limit',
          body: 'Registration closes when every place is taken. It opens again if someone cancels or you add places.',
        },
        {
          icon: 'envelope',
          title: 'Confirmation and reminder',
          body: 'Guests can get an email when they register and another one 24 hours before it starts.',
        },
      ],
    },
    {
      eyebrow: 'Guest list',
      heading: 'Know who’s coming',
      intro:
        'Everyone who registers is on the event’s Attendees tab. You can add people who phoned or told you in person.',
      url: 'app.pplcrm.com/events',
      art: {
        kind: 'table',
        title: 'Spring open house',
        note: '42 of 80 places taken',
        columns: ['Guest', 'Ticket', 'Notes', 'Status'],
        rows: [
          [
            { text: 'Elena Ramos' },
            { text: 'Adult' },
            { text: '' },
            { text: 'Attended', sub: '1:52 pm', tone: 'good' },
          ],
          [
            { text: 'Marco Ramos' },
            { text: 'Adult' },
            { text: 'Can help tidy up' },
            { text: 'Attended', sub: '1:52 pm', tone: 'good' },
          ],
          [
            { text: 'Denise Cole' },
            { text: 'Adult' },
            { text: 'Needs a chair near the door' },
            { text: 'Registered', tone: 'info' },
          ],
          [{ text: 'Marcus Lee' }, { text: 'Child' }, { text: '' }, { text: 'Cancelled', tone: 'plain' }],
        ],
      },
      cards: [
        {
          icon: 'user-circle',
          title: 'On each person’s page',
          body: 'Open a contact and you can see the events they registered for and the ones they came to.',
        },
        {
          icon: 'check-circle',
          title: 'Check in from a computer',
          body: 'Search for the guest and click Check in. If you clicked the wrong name, choose Undo.',
        },
        {
          icon: 'arrow-path',
          title: 'Write to them afterwards',
          body: 'Let a registration start an automation that sends directions before the event or thanks people after it.',
        },
      ],
    },
  ],
  outside: {
    eyebrow: 'Check-in at the door',
    heading: 'What your door volunteer sees',
    points: [
      {
        icon: 'phone',
        title: 'A link, not an account',
        body: 'Send your volunteer the check-in link or let them scan its QR code. There’s no app to install.',
      },
      {
        icon: 'magnifying-glass',
        title: 'Type a name and tap',
        body: 'They find the guest and tap Check in. With several phones at the door, each one shows who has arrived.',
      },
      {
        icon: 'cloud-arrow-up',
        title: 'No signal in the hall',
        body: 'Open the list once while you’re connected. After that, check-ins are kept on the phone and sent later.',
      },
      {
        icon: 'user-plus',
        title: 'Guests who just show up',
        body: 'Add their name at the door and they’re registered and checked in together, as long as there’s room.',
      },
      {
        icon: 'lock-closed',
        title: 'Names and tickets only',
        body: 'The phone doesn’t get guests’ email addresses, phone numbers or donations. The link stops 12 hours after the event.',
      },
    ],
    art: {
      device: 'phone',
      kind: 'list',
      context: 'Event check-in',
      place: 'Spring open house',
      meta: '26 of 42 guests have arrived',
      search: 'Search by name',
      rows: [
        { title: 'Denise Cole', sub: 'Adult', chip: 'Check in', tone: 'info' },
        { title: 'Elena Ramos', sub: 'Adult · 1:52 pm', chip: 'Arrived', tone: 'good' },
        { title: 'Marco Ramos', sub: 'Adult · 1:52 pm', chip: 'Arrived', tone: 'good' },
        { title: 'Priya Natarajan', sub: 'Adult', chip: 'Check in', tone: 'info' },
      ],
      action: 'Add a walk-in',
    },
  },
  requirements: [
    {
      icon: 'banknotes',
      title: 'Plans',
      body: 'Event pages, guest lists and check-in from a computer need Grassroots. The check-in link for phones also needs the Campaign add-on.',
    },
    {
      icon: 'credit-card',
      title: 'Ticket prices',
      body: 'You can show a price for each ticket, but pplCRM doesn’t collect the money. Take payment at the door or another way.',
    },
    {
      icon: 'user-group',
      title: 'New door volunteers',
      body: 'Someone helping for the first time confirms a code, and an administrator approves them once. Do this before the doors open.',
    },
  ],
  related: [
    { label: 'Instructions for events', path: '/docs/events-shifts' },
    { label: 'Setting up check-in at the door', path: '/docs/event-check-in' },
    { label: 'Volunteers and shifts', path: '/features/volunteers' },
  ],
  closing: {
    heading: 'Set up a pretend event',
    body: 'Make a registration page in the demo and check a few sample guests in.',
  },
};

export const VOLUNTEERS_GUIDE: FeatureGuide = {
  plan: 'Grassroots and above',
  summary:
    'Post the times you need help and share the link. People choose a shift, and you can see where you’re short.',
  sections: [
    {
      eyebrow: 'Shifts',
      heading: 'Post the times you need help',
      intro: 'Give each shift a time, a place and the number of people you need. Each one has its own sign-up link.',
      url: 'app.pplcrm.com/shifts',
      art: {
        kind: 'table',
        title: 'Shifts',
        note: 'Saturday, May 9',
        columns: ['Shift', 'Time', 'Signed up', 'Open spots'],
        rows: [
          [
            { text: 'Set up the hall', sub: 'Alder Hall' },
            { text: '10 am to 12 pm' },
            { text: 'Elena, Marco, Wei' },
            { text: 'Full', tone: 'good' },
          ],
          [
            { text: 'Welcome table', sub: 'Alder Hall' },
            { text: '1 to 4 pm' },
            { text: 'Priya' },
            { text: '1 open', tone: 'info' },
          ],
          [
            { text: 'Clean up', sub: 'Alder Hall' },
            { text: '4 to 5 pm' },
            { text: 'Nobody yet' },
            { text: '4 open', tone: 'warn' },
          ],
        ],
      },
      cards: [
        {
          icon: 'arrow-top-right-on-square',
          title: 'One page with every shift',
          body: 'Your organization also gets a public Volunteer shifts page. Put it on your website and leave it there.',
        },
        {
          icon: 'users',
          title: 'No overbooking',
          body: 'Sign-up closes when a shift has enough people, and opens again if someone cancels.',
        },
        {
          icon: 'envelope',
          title: 'A reminder the day before',
          body: 'Volunteers can get an email when they sign up and another one 24 hours before the shift.',
        },
      ],
    },
    {
      eyebrow: 'Attendance',
      heading: 'Record who came',
      intro: 'After the shift, mark who was there and how long they stayed. The hours go on each volunteer’s page.',
      url: 'app.pplcrm.com/shifts',
      art: {
        kind: 'table',
        title: 'Welcome table',
        note: 'Volunteer roster · sample data',
        columns: ['Volunteer', 'Status', 'Hours', 'Notes'],
        rows: [
          [
            { text: 'Priya Natarajan' },
            { text: 'Attended', tone: 'good' },
            { text: '3' },
            { text: 'Brought the signs' },
          ],
          [{ text: 'Tom Baker' }, { text: 'Attended', tone: 'good' }, { text: '2.5' }, { text: '' }],
          [
            { text: 'Marcus Lee' },
            { text: 'No show', tone: 'warn' },
            { text: '' },
            { text: 'Called on Sunday, was ill' },
          ],
        ],
      },
      cards: [
        {
          icon: 'check-circle',
          title: 'Mark everyone at once',
          body: 'If nearly everybody came, choose Mark all attended and then correct the one or two who didn’t.',
        },
        {
          icon: 'clock',
          title: 'Hours add up',
          body: 'The length of the shift is filled in for you. Look up anyone’s total when you’re writing thank-you cards.',
        },
        {
          icon: 'arrow-path',
          title: 'Thank people',
          body: 'An automation can thank everyone who came and invite them to the next shift.',
        },
      ],
    },
    {
      eyebrow: 'Teams',
      heading: 'Group your regular volunteers',
      intro: 'Put people who often work together in a team, and choose a lead who answers their questions.',
      url: 'app.pplcrm.com/teams',
      art: {
        kind: 'table',
        title: 'Teams',
        note: 'Sample data',
        columns: ['Team', 'Lead', 'Volunteers'],
        rows: [
          [{ text: 'Welcome team' }, { text: 'Priya Natarajan' }, { text: '12' }],
          [{ text: 'Garden crew' }, { text: 'Marco Ramos' }, { text: '8' }],
          [{ text: 'Saturday kitchen' }, { text: 'No lead', tone: 'warn' }, { text: '15' }],
        ],
      },
      cards: [
        {
          icon: 'user-group',
          title: 'Who’s on the team',
          body: 'Open a team to see its volunteers and what’s been happening.',
        },
        {
          icon: 'queue-list',
          title: 'Give the team a list',
          body: 'Attach the list of people the team is going to call or visit.',
        },
        {
          icon: 'clipboard-document-list',
          title: 'Give the team a task',
          body: 'Assign tasks to the team and check on them from the same page.',
        },
      ],
    },
  ],
  outside: {
    eyebrow: 'Signing up',
    heading: 'What your volunteers see',
    points: [
      {
        icon: 'phone',
        title: 'A page on their phone',
        body: 'They open your link, choose a time and leave their name. They don’t need an account.',
      },
      {
        icon: 'pencil-square',
        title: 'Only the questions you ask',
        body: 'Decide which details you need and which ones people may skip.',
      },
      {
        icon: 'user-plus',
        title: 'New people are added',
        body: 'Someone who signs up for the first time goes into your contacts as a prospective volunteer.',
      },
    ],
    art: {
      device: 'phone',
      kind: 'page',
      page: {
        organization: 'Alder Community Group',
        heading: 'Welcome table',
        text: 'Saturday, May 9, 1 to 4 pm · Alder Hall. Greet people and hand out name tags.',
        fields: [
          { label: 'First name', value: 'Tom' },
          { label: 'Last name', value: 'Baker' },
          { label: 'Email', value: 'tom@example.org' },
          { label: 'Mobile (optional)' },
        ],
        button: 'Sign up to volunteer',
      },
    },
  },
  requirements: [
    { icon: 'banknotes', title: 'Grassroots plan', body: 'Shifts, attendance and teams need Grassroots or Movement.' },
    {
      icon: 'map',
      title: 'Going door to door',
      body: 'Canvassing, sign deliveries and checking guests in from a phone need the Campaign add-on.',
    },
    {
      icon: 'user-plus',
      title: 'Adding someone yourself',
      body: 'Set a contact’s volunteer status first. You can then find them by name and add them to a shift.',
    },
  ],
  related: [
    { label: 'Instructions for shifts', path: '/docs/events-shifts' },
    { label: 'Instructions for teams', path: '/docs/teams' },
    { label: 'Events and check-in', path: '/features/events' },
  ],
  closing: {
    heading: 'Fill a sample shift',
    body: 'Post a shift in the demo, add a few made-up volunteers and mark who came.',
  },
};

export const DONATIONS_GUIDE: FeatureGuide = {
  plan: 'Grassroots and above',
  summary:
    'People can give online, once or every month. Record cheques and cash beside the online gifts, so each donor’s giving is in one place.',
  sections: [
    {
      eyebrow: 'Donation page',
      heading: 'Take donations online',
      intro: 'Connect your Stripe account, say what the money is for and share the page.',
      url: 'app.pplcrm.com/donations',
      art: {
        kind: 'builder',
        title: 'Garden fund',
        settings: [
          { text: 'Donation type', sub: 'Monthly', tone: 'info' },
          { text: 'Status', sub: 'Published', tone: 'good' },
          { text: 'Confirmation email', sub: 'On', tone: 'good' },
          { text: 'Notify the team', sub: 'On', tone: 'good' },
          { text: 'Tag donors', sub: 'Garden fund', tone: 'plain' },
        ],
        page: {
          organization: 'Alder Community Group',
          heading: 'Garden fund',
          text: 'Help us keep the community garden open all year.',
          fields: [
            { label: 'Amount each month', value: '$25.00' },
            { label: 'Name', value: 'Lily Chen' },
            { label: 'Address', value: '218 Alder St' },
          ],
          button: 'Give monthly',
        },
      },
      cards: [
        {
          icon: 'credit-card',
          title: 'Once or every month',
          body: 'Make one page for one-time gifts and another for monthly ones. Monthly donors can stop whenever they like.',
        },
        {
          icon: 'arrow-top-right-on-square',
          title: 'Share it anywhere',
          body: 'Put the link in a newsletter, print it as a QR code or show the form on your own website.',
        },
        {
          icon: 'banknotes',
          title: 'Paid to your account',
          body: 'Gifts go to your own Stripe account. We take 1% of each card gift, and Stripe charges its fees as well.',
        },
      ],
    },
    {
      eyebrow: 'All your gifts',
      heading: 'Keep every gift in one list',
      intro: 'Online gifts add themselves. Record cheques, cash and bank transfers when they arrive.',
      url: 'app.pplcrm.com/donations',
      art: {
        kind: 'table',
        title: 'Donations',
        note: 'Sample data',
        columns: ['Donor', 'Amount', 'Date', 'How', 'Receipt'],
        rows: [
          [
            { text: 'Lily Chen' },
            { text: '$25.00', sub: 'Monthly' },
            { text: 'May 1' },
            { text: 'Card' },
            { text: 'Sent', tone: 'good' },
          ],
          [
            { text: 'Marcus Lee' },
            { text: '$200.00' },
            { text: 'April 28' },
            { text: 'Bank transfer' },
            { text: 'Sent', tone: 'good' },
          ],
          [
            { text: 'Denise Cole' },
            { text: '$40.00' },
            { text: 'April 20' },
            { text: 'Cash' },
            { text: 'No email address', tone: 'warn' },
          ],
        ],
      },
      cards: [
        {
          icon: 'user-circle',
          title: 'On the donor’s page',
          body: 'Before you call to say thanks, look at what someone gave this year and whether they give monthly.',
        },
        {
          icon: 'clock',
          title: 'Promised gifts',
          body: 'See the monthly gifts people have set up. Your totals count only the money that has arrived.',
        },
        {
          icon: 'arrow-down-tray',
          title: 'For your bookkeeper',
          body: 'Export your gifts to a spreadsheet, or as a file you can import into QuickBooks Online.',
        },
      ],
    },
    {
      eyebrow: 'Receipts',
      heading: 'Send receipts at the end of the year',
      intro:
        'Every donor gets an acknowledgement when they give. If you’re able to issue Canadian tax receipts, you can send those too.',
      url: 'app.pplcrm.com/donations/receipts',
      art: {
        kind: 'receipt',
        title: 'Official receipt for income tax purposes',
        number: 'No. 0042',
        organization: 'Alder Community Group',
        rows: [
          { label: 'Donor', value: 'Lily Chen' },
          { label: 'Address', value: '218 Alder St' },
          { label: 'Year', value: '2026' },
          { label: 'Eligible amount', value: '$300.00' },
        ],
        signatory: 'Authorized signature',
      },
      cards: [
        {
          icon: 'document-currency-dollar',
          title: 'One run for the year',
          body: 'Choose the year and pplCRM prepares a document for each donor. Donors with an email address get it that way.',
        },
        {
          icon: 'print',
          title: 'Donors without email',
          body: 'Theirs are marked Print & mail, so you can download and post them.',
        },
        {
          icon: 'pencil-square',
          title: 'When something was wrong',
          body: 'Cancel the receipt and issue a new one. The old one is kept, with your reason, for your records.',
        },
      ],
    },
  ],
  outside: {
    eyebrow: 'Giving page',
    heading: 'What your donors can do themselves',
    points: [
      {
        icon: 'document-text',
        title: 'Find an old receipt',
        body: 'The link in their receipt email opens a page with their gifts and receipts. They can download any of them.',
      },
      {
        icon: 'credit-card',
        title: 'Change a monthly gift',
        body: 'They can use a new card, give a different amount or stop. You’re told if somebody cancels.',
      },
      {
        icon: 'home',
        title: 'Correct their address',
        body: 'A donor who has moved can change it on the page, so the next tax receipt has the right one.',
      },
      {
        icon: 'lock-closed',
        title: 'It’s private',
        body: 'Each donor has their own link and sees only their own giving. You can turn the link off.',
      },
    ],
    art: {
      device: 'phone',
      kind: 'list',
      context: 'Alder Community Group',
      place: 'Your giving',
      meta: 'Lily Chen · $25.00 every month',
      rows: [
        { title: '$25.00', sub: 'May 1, 2026', chip: 'Receipt', tone: 'info' },
        { title: '$25.00', sub: 'April 1, 2026', chip: 'Receipt', tone: 'info' },
        { title: '$25.00', sub: 'March 1, 2026', chip: 'Receipt', tone: 'info' },
        { title: 'Tax receipt for 2025', sub: '$300.00', chip: 'Receipt', tone: 'good' },
      ],
      action: 'Change your monthly gift',
    },
  },
  requirements: [
    {
      icon: 'banknotes',
      title: 'Grassroots plan',
      body: 'Donations need Grassroots or Movement, and a Stripe account to take cards.',
    },
    {
      icon: 'document-check',
      title: 'Who can issue tax receipts',
      body: 'Official receipts are for registered Canadian charities and some political organizations. Check the rules that apply to you.',
    },
    {
      icon: 'map-pin',
      title: 'Where donors live',
      body: 'Before you take gifts, confirm whether you accept them from everywhere or only from certain places.',
    },
  ],
  related: [
    { label: 'Instructions for donations', path: '/docs/donations' },
    { label: 'Which receipts you can issue', path: '/docs/donation-receipts' },
    { label: 'Non-profits', path: '/for/nonprofits' },
  ],
  closing: {
    heading: 'Record a sample gift',
    body: 'Add a donation in the demo and see it on the donor’s page. No real money moves.',
  },
};
