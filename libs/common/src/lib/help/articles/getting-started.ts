import type { HelpArticle } from '../help-types';

export const GETTING_STARTED_ARTICLES: HelpArticle[] = [
  {
    id: 'welcome',
    category: 'getting-started',
    title: 'Welcome to pplCRM',
    summary: 'Start with a contact, then explore the rest of your workspace.',
    keywords: ['introduction', 'overview', 'tour', 'start', 'basics', 'new user', 'onboarding'],
    related: ['beta-approval', 'demo-mode', 'getting-around', 'add-people', 'grid-basics'],
    blocks: [
      {
        kind: 'p',
        text: 'Open **People** and click a name to see the emails, donations, events and tasks linked to that person. For example, if a donor calls about a recent gift, you can check their donation history while you’re on the phone.',
      },
      { kind: 'h2', id: 'sidebar-map', text: 'Find a page in the sidebar' },
      {
        kind: 'list',
        items: [
          '**Dashboard** shows which messages and tasks need attention. See [The dashboard and response targets](/help/dashboard).',
          '**Work** includes the [Inbox](/inbox), [Tasks](/tasks), the [task board](/tasks/board) and [People](/people). Open People to switch between the People, Households and Companies tabs.',
          '**Outreach** includes [Newsletters](/newsletters), [Lists](/lists), [Forms](/forms), [Events](/events), [Donations](/donations) and [Automations](/automations). Use Forms to create sign-up forms, and Donations to create donation pages.',
          '**Volunteers** includes [Canvassing](/canvassing), [Shifts](/shifts), [Teams](/teams) and, for administrators, [Approvals](/volunteer-access). For deliveries, open the Requests tab in Canvassing.',
          '**Data** includes [Import / export](/imports), [Duplicates](/duplicates) and [Tags & issues](/tags). To upload a CSV, open Import / export.',
          '**Admin** (administrators only): [Users](/users), the [Activity log](/activity) and the [Workspace](/workspace) settings.',
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Administrator access',
        text: 'The Admin section only appears for administrators. If you need access to users or configuration, ask a workspace admin. See [Users and roles](/help/users-roles).',
      },
      { kind: 'h2', id: 'first-steps', text: 'From your first contact to your first newsletter' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [People](/people)',
            detail:
              'Click **+** to add one person. If you have a spreadsheet, see [Import data from CSV](/help/import).',
          },
          {
            title: 'Open a profile',
            detail:
              'Click a name in the first column to review the person’s activity, emails, newsletters, donations, events and volunteer history.',
          },
          {
            title: 'Organize with tags and lists',
            detail:
              'For example, tag people who asked for a lawn sign, then create a list of those contacts. See [Tags and issues](/help/tags-issues) and [Smart and static lists](/help/lists).',
          },
          {
            title: 'Send your first newsletter',
            detail:
              'Choose a template and your recipients. See [Create and send a newsletter](/help/newsletters) for sending requirements and scheduling.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'Open the [list of guides](/help) and type in the search box. It searches the full text of every guide. In pplCRM, your avatar menu (top right) has **Help for this page** and **Help center**. Both open in a new browser tab.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Your workspace starts in demo mode',
        text: 'New workspaces include sample contacts. See [Demo mode and sample data](/help/demo-mode) to check which records you’ll remove when you set up your workspace.',
      },
    ],
  },
  {
    id: 'beta-approval',
    category: 'getting-started',
    title: 'Waiting for beta approval',
    summary: 'Check what happens after you register and when you can sign in.',
    keywords: [
      'beta',
      'approval',
      'waitlist',
      'pending',
      'waiting for approval',
      'cannot sign in',
      'account not active',
      'invitation',
      'data residency',
      'region',
      'where is my data stored',
      'canada',
      'united states',
      'european union',
    ],
    related: ['welcome', 'demo-mode', 'users-roles'],
    blocks: [
      {
        kind: 'p',
        text: 'pplCRM is in beta. Anyone can sign up, but each new workspace is reviewed before it opens, so we only take on as many organizations as we can support properly.',
      },
      { kind: 'h2', id: 'what-happens', text: 'What happens after you sign up' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Your workspace is created',
            detail:
              'Your organization, owner account and sample records are already set up, at the web address you chose on the first step of the sign-up form. You can change that address later in Workspace settings: see **Your web address** in [Settings and configuration](/help/settings).',
          },
          {
            title: 'Verify your email',
            detail: 'Use the link in your verification email to confirm your address while you wait for approval.',
          },
          {
            title: 'We review the signup',
            detail:
              'Until your workspace is approved, the sign-in page shows “waiting for approval” in place of the password field. You don’t need to reset your password.',
          },
          {
            title: 'We email you when you are in',
            detail: 'The message goes to the address you signed up with and links straight to sign-in.',
          },
        ],
      },
      { kind: 'h2', id: 'data-region', text: 'Workspace hosting' },
      {
        kind: 'p',
        text: 'The signup form records your regional preference. Select Canada, the United States, the European Union or “Does not matter”.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Only Canada is open today',
        text: 'United States and European Union hosting is not running yet. If you pick one of them, your workspace is created in Canada and your request is recorded against your organization; the signup form tells you this at the time. Everything under **Where your data lives** in the privacy policy (`pplcrm.com/privacy`) applies to your workspace today.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Joining an organization that already uses pplCRM?',
        text: 'Ask them to invite you from [Users](/users) instead of signing up. Invitations are not affected by the beta review; you can sign in as soon as you set your password. See [Users and roles](/help/users-roles).',
      },
      {
        kind: 'p',
        text: 'If you have been waiting longer than you expected, or your situation is time-sensitive (an election date, for example), write to `hello@pplcrm.com` and tell us. We read every one.',
      },
    ],
  },
  {
    id: 'demo-mode',
    category: 'getting-started',
    title: 'Demo mode and sample data',
    summary: 'Explore the sample records and remove them when you’re ready to use your own data.',
    keywords: ['demo', 'sample data', 'test drive', 'seed', 'exit demo', 'remove demo data', 'example contacts'],
    related: ['welcome', 'add-people', 'import', 'donation-receipts'],
    blocks: [
      {
        kind: 'p',
        text: 'Your workspace starts in **demo mode** with sample contacts and activity. Look for the banner and the demo card on the [Dashboard](/dashboard).',
      },
      { kind: 'h2', id: 'whats-included', text: 'What the demo data includes' },
      {
        kind: 'list',
        items: [
          '**Contacts and households** with mapped addresses. Look for related tasks, messages and sample newsletters.',
          '**Constituency offices** can practise reviewing cases and assigning follow-ups. This demo has no donation ledger entries.',
          '**Campaigns** can review sample turfs and yard sign requests, then try planning a delivery outing.',
          '**Non-profits and churches** can explore sample donations, monthly pledges and receipts. See [Donation receipts and giving statements](/help/donation-receipts).',
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Why draft forms show responses',
        text: 'Draft forms cannot accept new responses. A draft may show sample responses so you can preview the response list. See [Forms](/help/forms).',
      },
      { kind: 'h2', id: 'safe-to-touch', text: 'Exploring sample data' },
      {
        kind: 'p',
        text: 'Practise editing and merging sample contacts before importing your own data.',
      },
      {
        kind: 'p',
        text: 'You can explore paid features such as forms, donations, the sample inbox and canvassing while the demo data is in place. Clear the samples and choose a [plan](/help/settings) before using your own data. Paid features require the corresponding plan after the demo.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'What stays locked during the demo',
        text: 'During the demo, [Billing](/workspace/billing), API access, staff invitations, mailbox connections and Stripe setup are unavailable. You cannot send newsletters or automated emails to your audience, or any text messages. To try the volunteer app, enter the demo code **123456**; no code is sent by email or text. Removing the demo data signs out every volunteer, and from then on they get real codes. Donation receipts can be previewed as PDFs. Choose a plan, including Free, before verifying a sender email, domain or mobile number.',
      },
      { kind: 'h2', id: 'exit', text: 'Exiting demo mode' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open the [Dashboard](/dashboard)',
            detail: 'The demo-mode card sits at the top of the page.',
          },
          {
            title: 'Choose Set up my workspace',
            detail:
              'Open [Set up my workspace](/go-live) to remove the demo data, choose a plan, enter your organization details and set up sending. To clear the samples without starting setup, choose **Remove demo data** on the dashboard. On a phone, tap **What waits until the demo data is gone** first to see the button.',
          },
          {
            title: 'Remove the demo data',
            detail: 'Review which records will be deleted and which you’ll keep. You can’t undo this step.',
          },
          {
            title: 'Choose a plan',
            detail:
              'Billing opens once the demo data is gone, so the plan applies to a workspace holding only your own records. Free is a real plan and does not expire; paid plans are on the [Billing](/workspace/billing) page.',
          },
          {
            title: 'Start fresh',
            detail:
              'Anything you did not finish stays on the [Dashboard](/dashboard) as a setup checklist, shown to Owners and Admins, until it is done. If you answered **Not yet** to sending email, that step isn’t on the checklist. Add your first real contact on [People](/people) or bring everything in at once with [Import data from CSV](/help/import).',
          },
        ],
      },
      { kind: 'h2', id: 'what-stays', text: 'What is kept' },
      {
        kind: 'list',
        items: [
          '**Starter forms** remain after sample responses are removed.',
          '**Starter tags and issues** remain available. Edit them in [Tags and issues](/tags).',
          '**Built-in lists** remain. Sample lists are removed.',
          '**Your own contacts and settings** generally remain. A contact linked to a sample household loses that address. Review the deletion summary before confirming.',
          '**The sample office** is cleared from your campaign if you gave no office at signup: the sample ward name, and the sample city and title if you changed nothing there. An office you entered yourself is kept.',
        ],
      },
    ],
  },
  {
    id: 'getting-around',
    category: 'getting-started',
    title: 'Finding your way around',
    summary: 'Switch between records, pin pages you use often and change your theme.',
    keywords: [
      'navigation',
      'breadcrumbs',
      'sidebar',
      'pins',
      'bookmarks',
      'favourites',
      'favorites',
      'theme',
      'dark mode',
      'fullscreen',
      'next record',
      'previous record',
    ],
    related: ['welcome', 'search', 'shortcuts'],
    blocks: [
      { kind: 'h2', id: 'orientation', text: 'Use the breadcrumb trail' },
      {
        kind: 'p',
        text: 'Every page shows a breadcrumb trail in the top bar. The bold first crumb is the page title (for example **People**, or **People / Amira Hassan** on a record). On a record, the first crumb takes you back to the grid you came from, with your filters, page, and scroll position exactly as you left them. On tabbed pages like Import / export, the trail follows the tab you have open.',
      },
      {
        kind: 'p',
        text: 'When you open a record from a grid, the header also shows your position in the filtered set (“4 of 43 filtered”) with previous/next arrows. Press `K` and `J` to move between records without going back to the grid. If a record cannot be opened, the arrows stay on the page, so you can go on to the next one.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'No pager on a record?',
        text: 'The position label and J/K keys only appear when you arrived from a grid. If you opened the record from a direct link, there is no filtered set to step through.',
      },
      { kind: 'h2', id: 'pins', text: 'Pin frequently used pages' },
      {
        kind: 'p',
        text: 'The bookmark icon in the top bar pins the main page you are on (a grid like People, or the dashboard) to a Pins section at the top of the sidebar. Click it again to unpin. On a record page the pin button explains that only main pages can be pinned; open the section itself to pin it.',
      },
      { kind: 'h2', id: 'sidebar-habits', text: 'Tune the sidebar' },
      {
        kind: 'list',
        items: [
          'Collapse any section by clicking its heading (useful for areas you rarely use). The section of the page you are on opens by itself, and closes again when you leave if you had it closed. Collapsing applies to the full-width sidebar only; the icon-only rail always shows every icon.',
          'For more room, click **Collapse sidebar** at the bottom of the sidebar. Only the icons stay; click the double arrow in the same place to bring the names back.',
          'On a narrow window the sidebar shrinks to an icon-only rail and the double arrow is hidden; hover an icon to see its name. Widen the window past roughly 1024px to get the names and the double arrow back.',
          'On a phone the sidebar tucks away: tap the ☰ menu button in the top-left to slide it in over the page. Choose an entry, or close it with the ✕, a tap on the page beside it, or a swipe to the left.',
          'The logo takes you back to the [Dashboard](/dashboard) from anywhere.',
          'Jump without the mouse: press `g` then a section letter (point at an item to see its letter). Press `?` anytime for the full list. See [Keyboard shortcuts](/help/shortcuts).',
          'Your organization type sets the initial labels and optional modules. You can check the type in the avatar menu. See [Settings and configuration](/help/settings).',
        ],
      },
      { kind: 'h2', id: 'appearance', text: 'Theme and focus' },
      {
        kind: 'list',
        items: [
          'Choose the moon or sun button in the top bar to switch between the dark and light themes. On a phone, open the avatar menu and choose **Dark theme** or **Light theme**. You can also pick Light, Dark or System in **Settings** (avatar menu → Settings). Administrators set the starting theme for everyone under **Workspace → Organization**; once you pick your own, it stays yours.',
          'Choose **Full screen** in the avatar menu when you want a table to use the whole screen. Choose it again, or press `Esc`, to leave.',
        ],
      },
    ],
  },
  {
    id: 'search',
    category: 'getting-started',
    title: 'Search with ⌘K or Ctrl K',
    summary:
      'Press ⌘K on Mac or Ctrl K on Windows and Linux to filter the current grid. On other pages, the same shortcut opens search.',
    keywords: ['search', 'find', 'command k', 'cmd k', 'ctrl k', 'quick find', 'filter text', 'palette', 'address'],
    related: ['filters', 'shortcuts', 'grid-basics'],
    blocks: [
      {
        kind: 'p',
        text: 'Press `⌘K` (or `Ctrl K` on Windows and Linux), or click **Search** in the top bar, and start typing. On a phone or a narrow window, **Search** is a magnifying glass. On a page with a grid — like [People](/people) — the box filters that grid, and rows narrow live as you type. On a page with no grid (the dashboard, the inbox, a record page), the same shortcut opens the search palette instead, so `⌘K` is never a dead end.',
      },
      {
        kind: 'list',
        items: [
          'Results update a moment after you stop typing; press `Enter` to apply the search immediately.',
          'Search is case-insensitive and ignores extra spaces. In People you can type a full name, such as “Maria Lopez”.',
          'Clear the search box to bring every row back.',
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Search and filters stack',
        text: 'Text search combines with any tag, issue, or list filters you have applied. The grid states how many rows match the combination, so you always know what you are looking at.',
      },
      {
        kind: 'p',
        text: 'The search palette is always available on `⌘⇧K` (`Ctrl Shift K` on Windows and Linux). It finds people by name, email or phone, households by address (“214 Alder” works), companies, tasks and lists by name, every page the sidebar offers (in your organization’s own words), workspace settings sections by name for administrators, and help articles by title or topic. A help article opens in a new browser tab. An exact name comes first. It also starts new records: type “new person” or “record donation” and press `Enter`. Viewers do not see these commands. There are also `g`-then-a-letter chords for the sidebar sections. The full map is in [Keyboard shortcuts](/help/shortcuts).',
      },
      {
        kind: 'p',
        text: 'To combine criteria, such as a city and a tag, see [Filters and the query builder](/help/filters).',
      },
    ],
  },
  {
    id: 'dashboard',
    category: 'getting-started',
    title: 'The dashboard and response targets',
    summary: 'See your own tasks, what needs attention, and how quickly your team responds.',
    keywords: ['dashboard', 'summary', 'sla', 'service level', 'metrics', 'stats', 'health', 'warning', 'critical'],
    related: ['welcome', 'inbox', 'tasks', 'settings'],
    blocks: [
      {
        kind: 'p',
        text: 'At the top of the [Dashboard](/dashboard), one sentence says how many conversations have waited longer than your response target. Click the number to list them.',
      },
      {
        kind: 'p',
        text: 'If you can switch between campaigns, the dashboard counts open, unassigned and overdue emails, draft newsletters and delivered signs of the selected campaign, as the pages they open do. Tasks, contacts, donations, canvassing counts and the statistics for a date range cover the whole workspace.',
      },
      {
        kind: 'list',
        items: [
          '**Next-action cards** show tasks past their target, conversations waiting for an owner and a draft newsletter. Click a card to open exactly those items; the conversations card opens the **Unassigned** folder of the Inbox. On a phone every number is a row; a row that ends in an arrow opens something when you tap it.',
          '**Your tasks** lists up to five open tasks assigned to you, the ones due first on top. A task past its due date is shown in red. **See all your tasks** opens the **Mine** tab in Tasks.',
          '**Field operations** (workspaces with canvassing or deliveries): doors knocked and conversations over the last 7 days, turfs being knocked right now, overall door coverage (doors reached at least once vs every door on your live turfs, with a percentage), sign requests ready to go out, signs delivered in the last 7 days, and volunteers waiting for approval — each one a link to that work. See [Canvassing](/help/canvassing) and [Deliveries](/help/deliveries).',
          '**Stat tiles**: a row of headline numbers. Open and unassigned counts are always live. Workspaces with donations turned on also get a **Donated this month** tile — the same numbers as the Donations page tiles, so the two screens can never disagree. The averages (first response, time to close) cover a time window you pick — the last 7, 30, 60, or 90 days, 30 by default — and are recalculated nightly; the “as of” line shows when, and its **Refresh** link recalculates them on demand. A brand-new workspace shows “being calculated” for a moment instead of zeros.',
          '**New contacts** shows how many contacts you’ve added over the past 30 days. **Coming up** lists upcoming events.',
          '**Representative performance** shows each teammate’s current open items and missed deadlines. The date range applies to closed items, averages and resolution rates.',
        ],
      },
      {
        kind: 'p',
        text: 'If the dashboard cannot load its numbers, it says so and shows a **Try again** button instead of the cards. If it had already loaded, the earlier numbers stay on screen with the time they are from.',
      },
      { kind: 'h2', id: 'sla', text: 'How response targets work' },
      {
        kind: 'p',
        text: 'The **response target** is how soon your team should answer an email. The **resolution target** is how soon a task should be closed. Together they are sometimes called a service-level agreement (SLA). For example, your office might aim to reply to emails within 24 working hours. The dashboard compares open items with those targets.',
      },
      {
        kind: 'list',
        items: [
          '**On track**: the number of items past their target has not reached the warning number.',
          '**Warning**: the number of items past their target has reached the warning number.',
          '**Critical**: that number has reached the critical number, and the items need attention now.',
        ],
      },
      {
        kind: 'p',
        text: 'Targets count **working hours only**. Administrators define working days, business hours, the hour targets, and the warning and critical numbers under **Workspace → Service levels**. See [Settings and configuration](/help/settings).',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Chase the cause, not the number',
        text: 'If you see a warning, open the [Inbox](/inbox) or [Tasks](/tasks) and check the oldest unresolved items first.',
      },
    ],
  },
  {
    id: 'shortcuts',
    category: 'getting-started',
    title: 'Keyboard shortcuts',
    summary: 'Press ? to see which shortcuts you can use on the current page.',
    keywords: [
      'keyboard',
      'shortcuts',
      'keys',
      'hotkeys',
      'productivity',
      'j',
      'k',
      'command k',
      'go to',
      'g then',
      'question mark',
      'palette',
    ],
    related: ['getting-around', 'search', 'inbox', 'grid-basics'],
    blocks: [
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Press ? anywhere',
        text: 'Press `?` to open the list of shortcuts and `Esc` to close it.',
      },
      { kind: 'h2', id: 'global', text: 'Anywhere' },
      {
        kind: 'keys',
        rows: [
          {
            keys: ['⌘', 'K'],
            action:
              'Focus the search bar — or open the command palette on a page with no list (Ctrl K on Windows and Linux)',
          },
          { keys: ['⌘', '⇧', 'K'], action: 'Open the command palette (Ctrl Shift K on Windows and Linux)' },
          {
            keys: ['⌘', 'S'],
            action:
              'Save the record you are adding or editing, such as a person or an event (Ctrl S on Windows and Linux)',
          },
          { keys: ['g'], action: 'Start a “go to” chord, then follow with a section key below' },
          { keys: ['?'], action: 'Show the shortcuts overlay' },
          { keys: ['Esc'], action: 'Close the open dialog or overlay' },
        ],
      },
      { kind: 'h2', id: 'go-to', text: 'Go to a section: g, then a letter' },
      {
        kind: 'p',
        text: 'Press `g`, then press the letter of the page from the list below. The sidebar shows the letter when you point at a page. Shortcuts are disabled while you’re typing in a field.',
      },
      {
        kind: 'keys',
        rows: [
          { keys: ['g', 'h'], action: 'Dashboard (home)' },
          { keys: ['g', 'i'], action: '[Inbox](/inbox)' },
          { keys: ['g', 't'], action: '[Tasks](/tasks)' },
          { keys: ['g', 'b'], action: '[Task board](/tasks/board)' },
          { keys: ['g', 'p'], action: '[People](/people)' },
          { keys: ['g', 'u'], action: '[Households](/households)' },
          { keys: ['g', 'c'], action: '[Companies](/companies)' },
          { keys: ['g', 'n'], action: '[Newsletters](/newsletters)' },
          { keys: ['g', 'l'], action: '[Lists](/lists)' },
          { keys: ['g', 'f'], action: '[Forms](/forms)' },
          { keys: ['g', 'e'], action: '[Events](/events)' },
          { keys: ['g', 'd'], action: '[Donations](/donations)' },
          { keys: ['g', 'a'], action: '[Automations](/automations)' },
          { keys: ['g', 'v'], action: '[Canvassing](/canvassing)' },
          { keys: ['g', 'o'], action: '[Shifts](/shifts)' },
          { keys: ['g', 'k'], action: '[Teams](/teams)' },
          { keys: ['g', 'r'], action: '[Approvals](/volunteer-access) — volunteers waiting to be let in' },
          { keys: ['g', 's'], action: '[Tags & issues](/tags)' },
          { keys: ['g', 'x'], action: '[Import & export](/imports)' },
          { keys: ['g', 'q'], action: '[Duplicates](/duplicates)' },
          { keys: ['g', 'm'], action: '[Users](/users) — admins only' },
          { keys: ['g', 'y'], action: '[Activity](/activity) — admins only' },
          { keys: ['g', 'w'], action: '[Workspace settings](/workspace) — admins only' },
        ],
      },
      {
        kind: 'p',
        text: 'Shortcuts work only for sections that are enabled and available to your account.',
      },
      { kind: 'h2', id: 'inbox-keys', text: 'In the inbox' },
      {
        kind: 'keys',
        rows: [
          { keys: ['c'], action: 'Compose' },
          { keys: ['r'], action: 'Reply' },
          { keys: ['a'], action: 'Reply all' },
          { keys: ['f'], action: 'Forward' },
          { keys: ['x'], action: 'Select the open email, or clear it' },
          { keys: ['e'], action: 'Mark done (all selected emails, if any)' },
          { keys: ['s'], action: 'Star or unstar' },
          { keys: ['Shift', 'I'], action: 'Mark as read' },
          { keys: ['Shift', 'U'], action: 'Mark as unread' },
          { keys: ['#'], action: 'Delete (all selected emails, if any)' },
          { keys: ['J'], action: 'Next email' },
          { keys: ['K'], action: 'Previous email' },
          { keys: ['Enter'], action: 'Open or expand' },
          { keys: ['U'], action: 'Back to the list' },
        ],
      },
      { kind: 'h2', id: 'records', text: 'On a record page' },
      {
        kind: 'keys',
        rows: [
          { keys: ['J'], action: 'Next record in the filtered set you came from' },
          { keys: ['K'], action: 'Previous record in the filtered set' },
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'When J and K are quiet',
        text: 'They only work when you opened the record from a grid (the “N of M filtered” pager is visible) and are ignored while you are typing in a field or while a question or window is open on the page.',
      },
      { kind: 'h2', id: 'grid-editing', text: 'In a grid' },
      {
        kind: 'keys',
        rows: [
          { keys: ['↑', '↓', '←', '→'], action: 'Move between cells' },
          { keys: ['Enter'], action: 'Edit the focused cell (when the column allows editing)' },
        ],
      },
      {
        kind: 'p',
        text: 'You can also click any editable cell to start editing. More in [Working in grids](/help/grid-basics).',
      },
    ],
  },
  {
    id: 'report-a-bug',
    category: 'getting-started',
    title: 'Report a bug',
    summary: 'Report a problem to the pplCRM team and include a screenshot if it helps.',
    keywords: ['bug', 'issue', 'problem', 'broken', 'error', 'crash', 'feedback', 'support', 'report'],
    related: ['welcome', 'getting-around', 'shortcuts'],
    blocks: [
      {
        kind: 'p',
        text: 'You can send a bug report to the pplCRM team from inside the app.',
      },
      { kind: 'h2', id: 'open', text: 'Where to find it' },
      {
        kind: 'list',
        items: [
          '**Your avatar menu** (top right): choose **Report a bug**.',
          '**The command palette**: press **⌘⇧K** (Ctrl+Shift+K on Windows) and type "report".',
        ],
      },
      { kind: 'h2', id: 'what-to-write', text: 'What to include' },
      {
        kind: 'p',
        text: 'Describe what you did, what you expected, and what happened instead. You can attach one screenshot (an image up to 5 MB), unless your role is Viewer. Your current page and browser details are included automatically, so you do not need to copy them in. An error message stays on the page until you close it. If it ends with “Reference:” and a code, select **Copy reference** and paste the code into your report: it lets us find the exact request that failed.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Keep the reference code',
        text: 'After you send a report you get a reference like BR-42. Quote it if you follow up with support so we can find your report immediately.',
      },
    ],
  },
];
