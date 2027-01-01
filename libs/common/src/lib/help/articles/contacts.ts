import type { HelpArticle } from '../help-types';

export const CONTACTS_ARTICLES: HelpArticle[] = [
  {
    id: 'add-people',
    category: 'contacts',
    title: 'Add and edit people',
    summary: 'Add a contact, update their details and see when your changes are saved.',
    keywords: ['add person', 'create contact', 'new person', 'edit person', 'contact details', 'unsaved changes'],
    related: ['person-profile', 'import', 'tags-issues', 'households'],
    blocks: [
      { kind: 'h2', id: 'add-one', text: 'Add a person' },
      {
        kind: 'steps',
        items: [
          { title: 'Open [People](/people)', detail: 'Select **People** under **Work** in the sidebar.' },
          { title: 'Click the + button in the toolbar', detail: 'The new-person form opens.' },
          {
            title: 'Fill in what you know',
            detail:
              'Enter at least a name, an email or a phone number. Everything else is optional. If there’s a problem with an entry, a message appears below the field as you type.',
          },
          {
            title: 'Save',
            detail: 'The new profile opens. You can now add tags, assign a household or create a follow-up task.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'In the **Campaign standing** section, check which campaign is selected before you enter a **support level**, **voting status** or **email subscription**. These settings apply only to that campaign. **Do-not-contact** applies across all campaigns. You can leave the fields as “Unknown” and update them later on the person’s profile.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Add several people at once',
        text: '[Import data from CSV](/help/import), then review potential matches in [Duplicates](/help/duplicates).',
      },
      { kind: 'h2', id: 'editing', text: 'Edit an existing person' },
      {
        kind: 'p',
        text: 'Open the person’s profile and select Edit to use the full form. To change a single value in the grid, click the cell. It flashes green when saved. Click the undo arrow in the toolbar to reverse a grid edit.',
      },
      {
        kind: 'p',
        text: 'In the form, tags and issues offer suggestion chips drawn from values already in use. Click one to apply it instead of retyping. Addresses belong to households, so everyone at one address stays in sync. **Assign household** lists the households you have. **New address** is for one that is not among them: pick a suggestion or type it in, then select **Use this address**. If that address already has a household, the person joins it and no second one is made. To correct an address, use the “Edit on household” link.',
      },
      {
        kind: 'p',
        text: 'If you leave the form before saving, pplCRM lists the fields you’ve changed and asks whether to discard those changes.',
      },
      { kind: 'h2', id: 'deleting', text: 'Delete with care' },
      {
        kind: 'p',
        text: 'Choose Delete from the record menu or select rows in the grid. Before you confirm, check the selection. Deleting someone also removes them from lists and histories that reference them.',
      },
    ],
  },
  {
    id: 'person-profile',
    category: 'contacts',
    title: 'Inside a person profile',
    summary: 'Find someone’s emails, donations, event registrations and volunteer history.',
    keywords: ['profile', 'person view', 'detail page', 'tabs', 'history', 'activity', 'donations tab', 'emails tab'],
    related: ['add-people', 'activity-log', 'donations', 'events-shifts'],
    blocks: [
      {
        kind: 'p',
        text: 'In [People](/people), click a name in the first column. The profile header shows the person’s name and status. The count on each tab tells you how many entries it contains.',
      },
      {
        kind: 'p',
        text: 'The circle beside a name shows the person’s initials. Its color only helps you tell people apart. In the People list and on the profile, a small badge on the circle marks some people: a red bar for **do not contact**, a heart for a **volunteer**, a star for **staff**. Each person gets one badge at most, and **do not contact** always comes first. Hold the pointer over the badge to read what it means.',
      },
      {
        kind: 'p',
        text: 'The record’s facts stand in sections beside the tabs, or above them on a narrow window. **Contact** holds the essentials: email, phone, address (which links to the household), and preferred contact channel. **Custom fields** holds the values of [fields your organization added](/help/custom-fields), if the person has any. **Tags, issues and notes** holds the tags, the issues of interest and your notes. Type a tag or issue there and press Enter to add it, or select its × to remove it. Each change is saved at once.',
      },
      {
        kind: 'p',
        text: '**Campaign standing** holds what varies per campaign: this person’s **support level** (Strong through Against; “Unknown” just means never asked), their **voting status** during an election, their **yard sign** (whether their household requested one and whether it has been delivered; see [Deliveries](/help/deliveries)), their **email consent** for the context you are working in (or the date they unsubscribed from all your emails), and the global **do-not-contact** override. It always shows the campaign you are working in — your assigned campaign, or, for admins, the context selected under **Workspace → Campaigns**.',
      },
      {
        kind: 'p',
        text: 'Select **Log an interaction** in the header. Choose **call**, **door knock**, **email or note**, or **meeting** and add a note if needed. The entry appears in **Activity**. You can log interactions the same way on household and company records.',
      },
      { kind: 'h2', id: 'tabs', text: 'Profile tabs' },
      {
        kind: 'list',
        items: [
          '**Household**: everyone at the same address.',
          '**Connections**: the people this person is linked to (referrals, relationships, and other ties), separate from who they live with. Adding or removing one appears in **Activity**.',
          '**Tasks**: the tasks about this person, open ones first. The number on the tab counts the open ones. Select **New task** at the top of the profile to add one, and the check mark beside a task to finish or reopen it. See [Tasks: list and board](/help/tasks).',
          '**Emails**: messages exchanged with this person through the [Inbox](/inbox), followed by their newsletter engagement (opens, clicks, bounces).',
          '**Donations**: every gift on record, showing date, amount, method (card or manual, with a “· monthly” note for pledge-linked gifts), and what the donor was sent — the tax receipt number where one has been issued, otherwise the donation receipt that went out when the gift arrived. Click the chip to open the gift. An active monthly pledge also lights up a “Monthly donor” chip beside the name.',
          '**Volunteer**: their shifts, their canvassing outings and the hours of both.',
          '**Events**: event registrations and attendance.',
          '**Activity**: the running history of this record, pairing the interactions you log (calls, door knocks, notes, meetings) with the audit trail of edits, newest first. It sits last, as it does on every record.',
        ],
      },
      { kind: 'h2', id: 'navigating', text: 'Move between profiles' },
      {
        kind: 'p',
        text: 'Arriving from a filtered grid, the header shows “N of M filtered” with previous/next arrows. Use `J` and `K` to walk the whole set hands-on-keyboard. See [Finding your way around](/help/getting-around).',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Assign a household from the profile',
        text: 'If the person doesn’t belong to a household yet, select **Edit person**. Under **Address**, choose a household you have or enter a new address.',
      },
    ],
  },
  {
    id: 'custom-fields',
    category: 'contacts',
    title: 'Custom fields',
    summary: 'Add up to 20 fields of your own to people, such as a membership number or a renewal date.',
    keywords: [
      'custom field',
      'own field',
      'extra field',
      'additional information',
      'membership number',
      'dropdown',
      'attribute',
      'property',
    ],
    related: ['person-profile', 'tags-issues', 'import', 'lists'],
    blocks: [
      {
        kind: 'p',
        text: 'Use a custom field for a detail that has a different value for each person, such as a membership number, a renewal date or a shirt size. For something a person simply is or isn’t, a [tag](/help/tags-issues) is quicker. Every plan includes **20 custom fields**. They belong to people only, not to households or companies.',
      },
      { kind: 'h2', id: 'add', text: 'Add a field' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open Workspace settings → [Custom fields](/workspace/custom-fields)',
            detail: 'Only owners and Admins can add, change or delete fields. Everybody else can use them.',
          },
          { title: 'Select Add field', detail: 'Enter a name. Two fields cannot have the same name.' },
          {
            title: 'Choose the type',
            detail:
              'Choose **Text**, **Number**, **Date**, **Yes or no** or **Dropdown**. For a dropdown, enter its choices, one per line, up to 50. You cannot change the type later.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'Use the arrows to change the order of the fields. You can rename a field at any time. You can add a choice to a dropdown, but you cannot rename or remove a choice that people still have.',
      },
      { kind: 'h2', id: 'use', text: 'Where you use them' },
      {
        kind: 'list',
        items: [
          '**On a person**: select **Edit** and fill in the **Custom fields** section. The profile shows the fields that have a value.',
          '**In the People list**: open **Columns** to show a field. You can sort by it and [filter](/help/filters) by it. To change a value, edit the person.',
          '**In lists**: use a field in a rule, such as a renewal date before 2027-01-01. See [Smart and static lists](/help/lists). Lists need a paid plan.',
          '**In CSV files**: match a column to a field when you [import people](/help/import). An [export](/help/export) holds the fields whose columns you show.',
          '**In merges**: the person you keep keeps their values, and blank fields are filled from the other person. See [Find and merge duplicates](/help/duplicates).',
        ],
      },
      {
        kind: 'p',
        text: 'Custom fields are not available on public forms, in automations, in newsletter text, through the API or in the volunteer app.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Everybody in your organization sees them',
        text: 'Everybody who can open a person can read their custom fields. Don’t use them for health details, passwords or payment information.',
      },
      { kind: 'h2', id: 'delete', text: 'Delete a field' },
      {
        kind: 'p',
        text: 'Deleting a field also deletes its value on every person, and you cannot undo it. Export those values first if you may need them. You cannot delete a field while a list or an automation uses it: change its rules first.',
      },
    ],
  },
  {
    id: 'households',
    category: 'contacts',
    title: 'Households',
    summary: 'Group people who share an address so you can send one mailing or plan one visit per household.',
    keywords: [
      'household',
      'family',
      'address',
      'members',
      'assign household',
      'home',
      'map',
      'ward',
      'district',
      'precinct',
      'riding',
      'polling division',
      'congressional district',
      'boundaries',
      'geocode',
      'door notes',
    ],
    related: ['add-people', 'person-profile', 'district-boundaries', 'geocoding-and-costs', 'duplicates'],
    blocks: [
      {
        kind: 'p',
        text: 'A household groups the people at one address. Use households to avoid mailing the same home twice, to canvass efficiently, and to understand giving at the family level.',
      },
      { kind: 'h2', id: 'create', text: 'Create a household' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Households](/households)',
            detail: 'In [People](/people), select the **Households** tab. Each row lists a household and its members.',
          },
          {
            title: 'Click the + button',
            detail:
              'Enter its address. Every household needs one; a phone number or notes alone are not enough. If that address already has a household, no second one is made: the existing household opens. The phone number and notes you typed are added to it where it has none.',
          },
          { title: 'Add members', detail: 'Assign people from their profiles, or from the household page itself.' },
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Start from the person',
        text: 'When you add or edit a person, enter their address under **Address**. The household is made for you, or found when that address has one.',
      },
      { kind: 'h2', id: 'address-map', text: 'The address, the map, and electoral boundaries' },
      {
        kind: 'p',
        text: 'Editing a household, search for an address and pick a suggestion. It fills every field below and geocodes the household. If your workspace has a boundary map, and the **Movement** plan or the **Campaign add-on**, its electoral areas fill in automatically. Prefer to type it yourself? Open **Enter address manually**; manual edits save as typed, geocode in the background, and the map pin appears once the address verifies. Until then the household has no pin, and its electoral areas are blank unless they came from an import. Changing only the unit number keeps the pin.',
      },
      {
        kind: 'p',
        text: 'A household holds **every** electoral area that covers it, one per boundary map your workspace has loaded, and none of them overwrites another. Depending on where you organize and what maps you hold, that might be a riding and a polling division, or a congressional district, a state senate district, a state house district, a council district and a precinct all at once. Each is labelled with the word your campaign uses — see [What office a campaign is running for](/help/campaign-jurisdictions) — and where those maps come from is covered in [Boundary maps](/help/district-boundaries).',
      },
      {
        kind: 'p',
        text: 'The household page shows a map. Clicking it opens the location in your maps app, with the address and its area labelled on top. A status chip always tells you where geocoding stands: **Located** (the pin is set), **Locating…** (still working in the background), **Waiting: lookup limit** (your address lookups are used up for now; this one runs on a later day), **Address problem** (the address could not be found or looked up; open Edit, correct it and save, or press **Try again** if it is already right), or **Not geocoded** (address lookups are part of Movement and the Campaign add-on, and you have neither — the address is saved and fine, it just wasn’t placed on the map). Geocoded households power canvassing turfs and delivery coverage, so a clean address pays off downstream. What each state costs and when a **Locating…** household resolves is spelled out in [Geocoding, boundary matching, and what each costs](/help/geocoding-and-costs). Below the map are the household’s details, **Campaign standing** with this home’s **yard sign** request in the campaign you are working in, and the door notes. Set the yard sign right there if a sign went up outside the app (see [Deliveries](/help/deliveries)).',
      },
      {
        kind: 'p',
        text: '**Giving** adds up the gifts of everyone who lives there and says how many of them give monthly. A company page does the same for its people. It is left out when nobody there has given. You see only gifts to campaigns you can open.',
      },
      { kind: 'h2', id: 'do-not-contact', text: 'When a household asks not to be contacted' },
      {
        kind: 'p',
        text: 'A canvasser can record **Do not contact** for a whole household at the door. The household page then shows who recorded it and when. New turfs and delivery outings leave the address out, and you can’t add a delivery request for it. Everyone who lived there at that time is marked do-not-contact as well, so letters, emails and calls to them stop too. A person whom a canvasser adds there later gets the mark too. In the household list, turn on the **Do not contact** column to see every marked address.',
      },
      {
        kind: 'p',
        text: 'If the household changes its mind, press **Remove mark** on the household page. This lets turfs and deliveries include the address again. The people who live there keep their own do-not-contact marks. Change those on each person’s profile, for the people who want to hear from you.',
      },
      { kind: 'h2', id: 'dedupe', text: 'Keep households clean' },
      {
        kind: 'p',
        text: 'Imports sometimes create near-identical households. The [Duplicates](/duplicates) finder has a dedicated households view for merging them. See [Find and merge duplicates](/help/duplicates).',
      },
    ],
  },
  {
    id: 'companies',
    category: 'contacts',
    title: 'Companies',
    summary: 'Link contacts to their employers and keep track of sponsors and partner organizations.',
    keywords: [
      'company',
      'organization',
      'employer',
      'business',
      'sponsor',
      'corporate',
      'enrich',
      'google',
      'google places',
    ],
    related: ['person-profile', 'duplicates', 'grid-basics'],
    blocks: [
      {
        kind: 'p',
        text: 'Use company records for employers, sponsors, vendors and partner organizations. Open a company to see its details and the people linked to it. Each tab shows how many records it contains.',
      },
      { kind: 'h2', id: 'create', text: 'Add a company' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Companies](/companies)',
            detail:
              'From [People](/people), click the **Companies** tab under the header. Browse or search existing companies first to avoid creating a twin.',
          },
          { title: 'Click the + button', detail: 'Fill in the name and any contact details you have.' },
          { title: 'Connect people', detail: 'Link people to the company so both sides show the relationship.' },
        ],
      },
      { kind: 'h2', id: 'enrichment', text: 'Fill the gaps with Google' },
      {
        kind: 'p',
        text: 'While adding a company, tab out of the **Company name** field and pplCRM looks it up on Google Places right away, filling the website, phone, industry, and description **only where they are blank**. The values appear in the form so you can review and edit them before you press **Create**. Nothing is saved until you do, and anything you typed is never touched. If a company with that name already exists, a hint appears under the name so you can catch a duplicate before saving; you can still save if it is genuinely a separate record.',
      },
      {
        kind: 'p',
        text: 'For companies that already exist, press **Enrich** on the company page to run the same lookup in the background. Once a company has been enriched the button reads **Re-check Google** so you can refresh it later.',
      },
      {
        kind: 'p',
        text: 'Google lookups need the **Movement** plan. On other plans, fill in the company details yourself. Each workspace also has a daily limit on lookups. When it is reached, lookups resume the next day, and you can still add and edit companies as usual.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Deleting a company keeps the people',
        text: 'Companies are grouped from each person’s employer. Deleting a company clears only the grouping. Everyone keeps their person record, they just lose the employer link.',
      },
      {
        kind: 'p',
        text: 'The Companies page has a search box that looks in the name, website and description, [filters](/help/filters) (by number of people, for example), CSV import and inline editing. Companies also have their own view in the [Duplicates](/duplicates) finder.',
      },
    ],
  },
  {
    id: 'teams',
    category: 'contacts',
    title: 'Teams',
    summary: 'Group staff and volunteers into teams and manage each team’s lists and tasks.',
    keywords: ['team', 'volunteers', 'staff', 'group', 'organizing', 'crew'],
    related: ['events-shifts', 'tasks', 'lists'],
    blocks: [
      {
        kind: 'p',
        text: 'Create a team for each group that works together, such as a canvassing crew or an events committee. Open the team to see its activity, volunteers, lists and tasks.',
      },
      {
        kind: 'p',
        text: 'The [Teams](/teams) page shows each team as a card with its volunteer count and its **lead**: the person who fields shift questions and escalations. A team with no lead shows a **No lead** warning (“Shift questions and escalations have nowhere to go. Pick a lead.”); open the team and set a lead to clear it. A captain is a separate, optional role: a team with only a captain still shows the warning.',
      },
      { kind: 'h2', id: 'create', text: 'Set up a team' },
      {
        kind: 'steps',
        items: [
          { title: 'Open [Teams](/teams)', detail: 'Every team shows as a card with its lead and volunteer count.' },
          { title: 'Click New team', detail: 'Name the team and describe its purpose.' },
          {
            title: 'Add volunteers',
            detail:
              'Search for volunteers and select each team member. You can remove a name from the selection. A badge identifies the captain. If the captain isn’t on the roster, the form asks whether to add them. With more than 500 volunteers, the list starts with the first 500; search to find the others.',
          },
          {
            title: 'Assign lists and tasks',
            detail:
              'Select the lists the team will contact and attach the tasks you’ve assigned. Both appear on the team page.',
          },
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Teams pair well with shifts',
        text: 'Schedule a team’s work as volunteer shifts and attendance flows back to each member’s profile. See [Events and volunteer shifts](/help/events-shifts).',
      },
    ],
  },
];
