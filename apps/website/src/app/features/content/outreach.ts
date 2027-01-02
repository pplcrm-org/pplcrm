import { CUSTOM_DOMAIN_ADDON } from '@common';

import type { FeatureGuide } from '../feature-types';

export const NEWSLETTER_GUIDE: FeatureGuide = {
  plan: 'All plans, including Free',
  summary: 'Write to the people who asked to hear from you, and see afterwards who opened it.',
  sections: [
    {
      eyebrow: 'Writing',
      heading: 'Start from a template and make it yours',
      intro: 'Click any text to change it. Drag in a picture, a button or another paragraph where you want it.',
      url: 'app.pplcrm.com/newsletters',
      art: {
        kind: 'newsletter',
        blocks: ['Heading', 'Text', 'Image', 'Button', 'Divider'],
        subject: 'Come and plant trees on Saturday',
        heading: 'We’re planting 40 trees on Saturday',
        paragraphs: [
          'Hi Elena,',
          'Meet us at Alder Park at 10. We’ll have shovels, gloves and coffee. Children are welcome.',
        ],
        button: 'I’ll be there',
        footer: 'Alder Community Group · 12 Main St · Unsubscribe',
      },
      cards: [
        {
          icon: 'document-duplicate',
          title: 'Use it again',
          body: 'Save a design you like as a template. Next month you only have to change the words.',
        },
        {
          icon: 'identification',
          title: 'Use people’s names',
          body: 'Add a first-name field and each reader sees their own. Choose what to say for people whose name you don’t have.',
        },
        {
          icon: 'save',
          title: 'Saved while you type',
          body: 'Your draft is saved every few seconds. Undo goes back up to 50 changes.',
        },
      ],
    },
    {
      eyebrow: 'Who gets it',
      heading: 'Send it to the right people',
      intro: 'Choose a list, then use tags to add or leave out people. The page adds up how many people you’ve chosen.',
      url: 'app.pplcrm.com/newsletters',
      art: {
        kind: 'builder',
        title: 'Who gets this newsletter',
        settings: [
          { text: 'List', sub: 'All Subscribers', tone: 'info' },
          { text: 'Also people tagged', sub: 'Gardeners', tone: 'good' },
          { text: 'Leave out people tagged', sub: 'Already coming', tone: 'warn' },
          { text: 'People chosen', sub: '452' },
          { text: 'When', sub: 'Thursday at 9:00 am' },
        ],
      },
      cards: [
        {
          icon: 'queue-list',
          title: 'Lists that update themselves',
          body: 'On Grassroots, a smart list checks who matches at the moment you send. Someone who joined this morning is included.',
        },
        {
          icon: 'calendar',
          title: 'Send now or later',
          body: 'Pick a day and time and pplCRM sends it for you. You can still cancel it before then.',
        },
        {
          icon: 'x-circle',
          title: 'Only subscribers get it',
          body: 'People who never subscribed are skipped. Anyone who unsubscribes is left out of every newsletter from then on.',
        },
      ],
    },
    {
      eyebrow: 'Before you send',
      heading: 'Check it first',
      intro:
        'pplCRM reads through your email and gives it a score out of 100. It tells you what might land it in the spam folder.',
      url: 'app.pplcrm.com/newsletters',
      art: {
        kind: 'table',
        title: 'Your score: 84 out of 100',
        note: 'Ready to send',
        columns: ['What we checked', 'Result', 'What to do'],
        rows: [
          [{ text: 'Subject line' }, { text: 'Good', tone: 'good' }, { text: 'Nothing' }],
          [{ text: 'Links and buttons' }, { text: 'Good', tone: 'good' }, { text: 'Nothing' }],
          [
            { text: 'Amount of text' },
            { text: 'Could be better', tone: 'warn' },
            { text: 'Add a sentence or two beside the picture' },
          ],
          [{ text: 'Mailing address in the footer' }, { text: 'Good', tone: 'good' }, { text: 'Nothing' }],
        ],
      },
      cards: [
        {
          icon: 'envelope',
          title: 'Send yourself a test',
          body: 'Read it in your own inbox and on your phone before anybody else gets it.',
        },
        {
          icon: 'shield-exclamation',
          title: 'A low score stops it',
          body: 'Below 50, you can’t send until you’ve corrected what the check found.',
        },
        {
          icon: 'document-check',
          title: 'The footer is added for you',
          body: 'Your address and an unsubscribe link go at the bottom of every newsletter.',
        },
      ],
    },
    {
      eyebrow: 'Results',
      heading: 'See how it went',
      intro: 'The report counts deliveries, opens and clicks, and names the addresses that bounced.',
      url: 'app.pplcrm.com/newsletters',
      art: {
        kind: 'stats',
        title: 'Come and plant trees on Saturday',
        stats: [
          { label: 'Delivered', value: '412' },
          { label: 'Opened', value: '47%' },
          { label: 'Clicked', value: '12%' },
          { label: 'Bounced', value: '6' },
        ],
        bars: [
          { label: 'Sent', value: '418', percent: 100 },
          { label: 'Delivered', value: '412', percent: 98 },
          { label: 'Opened', value: '194', percent: 46 },
          { label: 'Clicked', value: '49', percent: 12 },
        ],
        links: [
          { label: 'I’ll be there', value: '38' },
          { label: 'Map of the park', value: '11' },
        ],
      },
      cards: [
        {
          icon: 'arrow-path',
          title: 'Try once more',
          body: 'Send it again, with a new subject line, only to people who didn’t open it. You can do this once per newsletter.',
        },
        {
          icon: 'users',
          title: 'Follow up',
          body: 'Make a list of everyone who clicked and write to them next.',
        },
        {
          icon: 'information-circle',
          title: 'Opens are an estimate',
          body: 'Some mail apps open every message by themselves. Clicks tell you more about who’s interested.',
        },
      ],
    },
  ],
  outside: {
    eyebrow: 'In their inbox',
    heading: 'What your readers see',
    points: [
      {
        icon: 'identification',
        title: 'Your name',
        body: 'It comes from your organization, not from pplCRM. You can send from your own domain once it’s verified.',
      },
      {
        icon: 'phone',
        title: 'Easy to read on a phone',
        body: 'The text, pictures and buttons fit a small screen.',
      },
      {
        icon: 'x-circle',
        title: 'A way to stop',
        body: 'Every newsletter has an unsubscribe link. Someone who changes their mind can subscribe again.',
      },
    ],
    art: {
      device: 'phone',
      kind: 'message',
      from: 'Alder Community Group',
      subject: 'Come and plant trees on Saturday',
      paragraphs: [
        'Hi Elena,',
        'Meet us at Alder Park at 10. We’ll have shovels, gloves and coffee. Children are welcome.',
        'If it rains, we’ll go ahead on Sunday instead.',
      ],
      button: 'I’ll be there',
    },
  },
  requirements: [
    {
      icon: 'banknotes',
      title: 'Plans',
      body: 'Newsletters are on the Free plan, with a limit on subscribers and monthly emails. Your own lists need Grassroots.',
    },
    {
      icon: 'shield-exclamation',
      title: 'Before your first send',
      body: 'Confirm a mobile number, enter your mailing address and verify the address you send from.',
    },
    {
      icon: 'check-circle',
      title: 'Permission',
      body: 'Only write to people who agreed to get your newsletter. Coming to an event isn’t the same as subscribing.',
    },
  ],
  related: [
    { label: 'Instructions for newsletters', path: '/docs/newsletters' },
    { label: 'Collect subscribers with a form', path: '/features/forms' },
    { label: 'Sending limits', path: '/docs/sending-protections' },
  ],
  closing: {
    heading: 'Write a newsletter in the demo',
    body: 'Open a template and change the words. Nothing goes out while you’re using the sample workspace.',
  },
};

export const FORMS_GUIDE: FeatureGuide = {
  plan: 'Grassroots and above',
  summary:
    'Ask people to sign up, answer a few questions or request something. What they send goes straight to their record. You can also publish a one-page website that shows your forms.',
  sections: [
    {
      eyebrow: 'Making a form',
      heading: 'Choose your questions',
      intro: 'Start with a sign-up, a request, a headcount or a survey. The page beside it shows what people will see.',
      url: 'app.pplcrm.com/forms',
      art: {
        kind: 'builder',
        title: 'Join our mailing list',
        settings: [
          { text: 'Email', sub: 'Always required', tone: 'info' },
          { text: 'Full name', sub: 'Required', tone: 'info' },
          { text: 'Mobile phone', sub: 'Optional', tone: 'plain' },
          { text: 'When can you help?', sub: 'Optional', tone: 'plain' },
          { text: 'Tag everyone who signs up', sub: 'Newsletter', tone: 'good' },
        ],
        page: {
          organization: 'Alder Community Group',
          heading: 'Join our mailing list',
          text: 'Hear about events and ways to help.',
          fields: [{ label: 'Email' }, { label: 'Full name' }, { label: 'When can you help?' }],
          button: 'Sign me up',
        },
      },
      cards: [
        {
          icon: 'pencil-square',
          title: 'Change it any time',
          body: 'Drag the questions into order and choose which ones people have to answer. Your changes save as you go.',
        },
        {
          icon: 'arrow-top-right-on-square',
          title: 'Share it or put it on your site',
          body: 'Send people the link, or copy a bit of code to show the form on your own website.',
        },
        {
          icon: 'envelope',
          title: 'Say thank you',
          body: 'Send a confirmation to the person who filled it in, and tell someone on your team that it arrived.',
        },
      ],
    },
    {
      eyebrow: 'Responses',
      heading: 'Read what people sent you',
      intro: 'Each response links to the person who sent it. If they’re new, pplCRM adds them to your contacts.',
      url: 'app.pplcrm.com/forms',
      art: {
        kind: 'table',
        title: 'Join our mailing list',
        note: 'Responses · sample data',
        columns: ['Name', 'When can you help?', 'Came from', 'Contact'],
        rows: [
          [
            { text: 'Elena Ramos' },
            { text: 'Weekends' },
            { text: 'Website' },
            { text: 'Already in your contacts', tone: 'plain' },
          ],
          [{ text: 'Nadia Hassan' }, { text: '' }, { text: 'Sign-up sheet' }, { text: 'Added', tone: 'good' }],
          [{ text: 'Tom Baker' }, { text: 'Evenings' }, { text: 'Sign-up sheet' }, { text: 'Added', tone: 'good' }],
        ],
      },
      cards: [
        {
          icon: 'user-plus',
          title: 'No retyping',
          body: 'The person is tagged and added to the lists you chose. You don’t have to copy anything over.',
        },
        {
          icon: 'lock-closed',
          title: 'Your records are safe',
          body: 'A form can fill in a blank name or number. It never changes something you already have on file.',
        },
        {
          icon: 'arrow-path',
          title: 'Start something next',
          body: 'Let a response start an automation, such as a welcome email or a task for a colleague.',
        },
      ],
    },
    {
      eyebrow: 'Website',
      heading: 'Publish a one-page website',
      intro:
        'Pick one of six layouts, for a congregation, a candidate, a constituency office, a community organization, a single-issue campaign or an event, and fill in your words. The page opens at your own pplforms.com address.',
      url: 'app.pplcrm.com/website',
      art: {
        kind: 'builder',
        title: 'Website',
        settings: [
          { text: 'Layout', sub: 'Constituency office', tone: 'info' },
          { text: 'Headline', sub: 'What can our office help you with?', tone: 'plain' },
          { text: 'Main form', sub: 'Ask our office for help', tone: 'info' },
          { text: 'Upcoming events', sub: 'Shown', tone: 'good' },
          { text: 'Status', sub: 'Published', tone: 'good' },
        ],
        page: {
          organization: 'Alder Constituency Office',
          heading: 'What can our office help you with?',
          text: 'Tell us what you need and someone from the office will write back.',
          fields: [{ label: 'Email' }, { label: 'Full name' }, { label: 'How can we help?' }],
          button: 'Send my request',
        },
      },
      cards: [
        {
          icon: 'document-text',
          title: 'Always up to date',
          body: 'The page shows your published forms, upcoming events, open shifts and donation page as they are now.',
        },
        {
          icon: 'magnifying-glass',
          title: 'Search engines can list it',
          body: 'A published website can appear in search results under its own name. Your form pages stay unlisted.',
        },
        {
          icon: 'globe-alt',
          title: 'Your own domain',
          body: `With the Custom domain add-on, the page and your forms also open at an address like www.yourname.org. It costs US$${CUSTOM_DOMAIN_ADDON.monthlyPrice} a month.`,
        },
      ],
    },
  ],
  outside: {
    eyebrow: 'Sign-up sheet',
    heading: 'Hand people a tablet at your table',
    points: [
      {
        icon: 'clipboard-document-list',
        title: 'Instead of a clipboard',
        body: 'Open any published form on a tablet. After each person, it says thanks and shows an empty form for the next.',
      },
      {
        icon: 'cloud-arrow-up',
        title: 'It works without internet',
        body: 'Entries are saved on the tablet and uploaded when it’s back online. Open the form once while you’re connected.',
      },
      {
        icon: 'lock-closed',
        title: 'Locked to the form',
        body: 'A volunteer needs a PIN to leave the form. Nobody can see what the person before them typed.',
      },
      {
        icon: 'eye',
        title: 'Check the unclear ones',
        body: 'If an entry can’t be accepted, it waits under Needs review so you can correct it or turn it away.',
      },
    ],
    art: {
      device: 'tablet',
      kind: 'page',
      page: {
        organization: 'Alder Community Group',
        heading: 'Join our mailing list',
        text: 'Hear about events and ways to help.',
        fields: [
          { label: 'Email', value: 'nadia@example.org' },
          { label: 'Full name', value: 'Nadia Hassan' },
          { label: 'When can you help?' },
        ],
        button: 'Sign me up',
      },
    },
  },
  requirements: [
    {
      icon: 'banknotes',
      title: 'Plans',
      body: 'Forms and the one-page website need Grassroots or Movement. The sign-up sheet for tablets also needs the Campaign add-on.',
    },
    {
      icon: 'user-group',
      title: 'Volunteers at the table',
      body: 'A volunteer opens the sign-up sheet with a link and a code. You approve each new volunteer once.',
    },
    {
      icon: 'credit-card',
      title: 'Taking money',
      body: 'A form can note what someone promises to give, but it doesn’t take payment. Use a donation page for that.',
    },
  ],
  related: [
    { label: 'Instructions for forms', path: '/docs/forms' },
    { label: 'Build a one-page website', path: '/docs/website' },
    { label: 'Use your own domain', path: '/docs/custom-domain' },
    { label: 'Setting up a tablet', path: '/docs/sign-up-sheet' },
    { label: 'Donation pages', path: '/features/fundraising' },
  ],
  closing: {
    heading: 'Make a form in the demo',
    body: 'Change the questions and watch the page change beside them.',
  },
};

export const AUTOMATIONS_GUIDE: FeatureGuide = {
  plan: 'Grassroots and above',
  summary:
    'Some follow-ups are the same every time. Set them up once, and pplCRM sends the email or reminds a colleague for you.',
  sections: [
    {
      eyebrow: 'Setting one up',
      heading: 'Choose what starts it and what happens next',
      intro: 'Here, someone signs up on your website. They get a welcome email, and a week later you ask them to help.',
      url: 'app.pplcrm.com/automations',
      art: {
        kind: 'flow',
        trigger: 'Someone fills in “Join our mailing list”',
        steps: [
          { icon: 'envelope', title: 'Send email', detail: '“Welcome to Alder Community Group”' },
          { icon: 'clock', title: 'Wait', detail: '7 days' },
          { icon: 'envelope', title: 'Send email', detail: '“Could you help one Saturday?”' },
          { icon: 'check-circle', title: 'Create task', detail: 'Priya: call them and say hello' },
        ],
        settings: [
          { label: 'Status', value: 'Running' },
          { label: 'Email type', value: 'Relationship' },
          { label: 'End early when', value: 'They click a link' },
        ],
      },
      cards: [
        {
          icon: 'plus',
          title: 'Add a step',
          body: 'Send an email, add a tag, put someone on a list, create a task or tell a colleague.',
        },
        {
          icon: 'clock',
          title: 'Wait in between',
          body: 'Leave a few hours or a few months between steps. A wait can be as long as a year.',
        },
        {
          icon: 'x-circle',
          title: 'Know when to stop',
          body: 'If someone gives or clicks a link, you can end it early so they don’t get the rest of the emails.',
        },
      ],
    },
    {
      eyebrow: 'Ideas',
      heading: 'A few you could start with',
      intro: 'Several come as templates. Read the emails, change the words and switch it on when you’re happy with it.',
      url: 'app.pplcrm.com/automations',
      art: {
        kind: 'table',
        title: 'Automations',
        note: 'Sample data',
        columns: ['Name', 'Starts when', 'What it does', 'Last 30 days', 'Status'],
        rows: [
          [
            { text: 'Welcome new supporters' },
            { text: 'Someone joins your list' },
            { text: 'Three emails over two weeks' },
            { text: '64 people' },
            { text: 'Running', tone: 'good' },
          ],
          [
            { text: 'Thank every donor' },
            { text: 'A gift arrives' },
            { text: 'An email, and a task to write a note' },
            { text: '21 people' },
            { text: 'Running', tone: 'good' },
          ],
          [
            { text: 'Follow up after a shift' },
            { text: 'A volunteer attended' },
            { text: 'Thanks them and invites them back' },
            { text: '18 people' },
            { text: 'Running', tone: 'good' },
          ],
          [
            { text: 'After the open house' },
            { text: 'Someone registers' },
            { text: 'Sends directions, then a thank-you' },
            { text: '0 people' },
            { text: 'Draft', tone: 'plain' },
          ],
        ],
      },
      cards: [
        {
          icon: 'ticket',
          title: 'Events and shifts',
          body: 'Start from a registration, for one event or for all of them, or when a volunteer’s shift is marked attended.',
        },
        {
          icon: 'credit-card',
          title: 'Donations',
          body: 'It starts with a one-time gift or the first gift of a monthly plan. The later monthly payments don’t start it again.',
        },
        {
          icon: 'calendar',
          title: 'Election dates',
          body: 'Write to a list a set number of days before a campaign ends. If the date moves, so does the email.',
        },
      ],
    },
    {
      eyebrow: 'Checking on it',
      heading: 'See what was sent, and to whom',
      intro: 'Each automation keeps a record of its steps. If one didn’t go through, it tells you why.',
      url: 'app.pplcrm.com/automations',
      art: {
        kind: 'table',
        title: 'Recent runs',
        note: 'Welcome new supporters',
        columns: ['Person', 'Step', 'When', 'Result'],
        rows: [
          [
            { text: 'Nadia Hassan' },
            { text: 'Send email: Welcome' },
            { text: '10 minutes ago' },
            { text: 'Success', tone: 'good' },
          ],
          [
            { text: 'Tom Baker' },
            { text: 'Send email: Could you help?' },
            { text: 'Yesterday' },
            { text: 'Success', tone: 'good' },
          ],
          [
            { text: 'Marcus Lee' },
            { text: 'Send email: Could you help?', sub: 'He unsubscribed' },
            { text: 'Yesterday' },
            { text: 'Skipped', tone: 'warn' },
          ],
        ],
      },
      cards: [
        {
          icon: 'envelope',
          title: 'Test it first',
          body: 'Send any of the emails to yourself before you switch it on.',
        },
        {
          icon: 'users',
          title: 'Who’s in it now',
          body: 'See everyone who’s part-way through and which step they’re on.',
        },
        {
          icon: 'moon',
          title: 'Pause it',
          body: 'Switch it off and nobody new enters. People part-way through continue when you switch it on again.',
        },
      ],
    },
  ],
  outside: {
    eyebrow: 'In their inbox',
    heading: 'What the new subscriber gets',
    points: [
      {
        icon: 'pencil-square',
        title: 'Your words',
        body: 'You write and design these emails with the same editor as your newsletters.',
      },
      {
        icon: 'clock',
        title: 'Soon after they sign up',
        body: 'The first step runs within about 10 minutes, so your welcome arrives while they still remember you.',
      },
      {
        icon: 'x-circle',
        title: 'Only if they want it',
        body: 'Every email has an unsubscribe link. People who’ve unsubscribed or asked for no contact are skipped.',
      },
    ],
    art: {
      device: 'phone',
      kind: 'message',
      from: 'Alder Community Group',
      subject: 'Welcome to Alder Community Group',
      paragraphs: [
        'Hi Nadia,',
        'Thanks for signing up. We’ll write about once a month with news from the neighbourhood.',
        'Our next tree planting is on Saturday at 10, if you’d like to come and meet people.',
      ],
      button: 'See what’s coming up',
    },
  },
  requirements: [
    { icon: 'banknotes', title: 'Grassroots plan', body: 'Automations need Grassroots or Movement.' },
    {
      icon: 'envelope',
      title: 'Counts as email',
      body: 'Emails sent by an automation count towards your monthly allowance, the same as newsletters.',
    },
    {
      icon: 'check-circle',
      title: 'Permission',
      body: 'A reply to something a person did can go to anyone who hasn’t opted out. Marketing emails go to subscribers only.',
    },
  ],
  related: [
    { label: 'Instructions for automations', path: '/docs/automations' },
    { label: 'Forms and sign-up sheets', path: '/features/forms' },
    { label: 'Newsletters', path: '/features/email' },
  ],
  closing: {
    heading: 'Look at a sample automation',
    body: 'Open one, move the steps around and read the emails. Nothing is sent from the demo.',
  },
};
