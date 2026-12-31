import type { TilesStory } from '../story/story-types';

/** The three illustrated tools on the Features page. The plan note has to match GATED_FEATURES in
 * libs/common/src/lib/billing/plans.ts. */
export const FEATURE_TILES: TilesStory = {
  heading: 'Look after volunteers, donations and newsletters',
  tiles: [
    {
      tone: 'night',
      label: 'Volunteer shifts',
      heading: 'See who’s coming on Saturday',
      body: 'Post your shifts and share the link. As people sign up, you can see which spots are still open.',
      link: { label: 'See volunteers', path: '/features/volunteers' },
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
      link: { label: 'See donations', path: '/features/fundraising' },
      art: { kind: 'chart', caption: 'Sample donations by month' },
    },
    {
      tone: 'mist',
      label: 'Newsletters',
      heading: 'Tell people what you’ve been up to',
      body: 'Write your newsletter and send it now or schedule it for later. Afterwards, you can check whether it was delivered.',
      link: { label: 'See newsletters', path: '/features/email' },
      art: { kind: 'email', subject: 'What we got done this month' },
    },
  ],
  planNote:
    'Every plan includes newsletters. Lists, donations, volunteer shifts and automatic welcome emails start with Grassroots. The shared inbox is part of Movement. Canvassing is part of the Campaign add-on.',
};
