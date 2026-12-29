import type { FeatureGuide } from '../feature-types';

export const CONTACTS_GUIDE: FeatureGuide = {
  plan: 'All plans, including Free',
  summary:
    'Keep everyone at one address together. Before you call someone, you can read what was said the last time and who said it.',
  sections: [
    {
      eyebrow: 'Households',
      heading: 'Group people by address',
      intro:
        'Add a person with their address. If you already have someone there, pplCRM puts them in the same household.',
      url: 'app.pplcrm.com/households',
      art: {
        kind: 'table',
        title: 'Households',
        note: 'Sample data',
        columns: ['Address', 'People', 'Phone', 'Tags'],
        rows: [
          [
            { text: '214 Alder St' },
            { text: 'Elena & Marco Ramos' },
            { text: '555-0142' },
            { text: 'Volunteer', tone: 'good' },
          ],
          [
            { text: '218 Alder St' },
            { text: 'Wei & Lily Chen' },
            { text: '555-0117' },
            { text: 'Monthly donor', tone: 'info' },
          ],
          [{ text: '222 Alder St' }, { text: 'Denise Cole' }, { text: '555-0186' }, { text: 'New', tone: 'plain' }],
          [
            { text: '226 Alder St' },
            { text: 'Priya Natarajan' },
            { text: '555-0129' },
            { text: 'Volunteer', tone: 'good' },
          ],
        ],
      },
      cards: [
        {
          icon: 'home',
          title: 'One address, one household',
          body: 'If you type an address that already has a household, pplCRM opens that one. You don’t end up with two.',
        },
        {
          icon: 'user-circle',
          title: 'Each person is separate',
          body: 'Two people in one home can have different email preferences. One can get your newsletter while the other doesn’t.',
        },
        {
          icon: 'envelope',
          title: 'One letter per home',
          body: 'Work from the household list when you’re mailing or dropping something off, so nobody gets two.',
        },
      ],
    },
    {
      eyebrow: 'Notes and history',
      heading: 'Read the history before you call',
      intro:
        'A person’s page has their emails, gifts, shifts and events. After you talk to them, add a note for whoever calls next.',
      url: 'app.pplcrm.com/people',
      art: {
        kind: 'record',
        name: 'Elena Ramos',
        facts: [
          { label: 'Address', value: '214 Alder St' },
          { label: 'Email', value: 'elena@example.org' },
          { label: 'Best way to reach her', value: 'Phone' },
        ],
        tags: ['Volunteer', 'Subscriber'],
        tabs: ['Household', 'Tasks', 'Emails', 'Donations', 'Volunteer', 'Events', 'Activity'],
        entries: [
          { icon: 'phone', text: 'Call: she can help on Saturday, but only after 10.', when: 'Priya · yesterday' },
          { icon: 'envelope', text: 'Replied to her email about parking.', when: 'Marcus · Monday' },
          { icon: 'ticket', text: 'Came to the spring open house.', when: 'April 12' },
        ],
      },
      cards: [
        {
          icon: 'phone',
          title: 'Write down a call',
          body: 'Choose Log an interaction, pick call, door knock, email or meeting, and add a short note.',
        },
        {
          icon: 'tag',
          title: 'Add your own tags',
          body: 'Tag people with whatever helps you find them again, such as “Usher” or “Speaks Spanish”.',
        },
        {
          icon: 'check-circle',
          title: 'Set a task',
          body: 'If you promised to call back, add a task with a date. It stays on the person’s page until it’s done.',
        },
      ],
    },
    {
      eyebrow: 'Duplicates',
      heading: 'Find people you have twice',
      intro:
        'pplCRM looks for duplicates every night. You compare the two records and decide whether they’re the same person.',
      url: 'app.pplcrm.com/duplicates',
      art: {
        kind: 'pair',
        match: 'High confidence',
        reason: 'Same email address',
        names: ['Wei Chen', 'W. Chen'],
        rows: [
          { label: 'Email', left: 'wei@example.org', right: 'wei@example.org' },
          { label: 'Mobile', left: '555-0117', right: 'None' },
          { label: 'Address', left: '218 Alder St', right: 'None' },
          { label: 'Company', left: 'None', right: 'Alder Books' },
        ],
      },
      cards: [
        {
          icon: 'eye',
          title: 'See why they matched',
          body: 'Each pair tells you what they have in common, and whether it’s a strong match or only a possible one.',
        },
        {
          icon: 'merge',
          title: 'Fill in the blanks',
          body: 'The record you keep stays as it is. Its empty fields are filled in from the other one.',
        },
        {
          icon: 'exclamation-triangle',
          title: 'Merging is permanent',
          body: 'You can’t separate two records after a merge. If they’re different people, choose Not duplicates instead.',
        },
      ],
    },
    {
      eyebrow: 'Importing',
      heading: 'Bring the list you have now',
      intro: 'Save your spreadsheet as a CSV file and upload it. Nothing is added until you’ve checked it.',
      url: 'app.pplcrm.com/imports/new',
      art: {
        kind: 'table',
        title: 'Match your columns',
        note: 'Step 2 of 4',
        columns: ['In your file', 'First row', 'Goes into'],
        rows: [
          [{ text: 'First name' }, { text: 'Denise' }, { text: 'First name', tone: 'info' }],
          [{ text: 'Surname' }, { text: 'Cole' }, { text: 'Last name', tone: 'info' }],
          [{ text: 'E-mail' }, { text: 'denise@example.org' }, { text: 'Email', tone: 'info' }],
          [{ text: 'Groups' }, { text: 'Choir, Usher' }, { text: 'Tags', tone: 'info' }],
          [{ text: 'Old ID' }, { text: '40118' }, { text: 'Skipped', tone: 'plain' }],
        ],
      },
      cards: [
        {
          icon: 'view-column',
          title: 'Columns are matched for you',
          body: 'pplCRM guesses where each column goes. Correct any it got wrong and skip the ones you don’t need.',
        },
        {
          icon: 'users',
          title: 'People you already have',
          body: 'If an email address is already in pplCRM, choose whether to merge the two, skip the row or add a new person.',
        },
        {
          icon: 'envelope',
          title: 'Addresses are checked',
          body: 'pplCRM points out likely typos such as “gmial.com” and won’t send newsletters to a domain that can’t receive mail.',
        },
      ],
    },
  ],
  requirements: [
    {
      icon: 'banknotes',
      title: 'On every plan',
      body: 'Contacts, households, notes and importing are part of the Free plan. No plan limits how many contacts you keep.',
    },
    {
      icon: 'document-text',
      title: 'Your file',
      body: 'Imports need a CSV file with a heading for each column. Try a few rows first and check the result.',
    },
    {
      icon: 'lock-closed',
      title: 'What to write down',
      body: 'Everyone with access to the contact can read its notes. Leave out health details and anything else that’s sensitive.',
    },
  ],
  related: [
    { label: 'Instructions for households', path: '/docs/households' },
    { label: 'Preparing a file to import', path: '/docs/import' },
    { label: 'Moving from another tool', path: '/switch' },
  ],
  closing: {
    heading: 'Open a sample household',
    body: 'Your workspace starts with made-up people, so you can look around before you import anyone.',
  },
};

export const INBOX_GUIDE: FeatureGuide = {
  plan: 'Grassroots and above',
  summary: 'Answer your office’s email together. Everyone can see who’s replying and which messages are still waiting.',
  sections: [
    {
      eyebrow: 'Shared inbox',
      heading: 'Give each message to someone',
      intro: 'Connect your Gmail or Outlook mailbox and assign each message to the person who’ll answer it.',
      url: 'app.pplcrm.com/inbox',
      art: {
        kind: 'thread',
        list: [
          { from: 'Denise Cole', subject: 'Streetlight out on Alder', chip: 'Priya', tone: 'info' },
          { from: 'Marcus Lee', subject: 'Question about my permit', chip: 'Unassigned', tone: 'warn' },
          { from: 'Lily Chen', subject: 'Thank you for your help', chip: 'Closed', tone: 'plain' },
        ],
        subject: 'Streetlight out on Alder',
        message: {
          from: 'Denise Cole',
          text: 'The light outside 222 Alder has been out for two weeks. Who should I talk to?',
        },
        comment: { from: 'Marcus', text: 'We had the same report from 226. I’ll add it to the task.' },
        reply: { from: 'Priya', text: 'Hi Denise, I’ve reported it and I’ll write again on Thursday.' },
      },
      cards: [
        {
          icon: 'user-plus',
          title: 'Assign it',
          body: 'Your colleague is told when a message becomes theirs, and finds it in their Mine folder.',
        },
        {
          icon: 'chat-bubble-bottom-center-text',
          title: 'Talk it over',
          body: 'Leave a comment beside the message. Your team can read it, and the person who wrote to you can’t.',
        },
        {
          icon: 'reply',
          title: 'Reply from your own address',
          body: 'Answers go out from the mailbox you connected. If a colleague has already replied, you can see that too.',
        },
      ],
    },
    {
      eyebrow: 'Reply times',
      heading: 'See who’s been waiting longest',
      intro: 'Choose how quickly you want to answer. Each open message then shows how much time is left.',
      url: 'app.pplcrm.com/inbox',
      art: {
        kind: 'table',
        title: 'Waiting for a reply',
        note: 'Target: 8 working hours',
        columns: ['From', 'Subject', 'Answering', 'Time left'],
        rows: [
          [
            { text: 'Marcus Lee' },
            { text: 'Question about my permit' },
            { text: 'Nobody yet' },
            { text: '1 h over', tone: 'warn' },
          ],
          [
            { text: 'Denise Cole' },
            { text: 'Streetlight out on Alder' },
            { text: 'Priya' },
            { text: '2 h left', tone: 'info' },
          ],
          [
            { text: 'Wei Chen' },
            { text: 'Can you come to our street party?' },
            { text: 'Kenneth' },
            { text: '6 h left', tone: 'good' },
          ],
        ],
      },
      cards: [
        {
          icon: 'clock',
          title: 'Your working hours',
          body: 'Set the days and hours your office is open. Evenings and weekends don’t count against the target.',
        },
        {
          icon: 'exclamation-circle',
          title: 'Late messages stand out',
          body: 'The label turns amber when time is short and red when it’s past. The dashboard counts the late ones.',
        },
        {
          icon: 'inbox-stack',
          title: 'Messages nobody has',
          body: 'Open the Unassigned folder to see everything that still needs somebody’s name on it.',
        },
      ],
    },
    {
      eyebrow: 'Casework',
      heading: 'Keep the case open after you reply',
      intro:
        'A reply isn’t always the end of it. Make a task from the email, give it a date and choose who’ll do the work.',
      url: 'app.pplcrm.com/tasks',
      art: {
        kind: 'table',
        title: 'Tasks',
        note: 'Sample data',
        columns: ['Task', 'About', 'Assigned to', 'Due', 'Status'],
        rows: [
          [
            { text: 'Ask the city about the streetlight' },
            { text: 'Denise Cole' },
            { text: 'Priya' },
            { text: 'Today' },
            { text: 'In progress', tone: 'info' },
          ],
          [
            { text: 'Call back about the permit' },
            { text: 'Marcus Lee' },
            { text: 'Kenneth' },
            { text: 'Tomorrow' },
            { text: 'To do', tone: 'plain' },
          ],
          [
            { text: 'Check the grant application' },
            { text: 'Lily Chen', sub: 'She’ll send the form on Friday' },
            { text: 'Priya' },
            { text: 'June 6' },
            { text: 'Waiting', tone: 'warn' },
          ],
        ],
      },
      cards: [
        {
          icon: 'view-kanban',
          title: 'List or board',
          body: 'See the same tasks as a list grouped by date, or as cards you drag from To do to Done.',
        },
        {
          icon: 'clock',
          title: 'Say what you’re waiting for',
          body: 'Mark a task Waiting and add the reason, so a colleague doesn’t chase something that’s out of your hands.',
        },
        {
          icon: 'bell',
          title: 'Reminders',
          body: 'The person who has the task is reminded when it’s due, and again if it’s late.',
        },
      ],
    },
    {
      eyebrow: 'The next call',
      heading: 'Find it on the person’s page',
      intro:
        'When Denise calls next month, whoever answers can open her page and read the emails, the tasks and the notes.',
      url: 'app.pplcrm.com/people',
      art: {
        kind: 'record',
        name: 'Denise Cole',
        facts: [
          { label: 'Address', value: '222 Alder St' },
          { label: 'Email', value: 'denise@example.org' },
          { label: 'Mobile', value: '555-0186' },
        ],
        tags: ['Streetlights'],
        tabs: ['Household', 'Tasks', 'Emails', 'Activity'],
        entries: [
          { icon: 'check-circle', text: 'Task done: ask the city about the streetlight.', when: 'Priya · today' },
          { icon: 'phone', text: 'Call: she says the light is working again.', when: 'Kenneth · today' },
          { icon: 'envelope', text: 'Email: “Streetlight out on Alder”', when: 'Priya replied on Monday' },
        ],
      },
      cards: [
        {
          icon: 'envelope',
          title: 'Emails go where they belong',
          body: 'Messages to and from someone in your contacts are listed on their page.',
        },
        {
          icon: 'home',
          title: 'Who else lives there',
          body: 'Open the household to see whether a neighbour or family member already wrote to you about the same thing.',
        },
        {
          icon: 'magnifying-glass',
          title: 'Tag the subject',
          body: 'Tag people who write about the same thing. When there’s news, you can find all of them again.',
        },
      ],
    },
  ],
  requirements: [
    {
      icon: 'banknotes',
      title: 'Grassroots plan',
      body: 'The shared inbox needs Grassroots or Movement. Tasks and contact notes are also on the Free plan.',
    },
    {
      icon: 'inbox',
      title: 'Your old mail',
      body: 'Connecting a mailbox brings in the last 48 hours. Older messages stay in Gmail or Outlook.',
    },
    {
      icon: 'lock-closed',
      title: 'Office and campaign work',
      body: 'If you run for election, use a separate workspace for the campaign and keep constituents’ requests out of it.',
    },
  ],
  related: [
    { label: 'Instructions for the shared inbox', path: '/docs/inbox' },
    { label: 'Instructions for tasks', path: '/docs/tasks' },
    { label: 'A constituency office example', path: '/use-cases/constituency-office' },
  ],
  closing: {
    heading: 'Try the sample inbox',
    body: 'Assign a message and turn it into a task. The emails are made up, and nothing you send leaves the demo.',
  },
};
