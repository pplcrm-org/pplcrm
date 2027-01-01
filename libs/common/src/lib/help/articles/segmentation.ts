import type { HelpArticle } from '../help-types';

export const SEGMENTATION_ARTICLES: HelpArticle[] = [
  {
    id: 'tags-issues',
    category: 'segmentation',
    title: 'Tags and issues',
    summary: 'Use tags to group contacts and issues to track what matters to them.',
    keywords: ['tag', 'label', 'issue', 'interest', 'categorize', 'organize', 'bulk tag', 'remove tag'],
    related: ['lists', 'filters', 'bulk-actions', 'newsletters'],
    blocks: [
      {
        kind: 'p',
        text: 'Use tags such as **major-donor** or **lawn-sign** to describe a record. Use issues for topics a supporter cares about, such as public transit. To mark someone as a volunteer or staff member, use the status fields under **Campaign standing** on their page.',
      },
      { kind: 'h2', id: 'apply', text: 'Apply tags' },
      {
        kind: 'list',
        items: [
          'On a profile: add or remove tags directly on the record.',
          'In bulk: select rows in a grid and use **Add tag** to label hundreds at once; see [Selection, bulk actions, and merging](/help/bulk-actions).',
          'On import: tag an incoming CSV so you can always find that cohort again; see [Import data from CSV](/help/import).',
        ],
      },
      { kind: 'h2', id: 'use', text: 'Filter contacts and select newsletter recipients' },
      {
        kind: 'p',
        text: 'Select several tags in a grid to find records with any of those tags. The issue filter works the same way. Each group appears as a single filter you can remove. To include or exclude tags when choosing recipients, see [Create and send a newsletter](/help/newsletters).',
      },
      { kind: 'h2', id: 'manage', text: 'Manage the vocabulary (administrators)' },
      {
        kind: 'p',
        text: 'Administrators curate the shared vocabulary under [Tags & issues](/tags) in the Data section. One entry, two tabs: [Tags](/tags) and [Issues](/issues). Each tab opens with a sentence naming the whole vocabulary: how many tags or issues exist, how many applications, and (on Tags) how many have not been used in 90 days.',
      },
      {
        kind: 'list',
        items: [
          '**Rename** updates the label everywhere it is referenced: on people, in saved lists, on forms, in newsletters and in automations. One rename, one pass.',
          '**Merge into another tag/issue** ("Move everyone to…") folds a duplicate label into the one you pick; everyone carrying the old label ends up carrying the new one, and the old label is deleted. Lists, forms, newsletters and automations that used the old label use the new one. The merge itself does not start any automation, but from then on an automation that started from the old label starts whenever the new one is added.',
          '**Delete**: the confirmation names how many applications would be affected, so you never delete a label blind. A label cannot be deleted while a newsletter that has not been sent excludes it, because the people with it would then receive that newsletter. The same goes for a newsletter that excludes a smart list with a rule that looks for the label. The message names the newsletter.',
          'The PEOPLE / PEOPLE INTERESTED count on each row is a door. Click it to open the People grid pre-filtered to that exact tag or issue.',
        ],
      },
      {
        kind: 'p',
        text: 'The [Issues](/issues) tab additionally ranks by interest with a trend (new applications in the last 30 days) and a top area — the ward, riding or precinct where that issue comes up most, named with your campaign’s own word for it (see [What office a campaign is running for](/help/campaign-jurisdictions)). Issues exist to tell the policy team what people care about, not to describe who someone is, which is what tags are for.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'A tag taxonomy that stays useful',
        text: 'If your team uses both “donor” and “Donors”, a filter for one may miss contacts tagged with the other. Merge the tags so everyone can use the same name.',
      },
    ],
  },
  {
    id: 'lists',
    category: 'segmentation',
    title: 'Smart and static lists',
    summary:
      'Smart lists update automatically when contacts match your rules. With a static list, you choose who to add or remove.',
    keywords: [
      'list',
      'audience',
      'segment',
      'static list',
      'smart list',
      'dynamic list',
      'snapshot',
      'membership',
      'rule',
      'query',
      'all subscribers',
      'all volunteers',
      'built-in list',
      'system list',
      'undeletable',
      'ward',
      'precinct',
      'riding',
      'district',
    ],
    related: ['tags-issues', 'filters', 'district-boundaries', 'newsletters'],
    blocks: [
      {
        kind: 'p',
        text: 'A list groups people or households. You can use it to filter a grid, send a newsletter, plan a canvass or follow up on form responses. **Send newsletter** on the page of a list of people starts a [newsletter](/help/newsletters) with that list already chosen.',
      },
      { kind: 'h2', id: 'smart', text: 'Smart lists update automatically' },
      {
        kind: 'p',
        text: 'For example, create a rule for people in Springfield with the **lawn-sign** tag. When you add the tag to a Springfield resident, they join the list. Remove the tag or change their address to another city and they leave the list.',
      },
      { kind: 'h2', id: 'static', text: 'Static lists change only when you change them' },
      {
        kind: 'p',
        text: 'A static list saves the people or households that match when you create it. It does not change when their details change. Use a static list to keep a record of who attended an event.',
      },
      {
        kind: 'steps',
        items: [
          {
            title: 'Add to a static list',
            detail:
              'On [People](/people) or [Households](/households), select the records and choose **Add to list**. Pick a static list, or choose **New list…** and enter a name. Records that are on the list already stay on it once.',
          },
          {
            title: 'Remove from a static list',
            detail:
              'Open the list, select the records in **Members** and choose **Remove from list**. Only the list changes. The people or households themselves are kept.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'An automation can also add people, with its **Add to list** step. Adding somebody to a list starts the automations that run when a person joins that list. You cannot add to or remove from a smart list by hand: change its rules or the details of the person instead.',
      },
      { kind: 'h2', id: 'built-in', text: 'The two lists you always have' },
      {
        kind: 'p',
        text: 'Every context starts with two built-in smart lists, marked “Built in” in the table: **All Subscribers** (everyone who has opted in to email in this context) and **All Volunteers** (everyone with a volunteer standing, at any stage). They refresh themselves like any smart list, and they are always there — including while you are exploring the demo data, and after you clear it. Because other things point at them, they cannot be deleted or renamed; you can edit their description. If you want a variation, make your own smart list from the same rule.',
      },
      { kind: 'h2', id: 'create', text: 'Create a list' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Lists](/lists) and click +',
            detail: 'Name the list something your teammates will recognize in a dropdown.',
          },
          {
            title: 'Choose Smart or Static',
            detail:
              'Choose **Smart** to keep the list in sync with your rules. Choose **Static** to save the current matches.',
          },
          {
            title: 'Choose People or Households',
            detail:
              'Choose whether each entry represents one person or everyone at an address. If you change this after adding rules, rules that do not apply to the new type are removed.',
          },
          {
            title: 'Build the rule',
            detail:
              'Choose whether records must match all or any of the conditions. You can group conditions within other groups. For example, combine a precinct number with a rule for households nobody has visited. Every rule needs a value, except rules such as “is set” and “is empty”. You cannot create the list while a value is missing. Check the preview to see how many records match.',
          },
          {
            title: 'Create it',
            detail:
              'Check the count before saving. A smart list keeps updating after you save it. A static list starts with the records in the preview.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'Already filtering [People](/people) or [Households](/households)? Select **Save as smart list** beside the filters to start with those filters as the rules. See [Filters and the query builder](/help/filters).',
      },
      {
        kind: 'list',
        items: [
          '**Contact details and status**. Filter people by name, address, tags, issues, volunteer or staff status, email subscription, support level, voting status or do-not-contact preference. Choose a status or use **is set** or **is not set**.',
          '**Custom fields**. Filter people by the [fields your organization added](/help/custom-fields). Numbers and dates can be compared, such as a renewal date before a day you choose.',
          '**Electoral area**. Look for your campaign’s local term, such as precinct. Until you add a [boundary map](/help/district-boundaries) or import area names, this field won’t match any records.',
          '**Campaign activity**. Filter by days since a donation, door knock, event registration, attended event or missed event, total donations this year or an active recurring pledge. **Issues named in surveys** finds what people said to that campaign at the door or on a survey form. The year starts and ends at midnight in Toronto, as on receipts. You can also filter households by days since the last knock.',
          '**Workspace activity**. Days since a newsletter open or since someone last volunteered include activity across campaigns. Volunteering is a shift or an outing with the canvassing app. **People referred** counts the people linked to someone as referred by them. **Preferred contact** finds people who want a call or an email.',
          '**Dates**. For days since the last visit, “is at most 90” means within the last 90 days. “Is not set” means there’s no recorded visit.',
        ],
      },
      { kind: 'h2', id: 'no-value', text: 'How filters handle missing values' },
      {
        kind: 'p',
        text: 'For example, a person with no recorded support level may be left out of a rule that excludes one level. Check the wording of the operator.',
      },
      {
        kind: 'list',
        items: [
          '**Is set, but not** and **is set, without** leave out records with no value. You see these on status fields, names, email, phone, address, notes, company, and the electoral areas. “Support level is set, but not Strong” does not include people whose support level is unknown, and “City is set, but not Ottawa” does not include people with no city.',
          '**Has one that’s not**, **has one without** and **has one not equal to** appear on tags and issues. They match records with at least one other tag or issue, even if the record also has the one you name. Records with no tags or issues are left out. These rules cannot find everyone who lacks a particular tag.',
          '**Is not** appears on the yes/no questions: do not contact, deceased, and recurring pledge. Everyone has an answer to these, so nobody is left out for a missing one.',
        ],
      },
      {
        kind: 'p',
        text: 'To include every record with no value, press **Add group**, set that group to **Any of these**, and put two conditions in it: “City is set, but not Ottawa” and “City is empty”. On status fields and areas, the second rule is “is not set”.',
      },
      { kind: 'h2', id: 'table', text: 'Read the Lists table' },
      {
        kind: 'list',
        items: [
          '**List**: click a name to see the members, newsletters sent to the list and its history.',
          '**Type**: a Smart or Static chip.',
          '**Of**: People or Households.',
          '**Definition**: the rule written as a plain sentence.',
          '**Members**: how many records are in the list right now.',
          '**Last used in**: the most recent newsletter, form, or turf that used this list.',
          '**Updated**: when the list last changed.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Before you delete a list',
        text: 'Check the confirmation for newsletters, forms and turfs that use the list. Deleting it leaves the people and households in your workspace. You can’t delete a list while a newsletter that has not been sent excludes it, because the people on it would then receive that newsletter. In that case you get no question, but a message that names the newsletter. You also can’t delete the two built-in lists.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Smart lists with an unfinished rule',
        text: 'An older smart list may have a rule without a value. That rule is skipped, so the list can hold more people than you meant. Its page shows a warning, and you cannot send a newsletter to it, cut turfs from it or use it in an automation. Make a new list with complete rules instead. If a newsletter excludes the older list, everyone on it is still left out.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Lists are how good newsletters start',
        text: 'If you send a newsletter to a smart list, the recipients depend on who matches on the day you send it. See [Create and send a newsletter](/help/newsletters).',
      },
    ],
  },
];
