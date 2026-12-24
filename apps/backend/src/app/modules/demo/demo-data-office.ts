/**
 * The hand-curated demo dataset for `office` mode — a sitting councillor's constituency office.
 *
 * One of several — see `demo-datasets.ts` for the per-mode registry and `demo-data-types.ts` for
 * the shapes and the ground rules every dataset obeys.
 *
 * WHY THIS DERIVES FROM THE CAMPAIGN DATASET instead of inventing its own story, and why the church
 * and non-profit datasets do the opposite: a council member's office and the campaign for that same
 * seat really do work the same rolodex. A council member represents a WARD, not a riding — the two
 * words name seat areas at different levels of government, and this file used to use them
 * interchangeably. The same families live at the same addresses, care about the same issues,
 * and turn up to the same park cleanup. What differs is the WORK — casework instead of sign drops,
 * community clinics instead of a meet-and-greet, and no fundraising at all, because a publicly
 * funded office is not the legal entity that raises money (the campaign is). So the
 * people, places, companies, teammates, lists, issue assignments and survey responses are shared
 * verbatim, and every section that describes work is authored here.
 *
 * Two invariants this file exists to hold, both enforced by `demo-datasets.spec.ts`:
 *  - `office` no longer seeds 'lawn sign location' (that tag moved to the campaign column of
 *    MODE_EXTRA_TAGS), so no household here may reference it.
 *  - `office` starts with Donations off (ORG_MODE_MODULE_DEFAULTS), so `donations` and `pledges`
 *    are empty — a populated ledger behind a hidden sidebar entry is worse than no ledger.
 */

import type {
  DemoDataset,
  DemoDeliveryRequestDef,
  DemoDeliveryRouteDef,
  DemoEmailDef,
  DemoHouseholdDef,
  DemoNewsletterDef,
  DemoTaskDef,
  DemoTeamDef,
  DemoTurfDef,
  DemoVolunteerEventDef,
} from './demo-data-types';
import { allSites } from './demo-data-places';
import {
  DEMO_COMPANIES,
  DEMO_ISSUE_ASSIGNMENTS,
  DEMO_LISTS,
  DEMO_NEWSLETTERS,
  DEMO_PERSONS,
  DEMO_SUBMISSIONS,
  DEMO_TEAM,
  DEMO_TURFS,
  DEMO_USERS,
  DEMO_VOLUNTEER_EVENTS,
} from './demo-seed-data';

/** Same addresses as the campaign dataset, minus the sign locations. */
export const OFFICE_HOUSEHOLDS: DemoHouseholdDef[] = allSites({
  'hh-gladstone': { notes: 'Buzzer broken — knock loudly.' },
  'hh-kilborn-import': { notes: 'Came in on the March CSV import.' },
  'hh-frank': { notes: 'Open case: traffic calming pilot on the block.' },
});

// ── Casework (the office's actual first job) ─────────────────────────────────
// Every task names a person or company that exists in the shared dataset, so the demo reads as
// one operation rather than a to-do list about strangers.

export const OFFICE_TASKS: DemoTaskDef[] = [
  {
    name: 'Call Marc Tremblay back about the dead tree on Cooper Street',
    details:
      'City forestry has the file but no date yet. He prefers French for written follow-up — send the reference number by email after the call.',
    status: 'todo',
    priority: 'high',
    position: 1,
    dueInDays: 2,
    assignToOwner: true,
  },
  {
    name: 'Chase the sidewalk repair order for 153 James Street',
    details:
      'Heather MacDonald reported the heaved slab three weeks ago. Public works gave us a work order number — ask for a scheduled week.',
    status: 'in_progress',
    priority: 'urgent',
    position: 2,
    dueInDays: 1,
    assignToOwner: true,
  },
  {
    name: 'Get the Frank Street traffic calming pilot onto the committee agenda',
    details:
      'Kevin O’Brien and eleven neighbours want the pilot made permanent. Deadline for agenda items is the Thursday before.',
    status: 'in_progress',
    priority: 'high',
    position: 3,
    dueInDays: 4,
    assignToUser: 'u-carlos',
  },
  {
    name: 'Answer Liam Byrne on the Charlotte Street lighting request',
    details: 'Hydro says the pole audit is done. Send him the summary and close the file if he is satisfied.',
    status: 'todo',
    priority: 'medium',
    position: 4,
    dueInDays: 3,
    assignToUser: 'u-carlos',
  },
  {
    name: 'Book the Glebe Community Centre for the next community clinic',
    details: 'Waiting to hear back about availability in the last week of the month. Evening slot preferred.',
    status: 'waiting',
    priority: 'high',
    position: 5,
    dueInDays: 10,
  },
  {
    name: 'Ask Devon Clarke about hosting mobile office hours',
    details: 'Bytown Coffee Roasters has room for a table on a weeknight. Devon was open to it when we spoke in May.',
    status: 'todo',
    priority: 'medium',
    position: 6,
    dueInDays: 7,
  },
  {
    name: 'Print 250 notices for the James Street sidewalk consultation',
    details: 'Marcus Webb at Hintonburg Print Co. prints at cost — send him the artwork and confirm pickup Thursday.',
    status: 'in_progress',
    priority: 'medium',
    position: 7,
    dueInDays: 4,
    assignToUser: 'u-emma',
  },
  {
    name: 'Recruit two more volunteers for the Sandy Hill notice drop',
    details: 'Julie Lavoie offered to ask around Sweetland Avenue. Check the volunteer prospects list first.',
    status: 'in_progress',
    priority: 'medium',
    position: 8,
    dueInDays: 5,
    assignToUser: 'u-carlos',
  },
  {
    name: 'Update the intake script with what the issues survey said',
    details: 'Housing and transit are leading by a wide margin — move both to the top of the questions we ask.',
    status: 'todo',
    priority: 'low',
    position: 9,
  },
  {
    name: 'Follow up with Isabelle Fortin on the profile piece',
    details: 'She asked for two constituent interviews and a photo. Suggest Grace Okafor and Harpreet Singh.',
    status: 'waiting',
    priority: 'medium',
    position: 10,
    dueInDays: 8,
  },
  {
    name: 'Coffee with Michelle Thibault',
    details: 'Ran the last three campaigns here. Pick her brain on the block captains model before we grow the team.',
    status: 'todo',
    priority: 'medium',
    position: 11,
    dueInDays: 6,
  },
  {
    name: 'Print name badges for Saturday’s door-knock round',
    details: 'Six volunteers signed up so far — print a few blanks too.',
    status: 'todo',
    priority: 'medium',
    position: 12,
    dueInDays: 3,
    assignToOwner: true,
  },
  {
    name: 'Send welcome notes to this month’s new contacts',
    details: 'Omar, Aiko, Lucia and David all came in through the website this month.',
    status: 'done',
    priority: 'low',
    position: 13,
    completedDaysAgo: 3,
  },
  {
    name: 'Thank the Brewer Park cleanup volunteers',
    details: 'Julie, Grace, Harpreet and Amadou all showed — a short personal email each goes a long way.',
    status: 'done',
    priority: 'medium',
    position: 14,
    completedDaysAgo: 17,
  },
  {
    name: 'Draft the June ward newsletter outline',
    details: 'Lead with the sidewalk consultation, then the transit survey results, then clinic dates.',
    status: 'in_progress',
    priority: 'medium',
    position: 15,
    dueInDays: 6,
    assignToUser: 'u-emma',
  },
  {
    name: 'Clean up duplicate entries from the spring import',
    details:
      'The March CSV import created a handful of near-duplicates — review the Duplicates page and merge or dismiss.',
    status: 'todo',
    priority: 'low',
    position: 16,
  },
];

/** Same people as the campaign crew; an office calls the work what it is. */
export const OFFICE_TEAM: DemoTeamDef = {
  ...DEMO_TEAM,
  name: 'Door-knocking crew',
  description: 'The regulars who knock doors and drop notices most weekends.',
};

/** Reworded by key so the shift sign-ups (and the people in them) stay shared. */
const OFFICE_EVENT_COPY: Record<string, Pick<DemoVolunteerEventDef, 'name' | 'description' | 'slug'>> = {
  'ev-canvass': {
    name: 'Saturday door-knock round',
    slug: 'saturday-door-knock-round',
    description:
      'Year-round outreach round. Meet at the Hintonburg Community Centre for a 30-minute briefing, then pairs head out with door lists and a stack of notices. Coffee and snacks provided.',
  },
};

export const OFFICE_VOLUNTEER_EVENTS: DemoVolunteerEventDef[] = DEMO_VOLUNTEER_EVENTS.map((event) => ({
  ...event,
  ...OFFICE_EVENT_COPY[event.key],
}));

/** Only the description changes — the membership is the point and it is shared. */
const OFFICE_LIST_DESCRIPTIONS: Record<string, string> = {
  'list-volunteers': 'People who volunteered before or said they might — first call for door-knock rounds and drops.',
  'list-mainstreet': 'Business owners and managers along the commercial strips — consultations and window notices.',
};

export const OFFICE_LISTS = DEMO_LISTS.map((list) => ({
  ...list,
  description: OFFICE_LIST_DESCRIPTIONS[list.key] ?? list.description,
}));

/**
 * The shared newsletters, reworded where they talk about a campaign.
 *
 * Overridden BY KEY and only on the text fields: `links`, `recipients` and `engagement` stay
 * shared, and every `href` inside the rewritten HTML is unchanged — the seeder derives the report
 * numbers from the engagement specs by URL, so a reworded link would silently zero a click count.
 * ('nl-welcome' — "we have opened a community office" — needed no changes at all.)
 */
const OFFICE_NEWSLETTER_COPY: Record<
  string,
  Partial<Pick<DemoNewsletterDef, 'name' | 'subject' | 'preview_text' | 'html_content' | 'plain_text_content'>>
> = {
  'nl-spring': {
    name: 'Spring ward update',
    html_content:
      '<h1>Spring ward update</h1>' +
      '<p>Thirty of us spent Saturday morning at Brewer Park — <a href="https://example.org/park-cleanup-recap">see the photos</a>. ' +
      'Thank you to everyone who came out.</p>' +
      '<p>At the doors this month, transit reliability came up more than any other issue. ' +
      'We put together a <a href="https://example.org/transit-survey">two-minute survey</a> so we can bring your answers to the next community association meeting.</p>' +
      '<p>Our next round of door knocking starts soon — <a href="https://example.org/volunteer-signup">sign up here</a> if you can give a Saturday morning.</p>',
    plain_text_content:
      'Spring ward update — Brewer Park cleanup recap, a two-minute transit survey, and door-knocking sign-up. ' +
      'Survey: https://example.org/transit-survey — Volunteer: https://example.org/volunteer-signup',
  },
  'nl-june': {
    name: 'June ward update',
    subject: 'June update: sidewalk consultation and your transit survey results',
    preview_text: 'Where to have your say on the James Street sidewalks — plus what 200 of you said about transit.',
    html_content:
      '<h1>June ward update</h1>' +
      '<p>The James Street sidewalk consultation opens this Saturday at the Hintonburg Community Centre — drop in any time between 10:00 and noon.</p>' +
      '<p>Transit survey results are in: reliability beat frequency two to one. Full breakdown next issue.</p>',
    plain_text_content:
      'June ward update — James Street sidewalk consultation Saturday, 10:00–noon at the Hintonburg CC. Transit survey: reliability beat frequency two to one.',
  },
};

export const OFFICE_NEWSLETTERS: DemoNewsletterDef[] = DEMO_NEWSLETTERS.map((newsletter) => ({
  ...newsletter,
  ...OFFICE_NEWSLETTER_COPY[newsletter.key],
}));

// ── Inbox ───────────────────────────────────────────────────────────────────
// Casework: something is broken, someone owns it, and it is somewhere between arriving and being
// closed. The ownership and completeness mix every dataset holds to is described once on
// `DemoEmailDef` (demo-data-types.ts) — read that before adding or moving a message here.

export const OFFICE_EMAILS: DemoEmailDef[] = [
  {
    folder: 'inbox',
    person: 'heather-macdonald',
    subject: 'Sidewalk on James Street is still a tripping hazard',
    preview_text: 'The slab outside 468 has lifted again and my neighbour went down on it last week…',
    status: 'open',
    assignTo: 'owner',
    daysAgo: 2,
    replied: { by: 'owner', daysAgo: 1 },
    is_favourite: true,
    attachments: ['sidewalk-hazard'],
    body_html:
      '<p>Hello,</p><p>The slab outside 153 James Street has lifted again and my neighbour went down on it last week. Photo attached — you can see how far it has moved since the spring.</p><p>Is there a repair scheduled?</p><p>Heather</p>',
  },
  {
    folder: 'inbox',
    person: 'marc-tremblay',
    subject: 'Arbre mort rue Cooper / Dead tree on Cooper Street',
    preview_text: 'Bonjour! L’arbre devant le 174 rue Cooper est mort depuis l’hiver — il perd des branches…',
    status: 'open',
    assignTo: 'owner',
    daysAgo: 3,
    body_html:
      '<p>Bonjour!</p><p>L’arbre devant le 174 rue Cooper est mort depuis l’hiver et il perd des branches sur le trottoir. Est-ce que la Ville peut l’inspecter?</p><p>Merci,<br>Marc</p>',
  },
  {
    folder: 'inbox',
    person: 'kevin-obrien',
    subject: 'Please make the Frank Street pilot permanent',
    preview_text: 'Eleven of us on the block signed the note below. The bollards have changed how people drive…',
    status: 'open',
    assignTo: 'u-carlos',
    daysAgo: 4,
    body_html:
      '<p>Hi,</p><p>Eleven of us on the block signed the note below. The bollards have changed how people drive down Frank — we would like the pilot made permanent before it is taken out in the fall.</p><p>Kevin</p>',
  },
  {
    folder: 'inbox',
    person: 'devon-clarke',
    subject: 'Mobile office hours at the café — possible dates',
    preview_text: 'Happy to give you a table for the morning. The last two Thursdays of the month are open…',
    status: 'open',
    daysAgo: 1,
    attachments: ['office-hours-hold'],
    body_html:
      '<p>Hi,</p><p>Happy to give you a table for the morning — people are in and out from about eight. The last two Thursdays of the month are open right now. Calendar hold attached for the first one.</p><p>Devon<br>Bytown Coffee Roasters</p>',
  },
  {
    folder: 'inbox',
    person: 'fatima-elsayed',
    subject: 'Newsletter swap with the community association?',
    preview_text: 'Our association newsletter goes to about 900 households in Westboro. Would you be open to…',
    status: 'open',
    assignTo: 'u-emma',
    daysAgo: 3,
    replied: { by: 'u-emma', daysAgo: 1 },
    attachments: ['westboro-circulation'],
    body_html:
      '<p>Hello,</p><p>Our association newsletter goes to about 900 households in Westboro. Would you be open to trading a short update from the office next month?</p><p>Our last three months of circulation are attached.</p><p>Fatima</p>',
  },
  {
    folder: 'inbox',
    person: 'isabelle-fortin',
    subject: 'Interview request: how the office handles casework',
    preview_text: 'I am writing about what constituents actually get when they call a ward office. Could we set up…',
    status: 'open',
    assignTo: 'u-natalie',
    daysAgo: 5,
    body_html:
      '<p>Hi,</p><p>I am writing about what constituents actually get when they call a ward office. Could we set up 30 minutes this week? I would also love to speak with two people whose cases you closed.</p><p>Isabelle Fortin</p>',
  },
  {
    folder: 'inbox',
    person: 'grace-okafor',
    subject: 'Riverkeepers — shoreline cleanup partnership',
    preview_text: 'Following up from the cleanup — the board reviews community partnerships quarterly, and the…',
    status: 'closed',
    assignTo: 'owner',
    daysAgo: 15,
    replied: { by: 'owner', daysAgo: 14 },
    forwarded: { by: 'owner', daysAgo: 13 },
    body_html:
      '<p>Hello,</p><p>Following up from the cleanup — the board reviews community partnerships quarterly, and the next window opens in three weeks. I can walk you through the process.</p><p>Grace</p>',
  },
  {
    folder: 'sent',
    person: 'heather-macdonald',
    subject: 'Re: Sidewalk on James Street is still a tripping hazard',
    preview_text: 'Thanks Heather — the work order is filed as SW-4471 and public works has it for this season…',
    status: 'closed',
    daysAgo: 1,
    body_html:
      '<p>Thanks Heather,</p><p>The work order is filed as SW-4471 and public works has it for this season. I have asked for a scheduled week and will let you know the moment I have one.</p>',
  },

  // Nobody has picked these up yet. The older one is well past a working day on purpose, so the
  // list shows what an overdue first response looks like next to one that only just landed.
  {
    folder: 'inbox',
    person: 'dmitri-petrov',
    subject: 'Garbage missed on our side of the street — second week',
    preview_text: 'The even numbers were collected and we were not. Same last Tuesday…',
    status: 'open',
    daysAgo: 0,
    body_html:
      '<p>The even numbers were collected and we were not. Same last Tuesday.</p>' +
      '<p>Four households on this stretch are now holding two weeks of it. Who do I call, or can you?</p><p>Dmitri Petrov</p>',
  },
  {
    folder: 'inbox',
    person: 'ted-wilson',
    subject: 'Windrow across the driveway again',
    preview_text: 'The plough came through at six and we were shut in until a neighbour dug us out…',
    status: 'open',
    daysAgo: 8,
    body_html:
      '<p>The plough came through at six and we were shut in until a neighbour dug us out. That is three times this winter.</p>' +
      '<p>I am 78 and Norma is older. Is there a list for this, and if there is, how do we get on it?</p><p>Ted Wilson</p>',
  },

  // Assigned, being worked, no answer sent yet.
  {
    folder: 'inbox',
    person: 'liam-byrne',
    subject: 'Charlotte Street lighting — still dark at the corner',
    preview_text: 'The audit was in March. Nothing has changed on the ground since…',
    status: 'open',
    assignTo: 'u-carlos',
    daysAgo: 2,
    replied: { by: 'u-carlos', daysAgo: 1 },
    body_html:
      '<p>The audit was in March and nothing has changed on the ground since. The corner by the alley is the one that matters — people cut through it after the bus.</p>' +
      '<p>Is there a result from the audit I can read?</p><p>Liam</p>',
  },
  {
    folder: 'inbox',
    person: 'julie-lavoie',
    subject: 'Sweetland notice drop — I can take two streets',
    preview_text: 'Give me Sweetland and Blackburn and I will have them out before the weekend…',
    status: 'open',
    assignTo: 'owner',
    daysAgo: 2,
    body_html:
      '<p>Give me Sweetland and Blackburn and I will have them out before the weekend.</p>' +
      '<p>Do not give me Range Road — half of it is student rentals and the notices end up on the porch floor.</p><p>Julie</p>',
  },
  {
    folder: 'inbox',
    person: 'marcus-webb',
    subject: 'Proof for the 250 consultation notices',
    preview_text: 'Proof attached. The date is the one thing I cannot check for you — please read it twice…',
    status: 'open',
    assignTo: 'u-emma',
    daysAgo: 2,
    forwarded: { by: 'u-emma', daysAgo: 1 },
    attachments: ['consultation-notice-proof'],
    body_html:
      '<p>Hi,</p><p>Proof attached. The date is the one thing I cannot check for you — please read it twice.</p>' +
      '<p>Approve today and they are ready for Thursday pickup.</p><p>Marcus<br>Hintonburg Print Co.</p>',
  },
  {
    folder: 'inbox',
    person: 'anna-kowalski',
    subject: 'Bus shelter glass out for a month',
    preview_text: 'Gladstone and Bay. It went in early May and nobody has been…',
    status: 'open',
    assignTo: 'u-natalie',
    daysAgo: 6,
    body_html:
      '<p>Gladstone and Bay. The glass went in early May and nobody has been out since.</p>' +
      '<p>People stand in the rain beside a shelter, which is a strange thing to watch every morning.</p><p>Anna Kowalski</p>',
  },
  {
    folder: 'inbox',
    person: 'kevin-obrien',
    subject: 'Frank Street — the signatures, properly this time',
    preview_text: 'You asked for names and addresses rather than a list of first names…',
    status: 'open',
    assignTo: 'u-carlos',
    daysAgo: 5,
    attachments: ['frank-street-petition'],
    body_html:
      '<p>You asked for names and addresses rather than a list of first names, so here it is properly.</p>' +
      '<p>Eleven households. Two more would sign if the committee date moves later in the month.</p><p>Kevin</p>',
  },

  // Answered, waiting on them.
  {
    folder: 'sent',
    person: 'liam-byrne',
    subject: 'Re: Charlotte Street lighting — still dark at the corner',
    preview_text: 'The audit is back and I am reading it — one thing to check with hydro before I send it on…',
    status: 'open',
    assignTo: 'u-carlos',
    daysAgo: 1,
    body_html:
      '<p>Liam,</p><p>The audit is back and I am reading it now. There is one line about the alley corner I want to check with hydro before I send you the summary, because I think they have measured the wrong pole.</p>' +
      '<p>You will have it this week either way.</p>',
  },
  {
    folder: 'sent',
    person: 'fatima-elsayed',
    subject: 'Re: Newsletter swap with the community association?',
    preview_text: 'Yes — 250 words and a photo, and we will run yours in the June ward update…',
    status: 'open',
    assignTo: 'u-emma',
    daysAgo: 1,
    body_html:
      '<p>Fatima,</p><p>Yes. Two hundred and fifty words and a photo from us, and we will run the same from you in the June ward update.</p>' +
      '<p>What is your cut-off date? Ours is the 18th and we have never once met it.</p>',
  },

  // Passed on to someone else. The original carries the `forwarded` marker for it.
  {
    folder: 'sent',
    person: 'julie-lavoie',
    subject: 'Fwd: Proof for the 250 consultation notices',
    preview_text: 'This is the notice for your two streets. Could you check the date as well?…',
    status: 'open',
    assignTo: 'u-emma',
    daysAgo: 1,
    body_html:
      '<p>Hi Julie,</p><p>This is the notice for your two streets. Could you check the date as well before I approve it? Marcus’s note is below.</p><p>Emma</p>' +
      '<blockquote><p>The date is the one thing I cannot check for you — please read it twice.</p><p>Marcus<br>Hintonburg Print Co.</p></blockquote>',
  },
  {
    folder: 'sent',
    person: 'michelle-thibault',
    subject: 'Fwd: Riverkeepers — shoreline cleanup partnership',
    preview_text: 'You dealt with their board last term. Is there anything we should know first?…',
    status: 'closed',
    assignTo: 'owner',
    daysAgo: 13,
    body_html:
      '<p>Michelle,</p><p>You dealt with their board last term. Is there anything we should know before we send the forms? Grace’s note is below.</p>' +
      '<blockquote><p>The board reviews community partnerships quarterly, and the next window opens in three weeks.</p><p>Grace</p></blockquote>',
  },

  // Closed cases.
  {
    folder: 'sent',
    person: 'grace-okafor',
    subject: 'Re: Riverkeepers — shoreline cleanup partnership',
    preview_text: 'Booked for the next window. Send the forms and we will have them back the same week…',
    status: 'closed',
    assignTo: 'owner',
    daysAgo: 14,
    body_html:
      '<p>Grace,</p><p>Booked for the next window. Send the forms over and we will have them back the same week rather than the day before, for once.</p>' +
      '<p>Thank you for walking us through it.</p>',
  },
  {
    folder: 'inbox',
    person: 'harpreet-singh',
    subject: 'Pitch lights — they came on Tuesday',
    preview_text: 'Whatever you said to whoever you said it to, it worked. Two hundred kids…',
    status: 'closed',
    assignTo: 'u-carlos',
    daysAgo: 13,
    body_html:
      '<p>Whatever you said to whoever you said it to, it worked. The lights came on Tuesday.</p>' +
      '<p>Two hundred kids get their evenings back. Come to a game and let them thank you themselves.</p><p>Harpreet</p>',
  },
  {
    folder: 'inbox',
    person: 'vincenzo-rossi',
    subject: 'Loading zone in front of the shop',
    preview_text: 'Signed, painted and being respected, mostly. Closing this off from my end…',
    status: 'closed',
    assignTo: 'u-carlos',
    daysAgo: 24,
    body_html:
      '<p>Signed, painted, and being respected, mostly. Closing this off from my end.</p>' +
      '<p>Eight months is a long time for thirty feet of paint, but it is done.</p><p>Vincenzo</p>',
  },
  {
    folder: 'inbox',
    person: 'michelle-thibault',
    subject: 'The old casework log',
    preview_text: 'I found the binder from the last term in my basement. You may want it…',
    status: 'closed',
    assignTo: 'owner',
    daysAgo: 19,
    body_html:
      '<p>I found the binder from the last term in my basement. Every file that came through the office for four years, with what actually resolved them.</p>' +
      '<p>You may want it. I am not scanning it.</p><p>Michelle</p>',
  },
  {
    folder: 'sent',
    person: 'omar-khalil',
    subject: 'Welcome to the ward',
    preview_text: 'You are new on the street, so here is how to reach the office and what we can help with…',
    status: 'closed',
    assignTo: 'u-natalie',
    daysAgo: 10,
    body_html:
      '<p>Hello Omar,</p><p>You are new on the street, so: this address reaches the office directly, the phone is answered between nine and four, and there is a drop-in clinic in the last week of most months.</p>' +
      '<p>Roads, parks, garbage, permits, noise, and anything you cannot work out who to call about — start with us.</p>',
  },
];

// ── Door knocking ───────────────────────────────────────────────────────────
// The same cut turfs and the same knocks — an office knocks year-round. Only the notes that talk
// about signs are rewritten, keyed by household (each appears in exactly one turf).

const OFFICE_TURF_NOTES: Record<string, string> = {
  'turf-cooper-maclaren': 'First turf out the door this season — every door attempted.',
  'turf-frank-bay': 'Being knocked right now — Saturday afternoon shift.',
};

const OFFICE_KNOCK_NOTES: Record<string, string> = {
  'hh-cooper': 'Asked about the dead tree out front — case opened for him.',
};

export const OFFICE_TURFS: DemoTurfDef[] = DEMO_TURFS.map((turf) => ({
  ...turf,
  notes: OFFICE_TURF_NOTES[turf.key] ?? turf.notes,
  knocks: turf.knocks?.map((knock) => ({
    ...knock,
    notes: OFFICE_KNOCK_NOTES[knock.household] ?? knock.notes,
  })),
}));

// ── Deliveries ──────────────────────────────────────────────────────────────
// Same mechanism as the campaign's sign drops, different cargo: ward newsletters, meeting notices
// and consultation flyers. Every request is `manual` — office mode seeds no public request form
// (the campaign's yard-sign form is campaign-only), so a `web_form` source here would point at an
// intake path this workspace does not have.

export const OFFICE_DELIVERY_REQUESTS: DemoDeliveryRequestDef[] = [
  // New — waiting to be triaged (populates the New tab + selection bar).
  {
    key: 'dr-maclaren',
    household: 'hh-maclaren',
    person: 'priya-sharma',
    status: 'new',
    source: 'manual',
    createdDaysAgo: 1,
    notes: 'Asked for printed copies for the whole building.',
  },
  {
    key: 'dr-arlington',
    household: 'hh-arlington',
    person: 'devon-clarke',
    status: 'new',
    source: 'manual',
    createdDaysAgo: 2,
  },
  {
    key: 'dr-sweetland',
    household: 'hh-sweetland',
    person: 'julie-lavoie',
    status: 'new',
    source: 'manual',
    notes: 'Julie will hand the rest of Sweetland out herself if we drop a bundle.',
    createdDaysAgo: 2,
  },
  {
    key: 'dr-charlotte',
    household: 'hh-charlotte',
    person: 'liam-byrne',
    status: 'new',
    source: 'manual',
    createdDaysAgo: 3,
  },

  // Approved and ready to plan — geocoded, not yet on a route ("N ready").
  {
    key: 'dr-kilborn',
    household: 'hh-kilborn',
    person: 'ayesha-rahman',
    status: 'approved',
    source: 'manual',
    createdDaysAgo: 5,
  },
  {
    key: 'dr-holmwood',
    household: 'hh-holmwood',
    person: 'gordon-ferguson',
    status: 'approved',
    source: 'manual',
    createdDaysAgo: 5,
  },
  {
    key: 'dr-halifax',
    household: 'hh-halifax',
    person: 'carla-rossi',
    status: 'approved',
    source: 'manual',
    notes: 'Large print, please.',
    createdDaysAgo: 6,
  },
  {
    key: 'dr-marlborough',
    household: 'hh-marlborough',
    person: 'grace-okafor',
    status: 'approved',
    source: 'manual',
    createdDaysAgo: 6,
  },

  // Declined — not every household wants paper.
  {
    key: 'dr-bay',
    household: 'hh-bay',
    person: 'norma-wilson',
    status: 'declined',
    source: 'manual',
    notes: 'Asked for email only — no paper.',
    createdDaysAgo: 8,
  },
  {
    key: 'dr-pleasantpark',
    household: 'hh-pleasantpark',
    person: 'bruce-whitfield',
    status: 'declined',
    source: 'manual',
    notes: 'Do-not-contact — declined.',
    createdDaysAgo: 9,
  },

  // Delivered on the completed route (status is derived from the delivered stop).
  {
    key: 'dr-byron',
    household: 'hh-byron',
    person: 'heather-macdonald',
    status: 'delivered',
    source: 'manual',
    createdDaysAgo: 7,
  },
  {
    key: 'dr-armstrong',
    household: 'hh-armstrong',
    person: 'jake-morrison',
    status: 'delivered',
    source: 'manual',
    createdDaysAgo: 7,
  },
  {
    key: 'dr-kirkwood',
    household: 'hh-kirkwood',
    person: 'fatima-elsayed',
    status: 'delivered',
    source: 'manual',
    createdDaysAgo: 7,
  },

  // The in-progress route: one delivered, two still pending (approved + routed).
  {
    key: 'dr-fifth',
    household: 'hh-fifth',
    person: 'nadia-haddad',
    status: 'delivered',
    source: 'manual',
    createdDaysAgo: 4,
  },
  {
    key: 'dr-powell',
    household: 'hh-powell',
    person: 'rebecca-stein',
    status: 'approved',
    source: 'manual',
    createdDaysAgo: 4,
  },
  {
    key: 'dr-sunnyside',
    household: 'hh-sunnyside',
    person: 'harpreet-singh',
    status: 'approved',
    source: 'manual',
    createdDaysAgo: 4,
  },
];

export const OFFICE_DELIVERY_ROUTES: DemoDeliveryRouteDef[] = [
  {
    key: 'route-westboro',
    name: 'Centretown notice drop',
    status: 'completed',
    volunteerPerson: 'jake-morrison',
    start: 'west',
    scheduledInDays: -3,
    stops: [
      { request: 'dr-byron', status: 'delivered', actedVia: 'volunteer_link', actedHoursAgo: 72 },
      { request: 'dr-armstrong', status: 'delivered', actedVia: 'volunteer_link', actedHoursAgo: 71 },
      { request: 'dr-kirkwood', status: 'delivered', actedVia: 'volunteer_link', actedHoursAgo: 71 },
    ],
  },
  {
    key: 'route-glebe',
    name: 'Sandy Hill notice drop',
    status: 'in_progress',
    volunteerPerson: 'julie-lavoie',
    start: 'south',
    shared: true,
    scheduledInDays: 0,
    stops: [
      { request: 'dr-fifth', status: 'delivered', actedVia: 'volunteer_link', actedHoursAgo: 2 },
      { request: 'dr-powell', status: 'pending' },
      { request: 'dr-sunnyside', status: 'pending' },
    ],
  },
];

/** The constituency-office dataset, bundled for `demo-datasets.ts`. */
export const OFFICE_DEMO_DATASET: DemoDataset = {
  companies: DEMO_COMPANIES,
  households: OFFICE_HOUSEHOLDS,
  persons: DEMO_PERSONS,
  users: DEMO_USERS,
  tasks: OFFICE_TASKS,
  lists: OFFICE_LISTS,
  team: OFFICE_TEAM,
  volunteerEvents: OFFICE_VOLUNTEER_EVENTS,
  newsletters: OFFICE_NEWSLETTERS,
  submissions: DEMO_SUBMISSIONS,
  issueAssignments: DEMO_ISSUE_ASSIGNMENTS,
  emails: OFFICE_EMAILS,
  turfs: OFFICE_TURFS,
  deliveryRequests: OFFICE_DELIVERY_REQUESTS,
  deliveryRoutes: OFFICE_DELIVERY_ROUTES,
  // An office does not fundraise — the candidate's own campaign entity does, on its own books. No gifts means
  // nothing to receipt, and office mode hides Donations at signup anyway.
  pledges: [],
  donations: [],
  receipts: [],
  receiptSettings: {},
  statementRun: null,
};
