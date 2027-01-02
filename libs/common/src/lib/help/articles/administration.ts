import type { HelpArticle } from '../help-types';

export const ADMIN_ARTICLES: HelpArticle[] = [
  {
    id: 'profile',
    category: 'admin',
    title: 'Your profile',
    summary: 'Update your photo and contact details or review your recent activity.',
    keywords: [
      'profile',
      'avatar',
      'photo',
      'account',
      'notification preferences',
      'personal settings',
      'my account',
      'mobile number',
      'phone number',
      'text me',
      'sign out',
      'signing out',
      'log out',
    ],
    related: ['users-roles', 'settings', 'getting-around'],
    blocks: [
      {
        kind: 'p',
        text: 'Open your [Profile](/profile) from the avatar menu in the top-right corner. This page is about you: how you appear to teammates, which notifications reach you, and what you have contributed.',
      },
      { kind: 'h2', id: 'photo', text: 'Profile photo' },
      {
        kind: 'p',
        text: 'Upload a photo and crop it right in the app, or remove it to fall back to the default. In the crop window, drag the photo with a mouse or finger, or press the arrow keys, to choose the part that is shown. A real photo makes assignment menus and activity feeds much easier to scan for everyone.',
      },
      { kind: 'h2', id: 'mobile', text: 'Mobile number' },
      {
        kind: 'p',
        text: 'On your **Profile** card, edit your name, sign-in email or optional **mobile number**. Select **Save changes**. To change your email, enter your password or use a passkey when prompted, then confirm the change from the new address.',
      },
      {
        kind: 'p',
        text: 'Include the area code. pplCRM texts numbers in Canada and the US only, and won’t save a number it can’t text. Clear the number to stop texts. You can receive volunteer approval alerts (see [Settings](/help/settings)) or use **Send to my phone** to get a QR signup page to show volunteers.',
      },
      {
        kind: 'p',
        text: 'Contacts and volunteers can’t see this number. Your workspace uses a separate verified number under **Workspace → Communications** to send texts.',
      },
      { kind: 'h2', id: 'notifications', text: 'Notification preferences' },
      {
        kind: 'p',
        text: 'Open **Settings** from the avatar menu. Choose email or in-app alerts for mentions, assigned or due tasks, assigned contacts and messages, completed exports and import summaries. Each change takes effect immediately for your account. See [Settings and configuration](/help/settings).',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Verify your email',
        text: 'If a “verification pending” notice sits at the top of your profile, click the link in the verification email. Until your address is confirmed, you can view the workspace but not change anything in it. If the new address is wrong, select **Undo change** to go back to your old one.',
      },
      { kind: 'h2', id: 'signing-out', text: 'Signing out' },
      {
        kind: 'p',
        text: 'Save your changes before signing out. Open the avatar menu in the top-right corner and select Sign out. Wait for the sign-in page. If your connection drops before the server confirms, your session may still be open. Use the retry option to finish signing out.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'If sign-out cannot reach the server',
        text: 'Choose **Try again** once you are back online. If you have to leave the computer straight away, choose **Sign out on this device**: the app locks you out here immediately and finishes signing you out from the server as soon as this device reconnects. With no connection at all, your browser shows its own offline page until then. On a shared or public computer, change your password afterwards so the session is closed right away. If you choose **Stay signed in**, the sign-out is cancelled and you stay signed in when you reload the page.',
      },
      { kind: 'h2', id: 'impact', text: 'Your activity and impact' },
      {
        kind: 'p',
        text: 'The bottom of the profile tallies your recent contributions in the workspace, a quick answer to “what did I actually get done this month?”',
      },
    ],
  },
  {
    id: 'users-roles',
    category: 'admin',
    title: 'Users and roles',
    summary: 'Invite users, choose their permissions and require two-factor authentication.',
    keywords: [
      'users',
      'roles',
      'invite',
      'admin',
      'editor',
      'viewer',
      'permissions',
      'access',
      'mfa',
      'security',
      'campaign',
      'assignment',
    ],
    related: ['settings', 'profile', 'activity-log', 'campaigns-contexts'],
    blocks: [
      {
        kind: 'p',
        text: 'Administrators can open [Users](/users) under **Admin**. Give each teammate a separate account so you can control their access and see who made each change in the activity log.',
      },
      {
        kind: 'p',
        text: 'The summary shows active and invited users and how many staff seats you’re using. Sample teammates in the demo data don’t use a seat. Check **Status** for **Active**, **Invited** (hasn’t signed in yet), **Confirming new email** (has an account, but hasn’t confirmed a changed email address) or **Deactivated**. **Two-factor** shows who uses two-factor authentication. **Last active** reflects sign-in sessions.',
      },
      {
        kind: 'p',
        text: 'To change a role, use the dropdown in that person’s row. You can’t change your own role. Once you create an election campaign, the **Campaign** column lets you assign each Editor or Viewer. Admins and owners have access to all campaigns. Open **⋯** to view a profile or send a password reset. A password reset can’t be sent to a deactivated user or to someone who hasn’t accepted the invitation yet, and only an owner can send one to an owner. The menu says which of these applies.',
      },
      { kind: 'h2', id: 'user-page', text: 'The user page' },
      {
        kind: 'p',
        text: 'Click a user’s name to open their account.',
      },
      {
        kind: 'list',
        items: [
          '**Name**. Edit the name under **Profile** and select **Save user**.',
          '**Sign-in email**. Once the invitation is accepted, only the account holder can change their email from their [Profile](/help/profile).',
          '**Pending invitations**. For an Editor or Viewer, correct the address and select **Resend invite** under **Access** to send a new activation link. If an Admin or Owner invitation has the wrong address, delete the invited user and invite them again.',
          '**Access**. Role changes take effect immediately. If a role is locked, the card explains why. You can also check two-factor authentication, last activity and email verification, or assign a campaign. See [Campaigns and contexts](/help/campaigns-contexts).',
          '**Account actions**. Select **Send password reset** in the header. When the user chooses a new password, they’re signed out on all devices and their passkeys are removed. Open **⋯** for **Deactivate user** or **Delete user**.',
        ],
      },
      { kind: 'h2', id: 'invite', text: 'Inviting someone' },
      {
        kind: 'p',
        text: '**Invite user** opens a dialog asking for the person’s email, first and last name, and role — plus, when your workspace has more than one campaign, the campaign the new Editor or Viewer will work in. The invitation arrives by email with an activation link that **expires after 7 days**, and it takes a plan seat right away. The dialog tells you how many seats remain. If an invitation lapses, open the person’s page and click **Resend invite** to send a fresh link. A workspace can send 30 invitations and password resets an hour and 100 a day, and three an hour to one address. When every seat is in use, the button explains that too; free a seat or upgrade under **Workspace → Billing**.',
      },
      { kind: 'h2', id: 'roles', text: 'The roles' },
      {
        kind: 'list',
        items: [
          '**Viewer**: read-only. Sees the data, changes nothing in it. Buttons that add, edit, import, export or send are not shown to a Viewer. A Viewer can still change their own photo, passkeys and notification settings, and report a bug. Right for stakeholders and observers.',
          '**Editor**: the working role. Manages contacts, sends newsletters, runs the daily work.',
          '**Admin**: everything, plus the Admin area, which holds users, workspace configuration, and the workspace-wide activity log.',
          '**Owner**: everything an admin can do, plus pausing the workspace or scheduling its deletion. Every workspace keeps at least one owner, and only an owner can change another owner’s role.',
        ],
      },
      {
        kind: 'p',
        text: 'Editors and Viewers also **belong to exactly one campaign** — the one an admin assigned them to (unassigned means the office). They cannot switch campaigns themselves; admins and owners can work in every campaign. See [Campaigns and contexts](/help/campaigns-contexts).',
      },
      {
        kind: 'p',
        text: 'New invitations default to the role set under **Workspace → Teams & access**. Grant the least role that lets someone do their job. You can always raise it later.',
      },
      { kind: 'h2', id: 'mfa', text: 'Two-factor authentication' },
      {
        kind: 'p',
        text: 'Turn on **Require two-factor authentication for everyone** (Workspace → Teams & access) and every sign-in from a new device or location must be confirmed with an email verification code. Strongly recommended once more than a couple of people share the workspace. Turning the requirement off again asks for your password or a passkey.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Departures checklist',
        text: 'When someone leaves, open their user page and pick **Deactivate user** from the **⋯** menu. Sign-in stops immediately, their sessions end and volunteer approval links sent to their phone stop working, but their seat frees up and their history stays attributed to them in the activity log. If they return, **Reactivate user** restores access. Deactivated accounts keep their role.',
      },
    ],
  },
  {
    id: 'settings',
    category: 'admin',
    title: 'Settings and configuration',
    summary: 'Change your preferences in Settings. Administrators can change settings for everyone under Workspace.',
    keywords: [
      'settings',
      'configuration',
      'organization',
      'communications',
      'appearance',
      'billing',
      'sla settings',
      'workspace',
      'boundaries',
      'web address',
      'change address',
      'subdomain',
      'pplforms',
    ],
    related: ['users-roles', 'district-boundaries', 'newsletters', 'dashboard', 'profile'],
    blocks: [
      {
        kind: 'p',
        text: 'For personal preferences, open the avatar menu and select **Settings**. Changes take effect immediately. To make changes for everyone, an administrator can open **Admin → [Workspace](/workspace)** and select **Save** after editing. You’ll see a warning if you try to leave with unsaved changes.',
      },
      { kind: 'h2', id: 'personal', text: 'Personal settings' },
      {
        kind: 'list',
        items: [
          '**Notifications**: a per-event matrix of email and in-app switches (mentions, task assigned, tasks due, person assigned, email assigned, export ready, import summary). Each toggle saves as you flip it. Import summaries arrive by email only. There is also one text-message alert — when a volunteer you invited is waiting for approval. It is on by default: an unapproved volunteer is stuck at a door until someone lets them in, so this is the one worth interrupting you for. Turn it off here if you would rather not be texted; you still get the email and the bell either way, and we never text you without a mobile number on your profile — add one under **Mobile number** on [your profile](/profile), and Settings will remind you if the text alert is on with no number on file.',
          '**Theme**: Light, Dark, or System (follows your device’s setting), applied live. This is yours alone: an administrator changing the workspace default theme never overrides a theme you picked.',
          '**Passkeys**: the devices that can sign you in; add one with your device prompt, or remove one you no longer trust. Adding one asks for your password or an existing passkey first. Resetting your password removes every passkey saved on your account, so add them again afterwards.',
          '**Where you’re signed in**: every browser and phone currently signed in to your account, showing the browser, the IP address it signed in from, when it signed in, and when it was last active. Sign out any one of them, or use **Sign out N other devices** to end them all at once. The browser you are reading this in is marked **This device** and has no button of its own; **Sign out** in the avatar menu is how you end that one. This is what to reach for if you lose a phone, or if a sign-out failed because you were offline at the time. Closing a browser does not end a session on its own: sessions last 24 hours, or 30 days if you chose “remember me”, and signing a device out here takes effect immediately.',
        ],
      },
      { kind: 'h2', id: 'configuration', text: 'Workspace settings for administrators' },
      {
        kind: 'p',
        text: 'The sidebar clusters the sections into four groups: **Workspace**, **Email**, **Features**, and **Plan & account**.',
      },
      {
        kind: 'list',
        items: [
          '**Organization**: your name, contact details, mailing address and web address (see **Your web address** below), plus the settings everyone sees the effect of — **time zone**, **currency**, **date format**, and the **default theme** for people who have not picked their own. Time zone is the one worth setting first: it decides what “9am” means for service levels and working hours, and which day a date belongs to across the app, and event and shift times are typed and shown in it. Date format decides whether dates across the app are written with the month or the day first, such as 01/10/2025 or 10/01/2025. In lists and charts the month is a short word, and a date in this year is written without the year. Currency is used for donations, pledges, and event pricing — both what a donor is charged and what you see. Each donation and tax receipt also records its own currency when it is created, and a receipt is always printed in that currency. A workspace accepts gifts in one currency, so choose it before you take your first gift. You cannot change it while the workspace has gifts or monthly gifts in that currency; the sample gifts of a new workspace do not prevent it. If Stripe has already taken a payment in another currency, the gift is recorded in that currency and is not converted. It is shown separately in totals, and it does not count toward the contribution limit or the **Donated this year** rule of a list.',
          '**Modules** lets administrators select Constituency office, Political campaign, Non-profit or Church. The type sets labels and defaults. Donations starts off for constituency offices. Hiding a module changes navigation, not user permissions. Keep constituency and campaign records in separate workspaces.',
          '**Campaigns** lets administrators manage campaign contexts and assignments. See [Campaigns and contexts](/help/campaigns-contexts) and [Campaign jurisdictions](/help/campaign-jurisdictions).',
          '**Boundaries** lets you select a published map, import district columns from CSV, upload GeoJSON or draw areas. Boundary maps need the **Movement** plan or the **Campaign add-on**, and importing names works on every plan. See [Boundary maps](/help/district-boundaries).',
          '**Teams & access**: default role for invitations, and whether everyone must use two-factor authentication.',
          '**Data & duplicates**: **Check addresses** compares every household address again. Use it if households at the same address are not listed as duplicates. You can do this once a month.',
          '**Communications**: default from-name and from-address (only an address on a domain you have verified, or your workspace’s own pplCRM address), reply-to, the newsletter footer disclaimer, and double opt-in for web-form subscribers.',
          '**Email sync**: connect your email provider so incoming and outgoing email syncs into your pplCRM inbox.',
          '**Domain verification**: the DNS records (SPF, DKIM, DMARC) that let you send email from your own domain.',
          '**Service levels**: response-time targets for email and tasks, working days and hours, and the warning/critical thresholds behind the dashboard status.',
          '**Donations**: donation limit, residency restrictions, tax credit tiers, your Stripe connection, and tax receipts: the type of tax receipt, registration number, signatory and signature image, and numbering prefix. None of it affects the donation receipt every gift gets automatically. See [Donation receipts and giving statements](/help/donation-receipts).',
          '**App**: which turfs a canvasser can see: any turf in their campaign, or only the ones you assign. Volunteer links always expire, after 30 days or at the end of the campaign’s last day if that comes first.',
          '**Storage**: your plan quota, live usage, and the files taking up the most space.',
          '**Billing**: your plan, live usage, and payment details.',
          '**API keys**: workspace API keys for server-side integrations (submitting forms, RSVPs, and volunteer signups from your own backend, or connecting Zapier). Grassroots and above. Each key is shown once, at creation, and stays on screen until you leave the page or revoke it. A workspace can hold two at once so you can rotate without downtime; revoking one takes effect immediately.',
          '**Account** lets the workspace owner pause the workspace or schedule its deletion. Scheduling a deletion asks for the owner’s password or a passkey. A scheduled deletion can be cancelled for 30 days, then the data is removed. If you have a paid plan, its invoices are stopped while deletion is scheduled and start again if it is cancelled. Donors’ monthly gifts keep charging during those 30 days and are cancelled when the data is removed. pplCRM does not email the donors about it. Export the records you need first. Admins cannot pause or delete a workspace, but they can reactivate a paused one or cancel a scheduled deletion.',
        ],
      },
      { kind: 'h2', id: 'web-address', text: 'Your web address' },
      {
        kind: 'p',
        text: 'Every workspace has one web address, such as `yourname.pplforms.com`. You choose it when you sign up. Your website, forms, event and shift pages and donation pages are all at that address, and so are the unsubscribe links in your newsletters and automation emails.',
      },
      {
        kind: 'p',
        text: 'To change it, an Owner or Admin opens **Organization** in [Workspace settings](/workspace), types a new address under **Web address** and clicks **Change address**. A line under the box says whether the address is available. An address has 3 to 40 characters: letters, numbers and hyphens, with no hyphen at the start or the end.',
      },
      {
        kind: 'list',
        items: [
          '**Links you have already shared keep working.** An address you used before still opens your pages, so posters, emails and code pasted into another website do not break. Nobody else can take an address you have used.',
          '**You can go back.** Changing to an address you used before is always allowed.',
          '**Three changes in 30 days.** You can change to a new address three times in any 30 days. Going back to an earlier address does not count.',
          '**Your pplCRM sender address changes to match.** If you send email from your workspace’s pplCRM address, it becomes the new name at the same domain. Drafts and scheduled newsletters are updated. Replies go to your reply-to address, as before.',
          '**Copy your links again when you can.** Links and embed code copied after the change use the new address.',
        ],
      },
      { kind: 'h2', id: 'billing', text: 'Plans and billing' },
      {
        kind: 'p',
        text: 'Choose Free, Grassroots or Movement for the features you need, and add the **Campaign add-on** to a paid plan while you go door to door. Free holds up to **10,000 contacts**; paid plans have no contact limit. Households are unlimited on every plan. Paid subscriptions are billed in **USD** by subscriber bracket.',
      },
      {
        kind: 'list',
        items: [
          '**Free** includes contact management, CSV import and export, reports and newsletters. The shared inbox requires **Movement**, and the mobile field tools require the **Campaign add-on**.',
          '**Grassroots** adds a third staff seat, forms, donations, automations, lists, volunteer teams, events and API access.',
          '**Movement** adds the shared inbox and includes **5** staff seats. Each seat after that is **$20 a month**, or $200 a year with annual billing. It also has **boundary maps** and **500 address lookups a month**. Many addresses are placed on the map by themselves, without a lookup. The others are looked up when you open the household, and the page shows its riding or district.',
          '**Campaign add-on** adds canvassing, delivery outings, field reports, the volunteer app for unlimited volunteers, **boundary maps**, **10,000** more address lookups a month and **5** more staff seats. It costs **$99 a month** with either paid plan.',
          '**Custom domain add-on** shows your public pages at a domain of your own, such as `www.example.org`. It costs **$10 a month**, or **$100 a year** on an annual plan, with either paid plan. See [Use your own domain](/help/custom-domain).',
          '**Enterprise**: for federations, parties, and multi-office operations with custom needs. Pricing is negotiated directly. Reach out from the [Billing](/workspace/billing) page.',
        ],
      },
      {
        kind: 'p',
        text: 'The [Billing](/workspace/billing) page shows current prices and limits for contacts, subscribers, sending volume, staff and storage.',
      },
      {
        kind: 'p',
        text: 'Paid plans can be billed **monthly or annually**. Annual billing costs exactly 10× the monthly price at every bracket — **2 months free** — paid up front for the year. Pick the interval with the Monthly/Annual toggle on the [Billing](/workspace/billing) page before upgrading. Already subscribed? The toggle starts on the interval you pay on now. Set it to the other interval and your current plan’s card offers the switch; a dialog states what Stripe charges or credits before anything changes. Monthly is the default for a first purchase — if your campaign wraps up mid-year, don’t prepay twelve months.',
      },
      {
        kind: 'p',
        text: 'Moving between the paid tiers (Grassroots ↔ Movement) happens right on the plan cards too: click the other tier’s button and confirm. The change applies immediately to your existing subscription — an upgrade charges the prorated difference for the rest of the current period and unlocks the new features right away; a downgrade turns the higher tier’s features off immediately and credits the unused amount toward future invoices. The confirmation dialog lists exactly which features turn off before you commit. Your billing interval stays the same: annual billing stays annual and monthly stays monthly. To change the interval at the same time, select the other one in the Monthly/Annual toggle first; the dialog then says that your billing interval changes too. If you have more users than Grassroots includes, deactivate or delete the extra users first. Moving to **Free** is different — it is a cancellation; see **Canceling a paid plan (moving to Free)** below.',
      },
      {
        kind: 'p',
        text: 'Plan prices exclude tax. Where your jurisdiction requires it, sales tax, VAT, or GST is calculated and added at checkout based on the billing address you enter there, and appears as its own line on every invoice and receipt. If your organization has a business tax number (VAT, GST, or similar), you can enter it at checkout so it appears on your invoices and any business-to-business tax treatment applies automatically.',
      },
      { kind: 'h2', id: 'campaign-addon', text: 'Adding and removing the Campaign add-on' },
      {
        kind: 'p',
        text: 'On [Billing](/workspace/billing), select **Add to my plan** on the **Campaign add-on** card and pay on the Stripe page. It is billed one month at a time, also when your plan is annual. Select **Remove add-on** when the campaign is over. You keep it until the end of the month you paid for, and until then you can select **Keep the add-on**. A month that has started isn’t refunded.',
      },
      {
        kind: 'p',
        text: 'When it ends, canvassing, deliveries and volunteer links stop working. Everything your team collected stays, and you can view and export it. If you add it again, you continue where you left off. The add-on also ends when you move to Free. Its 5 staff seats go with it: on Movement, any users beyond the included seats are then charged for as extra users, and on Grassroots you deactivate or delete them before you remove it.',
      },
      { kind: 'h2', id: 'extra-seats', text: 'Paying for more staff seats' },
      {
        kind: 'p',
        text: 'On Movement, you can invite people after all your seats are in use. The invitation shows what the extra seat costs, and you’re charged for the rest of the billing period when you send it. If you deactivate or delete a user, the lower price applies from the next renewal. Volunteers don’t use a staff seat.',
      },
      { kind: 'h2', id: 'billing-bumps', text: 'What happens when your list grows or shrinks' },
      {
        kind: 'p',
        text: 'Your price follows your **email subscribers**: people subscribed to newsletters in at least one campaign that isn’t archived, each counted once. Contacts who aren’t subscribed are free. On paid plans, moving into a higher subscriber bracket automatically triggers a prorated charge for the rest of the current period, including annual subscriptions. Every owner and admin gets an email when this happens, and when the workspace reaches 90% and 100% of a plan limit. If your list shrinks, the lower bracket applies at renewal: the renewal charges the lower price, and until then you keep the limits you paid for. The new size is set in the week before the renewal, so unsubscribe people a day or more before that date.',
      },
      { kind: 'h2', id: 'payment-failed', text: 'If a payment fails' },
      {
        kind: 'p',
        text: 'Stripe tries the payment again over the following days. During that time [Billing](/workspace/billing) shows **Payment failed**. Your plan and its features stay on, but newsletters and automated emails are on hold. Update your card under **Invoices & payment method**.',
      },
      {
        kind: 'p',
        text: 'If Stripe stops trying, Billing shows **Subscription unpaid** and your workspace moves to the Free plan, with the same effects as canceling a paid plan, described below. We email the workspace owner. To restore your paid plan, open **Invoices & payment method** and pay the latest invoice. You can also choose a plan again, or choose Free.',
      },
      {
        kind: 'p',
        text: 'If you have more users than Free includes (**2**, counting pending invitations) when that happens, only owners can sign in, and everyone else is signed out. To let people back in, restore your paid plan, or deactivate or delete the extra users on the [Users](/users) page. You can’t make anyone else an owner until then.',
      },
      { kind: 'h2', id: 'cancel-downgrade', text: 'Canceling a paid plan (moving to Free)' },
      {
        kind: 'p',
        text: 'On [Billing](/workspace/billing), choose **Downgrade to Free** beside your current plan or on the Free plan card. If you have more users than Free includes (**2**, counting pending invitations), deactivate or delete the extra users on the [Users](/users) page first. Review the changes before confirming. Your paid plan continues until the end of the billing period. You can select **Resume subscription** before that date. Until you do, you can’t invite or reactivate anyone beyond the Free limit.',
      },
      {
        kind: 'p',
        text: 'When the downgrade takes effect, you keep your contacts. With more than **10,000 contacts** you can still view, edit and export all of them, but you can’t add or import more people until you are under the limit or upgrade. Published forms stop accepting responses, API keys, webhooks and automations stop working, and the shared inbox locks if you had Movement. You can still view your teams, shifts and events, but you can’t change them or check anyone in, and the public pages of your events and shifts stop taking sign-ups. If you have more than **1,000 email subscribers**, unsubscribe people to get down to the Free limit or upgrade before sending newsletters.',
      },
      {
        kind: 'p',
        text: 'Without Movement or the Campaign add-on, you can still view and delete your boundary maps, but you can’t add or change them, and pplCRM stops matching addresses to them. Households keep the ridings and wards they already have.',
      },
      {
        kind: 'p',
        text: '**Synced mailbox messages are scheduled for deletion 30 days after the downgrade.** This also applies when you move from Movement to Grassroots. Upgrading after deletion won’t restore them.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Cannot see the Workspace section?',
        text: 'It is admin-only. If a setting here matters to you, ask a workspace administrator. See [Users and roles](/help/users-roles).',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'pplCRM asks before it discards unsaved changes',
        text: 'An amber dot in the left rail marks a section with changes you haven’t saved. If you open another section or page first, pplCRM asks whether to discard them, and your browser asks when you close or reload the tab. pplCRM also asks about unsaved values on the Donations section, and about an area you drew on a boundary map and have not named yet. Neither shows an amber dot. **Discard changes** puts the saved values back.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Three settings to nail on day one',
        text: 'Organization details, the Communications sender identity, and the working hours under Service levels. Everything else can wait, but these three shape every email you send and every number on the dashboard.',
      },
    ],
  },
  {
    id: 'volunteer-access',
    category: 'admin',
    title: 'Approvals: letting volunteers in',
    summary:
      'Volunteers verify their identity with a code. An administrator must approve each new volunteer before they can use the Companion.',
    keywords: [
      'volunteer',
      'access',
      'approve',
      'companion',
      'canvass',
      'delivery',
      'link',
      'verify',
      'revoke',
      'code',
      'turf access',
      'roam',
    ],
    related: ['sign-up-sheet', 'event-check-in', 'users-roles', 'canvassing', 'deliveries', 'activity-log'],
    blocks: [
      {
        kind: 'p',
        text: 'Volunteers open a personal link in their browser. They verify their email address or mobile number with a one-time code. First-time volunteers also need administrator approval. Review turf access before approving.',
      },
      { kind: 'h2', id: 'approve', text: 'Approving a volunteer' },
      {
        kind: 'p',
        text: 'When a volunteer first verifies their contact details, all admins get an email and a notification in the bell menu. Open the notification or follow the badge on [Approvals](/volunteer-access) under Volunteers.',
      },
      {
        kind: 'p',
        text: 'Check the contact details and status. **Invited** means the volunteer hasn’t verified yet. The other statuses are **Awaiting approval**, **Approved** and **Revoked**. To find a volunteer, type a name, contact detail or status in the filter box, or click a column heading to sort.',
      },
      {
        kind: 'p',
        text: 'Select **Approve** to unlock the volunteer’s open Companion page within seconds. A new device may require another code. If you don’t recognize the request, select **Decline** to disable the link and remove the request from the queue. You can approve it later. Once an administrator approves or declines, the notification leaves every administrator’s bell menu.',
      },
      {
        kind: 'p',
        text: 'If you are sitting on the page while volunteers verify on their phones, **Refresh** at the top re-reads the list and the join link counts. New arrivals do not appear on their own.',
      },
      { kind: 'h2', id: 'turf-access', text: 'Which assignments volunteers can choose' },
      {
        kind: 'p',
        text: '**Turf access** overrides Workspace → Companion apps for one approved volunteer. **Workspace default** inherits the workspace policy, which initially allows roaming. **Any turf in campaign** permits self-assignment to eligible turfs. **Only assigned turfs** restricts the volunteer to assignments.',
      },
      {
        kind: 'p',
        text: 'A roaming volunteer without an assignment can browse unretired turfs in **all active campaigns**. If they joined through a campaign’s link, they can browse only the turfs of that campaign. Once assigned, they can browse turfs in the campaigns they work in. When all of those campaigns are archived, volunteers lose access: they can browse no turfs until you assign them to one in an active campaign, or they open the join link of an active campaign.',
      },
      { kind: 'h2', id: 'revoke', text: 'Revoking access' },
      {
        kind: 'p',
        text: 'Use **Revoke** if a volunteer leaves or loses a phone. Their verified devices lose server access on the next request. A phone deletes its copy of the turf when the server refuses it, so a phone with no signal can open its copy for up to 24 hours after its last sync. Unsent results stay on the phone. Reapproval requires a fresh code. Review changes in the [activity log](/activity).',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Verification needs a contact on file',
        text: 'Codes go to the email or mobile number on the volunteer’s person record. Texts go to numbers in Canada and the US only, so a volunteer with a number in another country needs an email address. If there is nowhere to send a code, the link tells them to ask you. Add a contact to their record and have them reopen the link.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Merging two volunteers keeps only one volunteer record',
        text: 'A person can hold one volunteer record, so merging two people who both have one keeps the record you are keeping and removes the other, along with the phones signed in on it. If the removed one was the approved record, that volunteer verifies a code again and needs approving again. The merge confirmation says this before you commit, and only when both people are volunteers. See [Find and merge duplicates](/help/duplicates).',
      },
    ],
  },
  {
    id: 'activity-log',
    category: 'admin',
    title: 'The activity log',
    summary: 'Check who changed a record and when. Administrators can also review activity across the workspace.',
    keywords: ['activity', 'audit', 'history', 'log', 'changes', 'who changed', 'accountability'],
    related: ['users-roles', 'person-profile'],
    blocks: [
      {
        kind: 'p',
        text: 'Every record that can change keeps a running history. Open its **Activity** tab to see edits and touches in order, each attributed to a person and a time. It answers “who changed this phone number?” without a meeting.',
      },
      { kind: 'h2', id: 'log-interaction', text: 'Log an interaction' },
      {
        kind: 'p',
        text: 'The history is not only automatic. On any person, household, or company page, use **Log an interaction** in the header to record a real-world touch (a **call**, **door knock**, **email or note**, or **meeting**) with an optional note. It is attributed to you and joins that record’s Activity immediately, so a phone call or a conversation at the door leaves the same durable trail as an edit.',
      },
      { kind: 'h2', id: 'workspace', text: 'The workspace-wide view' },
      {
        kind: 'p',
        text: 'Administrators also get [Activity](/activity) under Admin: the same trail across the entire workspace, useful for auditing a busy day, tracing an import’s effects, or reviewing what an account did before it was deactivated.',
      },
      {
        kind: 'p',
        text: 'Choose a teammate, a kind of record or a kind of change to narrow the trail. Steps the system takes by itself, such as refreshing a smart list, are not shown. Events are grouped by day (Today, Yesterday, then dated) so a busy stretch stays scannable. Actions taken through a public token, like a delivery volunteer following their link, are labelled **via volunteer link** rather than pinned on a signed-in teammate. Use **Export log** to download the filtered trail as `activity-log.csv`. The workspace log keeps the last **90 days**; older events are pruned automatically.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'The log is a teaching tool',
        text: 'When data looks wrong, check the activity first. Most “mystery changes” turn out to be a teammate with good intentions and a different assumption. Now you know who to sync with.',
      },
    ],
  },
  {
    id: 'campaigns-contexts',
    category: 'admin',
    title: 'Campaigns and contexts',
    summary: 'Check who can access each campaign and when you need a separate workspace for constituency work.',
    keywords: [
      'campaigns',
      'campaign',
      'context',
      'office',
      'election',
      'assign',
      'assignment',
      'archive',
      'workspace',
      'constituency',
      'jurisdiction',
      'riding',
      'ward',
      'seat',
    ],
    related: ['campaign-jurisdictions', 'users-roles', 'settings', 'activity-log'],
    blocks: [
      {
        kind: 'p',
        text: '**Use separate workspaces for constituency service and partisan campaigns.** Do not use constituency records, correspondence or newsletter permissions for election outreach. A campaign context inside a workspace shares people, households and companies with other contexts. Changing context or organization type does not isolate these records.',
      },
      { kind: 'h2', id: 'office', text: 'Setting up a campaign' },
      {
        kind: 'p',
        text: 'Every workspace has a permanent context called **office**. In a dedicated campaign workspace, an administrator can create election contexts under [Workspace → Campaigns](/workspace/campaigns). The jurisdiction sets electoral labels and determines which maps apply. See [Campaign jurisdictions](/help/campaign-jurisdictions).',
      },
      { kind: 'h2', id: 'assignment', text: 'Who works in which campaign' },
      {
        kind: 'p',
        text: 'Administrators assign editors and viewers to a campaign on the [Users](/users) page or when inviting them. Unassigned users default to the permanent context. Editors and viewers see and change only their own campaign’s turfs, deliveries, events, lists, forms and inbox. Where a shared team or file, or one of their own lists, is linked to another campaign, they see that it is, without the name. People and households are shared across campaigns. Check your assignment in [Profile](/profile). Administrators and owners can switch between campaigns under [Workspace → Campaigns](/workspace/campaigns).',
      },
      {
        kind: 'p',
        text: 'What an administrator or owner creates belongs to the campaign that is selected at that moment: newsletters, event pages, forms, donation pages, lists, delivery requests, turfs, and the list that an import creates. The Forms, Events, Lists and Newsletters pages and the **Requests** tab of Canvassing show the selected campaign too, and the [Dashboard](/dashboard) counts its emails and draft newsletters. None of these can be created in an archived campaign, so select an active one first.',
      },
      { kind: 'h2', id: 'separate', text: 'What is separate per campaign' },
      {
        kind: 'list',
        items: [
          '**Support level** records a voter’s position for this election.',
          '**Voting status** records voting intentions, advance or election day votes, or ineligibility.',
          '**Email consent** is specific to its purpose. Check permission for each campaign. When a person uses an unsubscribe link, they leave every campaign at once. A hard bounce, spam complaint or do-not-contact flag can suppress messages across the workspace.',
          '**Outreach and fundraising** records include campaign-specific newsletters, donations, forms, events and field assignments. Campaign contexts do not provide separate billing accounts.',
          '**Inbox** connections are campaign-specific. Check the active context before connecting Gmail or Microsoft mail. See [The shared inbox](/help/inbox).',
        ],
      },
      { kind: 'h2', id: 'lifecycle', text: 'Campaign lifecycle' },
      {
        kind: 'list',
        items: [
          '**Create** a campaign before the race, with a start date and election day.',
          '**Carry over** can copy support levels and, with explicit confirmation, subscriptions between contexts. It excludes voting status. Verify permission for each use. Never transfer constituency data to a campaign.',
          '**Check** the active campaign before importing data or sending messages.',
          '**Archive** a completed campaign to retain its history. Assigned users revert to the permanent context. Volunteers lose access to its canvassing turfs, and results a phone has not sent yet are refused, so ask them to sync first. Review their access before archiving. You can unarchive later, which opens the canvassing turfs to them again. Delivery outings are retired for good.',
        ],
      },
      { kind: 'h2', id: 'archive-stops', text: 'What archiving a campaign stops' },
      {
        kind: 'list',
        items: [
          '**Scheduled newsletters** are not sent. They return to drafts, and the confirmation names them before you archive. A newsletter that is already being sent is finished. A paused one cannot be resumed while the campaign is archived.',
          '**Public forms, donation pages and event registration pages** close. A visitor sees that the page is closed, and nothing is saved or charged. Sign-up pages for volunteer shifts stay open, because shifts do not belong to a campaign.',
          '**Volunteer join links** take nobody new. The person sees that the campaign is closed and is told to ask you for a new link. Volunteers you have already approved can still sign in, but they see no turfs of this campaign, and joining through its link gives them none of another campaign.',
          '**Payments that a donor has already started** are still recorded, and monthly gifts continue to be charged. To stop a monthly gift, cancel it under [Monthly pledges](/donations/pledges). Links to confirm an email subscription still work too.',
          '**If you unarchive the campaign**, its published forms and pages open again, and its join links take new volunteers. Its newsletters stay drafts, so nothing is sent until you schedule or send it.',
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'The office cannot be archived or deleted',
        text: 'The office context remains in the workspace. Use Archive for election campaigns.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Where Campaigns appears',
        text: 'The Campaigns section appears in Constituency office and Political campaign modes. It is hidden in Non-profit and Church modes. Keep campaign work in a dedicated campaign workspace.',
      },
    ],
  },
  {
    id: 'campaign-jurisdictions',
    category: 'admin',
    title: 'What office a campaign is running for',
    summary: 'Set the country, level of government and seat so pplCRM uses the local term for your electoral district.',
    keywords: [
      'jurisdiction',
      'riding',
      'ward',
      'precinct',
      'district',
      'constituency',
      'circonscription',
      'polling division',
      'congressional district',
      'legislative district',
      'chamber',
      'at large',
      'seat',
      'office',
      'canada',
      'united states',
      'municipal',
      'provincial',
      'state',
      'federal',
    ],
    related: ['campaigns-contexts', 'district-boundaries', 'importing-districts', 'settings'],
    blocks: [
      {
        kind: 'p',
        text: 'A campaign’s **jurisdiction** is the answer to one question: what office is this campaign contesting, and where. Set it when you create a campaign under [Workspace → Campaigns](/workspace/campaigns), or edit it there afterwards. It decides three things — the words the app uses for electoral areas, which boundary maps your households are matched against, and which further questions the campaign form bothers to ask you.',
      },
      { kind: 'h2', id: 'vocabulary', text: 'Three words that are not interchangeable' },
      {
        kind: 'p',
        text: 'This is the part people get wrong, and it is worth two minutes because everything else follows from it.',
      },
      {
        kind: 'list',
        items: [
          '**District** — in Canada, a **riding** — is a **seat area**: the territory that elects one representative. An MP, an MLA, a member of Congress, a state legislator.',
          '**Ward** is usually a seat area too, one level down: the territory that elects one councillor.',
          '**Precinct** — in Canada a **polling division**, in New York an **election district** — is not a seat area at all. It is a **voting subdivision inside** one: the area served by a single polling place.',
        ],
      },
      {
        kind: 'p',
        text: 'So district and ward are normally the same kind of thing at different levels of government, and a precinct is a different kind of thing that sits inside either one. That distinction does real work here. A riding or a congressional district holds tens of thousands of doors, which is far too many to hand to anybody. A precinct or a polling division is roughly one evening’s walk. A riding is what a campaign is **for**; a precinct is what a canvassing turf is **cut along**.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'The word “ward” means two different things',
        text: 'In Ontario a ward elects a councillor. In Massachusetts cities a ward elects nobody: it is a voting subdivision containing precincts, and Boston’s council seats are their own separate districts. No product can be right in both places by reading the word. So pplCRM never does. Every boundary map you add declares what it **is** — a seat area, a voting subdivision, or a locality — and the name is only a label on top of that. That is exactly why a Massachusetts household can hold a ward **and** a precinct at the same time without either being wrong.',
      },
      { kind: 'h2', id: 'choices', text: 'The seven choices' },
      {
        kind: 'list',
        items: [
          '**Canada — federal**: the seat area is a **riding**, subdivided into **polling divisions**. There is no province to pick; federal ridings cover the whole country.',
          '**Canada — provincial**: also **ridings**, except where the province uses its own word. Alberta and Saskatchewan say **constituency**, Newfoundland and Labrador and Prince Edward Island say **district**, Quebec says **circonscription**. Picking the province applies the right word for you; you do not have to know the list.',
          '**Canada — municipal**: the seat area is a **ward** (**district** in Quebec), subdivided into **polls**. Mayors — and every seat on Vancouver city council — are elected across the whole municipality instead, which is what the at-large tick box below is for.',
          '**United States — federal**: **congressional districts**, subdivided into **precincts**. A US Senate race has no district at all: senators are elected statewide.',
          '**United States — state**: **legislative districts**, subdivided into precincts. State legislatures have two chambers, so this is the one choice that asks you which — an upper-chamber (senate) race and a lower-chamber (house or assembly) race are matched against entirely different maps, and there is no way to work out one from the other. Governor and the other statewide offices have no district.',
          '**United States — local**: **council districts** or wards, subdivided into precincts. At-large council seats have no district.',
          '**Other**: everything not modelled in detail — school board, county commission, band council, a special district, or a race that is none of the above. The neutral words **district** and **subdivision** are used, and no region is required.',
        ],
      },
      { kind: 'h2', id: 'fields', text: 'What the campaign form asks' },
      {
        kind: 'p',
        text: 'Only the questions that apply to your choice are shown. A Canadian federal campaign never sees a chamber selector; a church or non-profit workspace never sees any of this at all.',
      },
      {
        kind: 'list',
        items: [
          '**Country and level** — the seven choices above.',
          '**Province or state** — asked for everything except a Canadian federal race and **Other**.',
          '**Municipality** — asked for a Canadian municipal or a US local race.',
          '**Chamber** — upper or lower. US state races only.',
          '**Elected at large** — tick this when the seat has no territory of its own: a US senator, a governor, a mayor, an at-large councillor, or the single statewide congressional seat that Alaska, Delaware, North Dakota, South Dakota, Vermont and Wyoming each have. Ticking it hides the seat name, because there is not one — the seat covers the municipality you named, or the whole region if you named none.',
          '**Seat name** — `Ottawa Centre`, `Calgary-Elbow`, `Ward 14`, `OH-3`, `LD-12`. This is the district printed on donation receipts, which is not always the area you canvass: a candidate running in one city ward is still a candidate of the whole municipality, so the receipt names the municipality.',
          '**Which areas this campaign represents** — the separate question of which map areas are yours, used to tell whether an address is in your territory. Usually one, and you pick it from whichever map covers your office. Add several when several areas elect one seat: a regional councillor elected by two wards represents both, and an address in either counts as inside. If no map covers your office yet — which is normal for municipal wards, since most municipalities publish none — type the name instead and add a map later. When a map is there, choose the area from the list rather than typing it: a map can hold two areas of the same name, and only a chosen one says which of them is yours. From the published United States maps the list shows the districts of your own state.',
          '**Seat position** — only where more than one person is elected from the same district. Arizona’s House and New Jersey’s General Assembly elect two per district, Washington numbers positions within each legislative district, and at-large council seats are frequently numbered. Type whatever the ballot says: `Position 2`, `Seat B`, `Place 4`.',
          '**What to call this area** — a manual override for the word. Leave it blank unless your race genuinely uses something other than what the app picked.',
          '**Office title** — `MP`, `MLA`, `Councillor`, `Representative`, `Senator`. It appears in wording and nothing else.',
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Separate workspaces for distinct purposes',
        text: 'Campaign jurisdictions set labels and maps. They do not isolate contacts. Keep constituency records in a separate workspace from electoral activity. See [Campaigns and contexts](/help/campaigns-contexts).',
      },
      { kind: 'h2', id: 'effect', text: 'What changes once it is set' },
      {
        kind: 'list',
        items: [
          'Column headers and page copy stop hedging. The [Households](/households) grid says **Riding**, **Ward**, or **Congressional district**, and its summary line counts “across 12 ridings” or “across 40 precincts”.',
          'The [Canvassing](/canvassing) coverage tab and the turf-cutting explanation use your subdivision’s word.',
          'The smart-list rule builder offers your electoral areas as a filter, so “everyone in precinct 12” is a list you can build. See [Smart and static lists](/help/lists).',
          'Turfs are cut along the finest map your workspace holds for that campaign. See [Boundary maps](/help/district-boundaries).',
          'The starter tags a new workspace is seeded with use your word rather than assuming Canadian federal vocabulary.',
        ],
      },
      { kind: 'h2', id: 'us-limits', text: 'What pplCRM does not do for US campaigns' },
      {
        kind: 'p',
        text: 'pplCRM records US political contributions and issues plain donation confirmations. It does not issue tax receipts for those gifts or prepare or file FEC or state disclosure reports. For supported Canadian receipts, see [Donation receipts and giving statements](/help/donation-receipts).',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Not running elections?',
        text: 'If your workspace is set to Non-profit or Church under [Workspace → Modules](/workspace/modules), none of these questions appear. There is no office to declare.',
      },
    ],
  },
  {
    id: 'district-boundaries',
    category: 'admin',
    title: 'Boundary maps: wards, ridings, districts and precincts',
    summary:
      'Assign households to electoral areas using published maps, imported district names, uploaded files or boundaries you draw.',
    keywords: [
      'boundary',
      'boundaries',
      'boundary set',
      'geojson',
      'shapefile',
      'map',
      'ward map',
      'riding map',
      'precinct map',
      'district',
      'upload',
      'redistricting',
      'vintage',
      'seat area',
      'subdivision',
    ],
    related: ['drawing-boundaries', 'importing-districts', 'campaign-jurisdictions', 'geocoding-and-costs'],
    blocks: [
      {
        kind: 'p',
        text: 'A **boundary map** — a boundary set — is one named collection of areas. Each area has a name (`Ward 12`) and an optional code, and the set as a whole declares what it **is**: a **seat area** (the territory that elects someone), a **voting subdivision** (a precinct, a polling division, a Massachusetts ward), or a **locality** (a whole municipality). Manage them under **Boundaries** in [Workspace settings](/workspace).',
      },
      {
        kind: 'p',
        text: 'In Toronto, a ward elects a councillor. In Boston, a ward groups precincts for election administration. Set the role according to how the area is used locally. See [What office a campaign is running for](/help/campaign-jurisdictions).',
      },
      { kind: 'h2', id: 'many', text: 'How a household can belong to several districts' },
      {
        kind: 'p',
        text: 'One American address sits inside a congressional district **and** a state senate district **and** a state house district **and** a city council district **and** a precinct, all at the same time: five different lines drawn over one house. pplCRM keeps one answer per map, so no level ever overwrites another, and a household page lists every area it belongs to rather than the last one that happened to be worked out.',
      },
      {
        kind: 'p',
        text: 'The [People](/people) and [Households](/households) grids follow the same rule. The column you see by default is **District**, which lists every area a household falls in, across every map you hold, in one cell. Each map also has a column of its own — your campaign’s map under your word for it (**Riding**, **Ward**, **Congressional district**), plus a **Wards** column if you hold a ward map, and so on — sortable and filterable one level at a time. Those per-map columns all start switched off, because **District** already names the same areas; turn on the ones you want from the column chooser. A CSV export writes every one of them.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Old and new maps live side by side',
        text: 'Canada redrew its federal ridings for the 2023 representation order, the United States redraws congressional and legislative districts after each census, and several states redraw again mid-decade by court order. You often need the outgoing map to compare with past results and the incoming one to target. Each is its own set with its own **vintage** label, and one household holds both without either being wrong.',
      },
      { kind: 'h2', id: 'plan', text: 'Which plans include boundary maps' },
      {
        kind: 'p',
        text: 'Adding a published map, uploading, drawing, changing areas and matching households to a map all need the **Movement** plan or the **Campaign add-on**. The add-on works with Grassroots too. Importing district names from a CSV works on every plan, and so do the filters and columns that use those names.',
      },
      {
        kind: 'p',
        text: 'If your workspace no longer has either one, your maps stay. You can still open, check and delete them, and each household keeps the areas it already has. The exception is a household whose address moves, or an area you delete: those areas are removed from the household. When you get Movement or the add-on again, pplCRM matches the addresses it skipped.',
      },
      { kind: 'h2', id: 'ways-to-get-a-map', text: 'Four ways to get a map' },
      {
        kind: 'list',
        items: [
          '**Select a published map.** The fastest option when one covers your seat. pplCRM keeps ready-made maps for Canadian federal ridings, Ontario and Alberta provincial ridings, and US congressional, state senate and state house districts. Pick it from a list and it is downloaded and matched for you, with nothing to find, convert or upload. Municipal wards and precincts are not among them.',
          '**Import the names you already have.** Cheapest and fastest when no published map covers you. If your rows already carry a district, ward or precinct column — a purchased voter file almost always does — the import wizard writes those names straight onto each household. No shapes to find and no lookups, on every plan. See [Import district, ward and precinct columns](/help/importing-districts).',
          '**Upload a map file.** A GeoJSON file from whoever publishes it: an elections body, a provincial commission, a city open-data portal. You name the set, declare its role, and say which property in the file holds each area’s name.',
          '**Draw it yourself.** If your municipality doesn’t publish a usable map, draw boundaries around the household pins. See [Drawing boundaries on the map](/help/drawing-boundaries).',
        ],
      },
      {
        kind: 'p',
        text: 'These are not exclusive. A workspace commonly selects the state’s legislative districts, imports precinct names from its voter file, and draws its own organizing areas, all at once. Each is a separate set and each household holds all of them.',
      },
      { kind: 'h2', id: 'select-published', text: 'Selecting a published map' },
      {
        kind: 'p',
        text: 'Open **Boundaries** in [Workspace settings](/workspace) and choose to add a published map. Maps that match a campaign you are already running are listed first. Each row names the body that publishes it, the edition, and how many areas it holds; adding one shows the licence and the attribution the publisher requires. The areas are then matched against every household that has coordinates, which uses none of your address lookups.',
      },
      {
        kind: 'p',
        text: 'A published map is read-only, because every workspace using it shares the same file — you can delete it, but you cannot rename or reshape its areas. If you need to change the lines, upload your own copy or draw them instead. When a legislature redraws its boundaries the new edition is added as a separate map with its own vintage, and the one you already added stays exactly as it is.',
      },
      { kind: 'h2', id: 'upload', text: 'Uploading your own map file' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Get the file as GeoJSON',
            detail:
              'Most open-data portals offer GeoJSON directly. If yours only publishes a shapefile, convert it to GeoJSON first with whatever mapping tool you already use. The coordinates have to be longitude and latitude in degrees (WGS 84, also called EPSG:4326); a file in metres is refused. An area whose outline is broken is left out, and a message after the upload says how many were.',
          },
          {
            title: 'Open Boundaries in [Workspace settings](/workspace) and choose to upload',
            detail: 'Give the set a name your organizers will recognize in a dropdown.',
          },
          {
            title: 'Declare its role',
            detail:
              'Seat area, voting subdivision, or locality. This is the field that gives the set its meaning, and it is the one worth getting right.',
          },
          {
            title: 'Pick which property holds the name',
            detail:
              'The uploader lists every property it found in your file with an example value from the first area, so you can see which one holds `Ward 12` and which holds `12`. Pick a code property too if the file has one.',
          },
          {
            title: 'Save',
            detail:
              'The areas are listed, the original file is kept in your workspace files, and every household already on the map is matched against the new set straight away. Matching uses none of your address lookups.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'Each file can be up to **20 MB** and have up to **1,000,000** points. A set can contain up to **5,000** areas, and each outline can have up to **50,000** points. You can have **50** sets per workspace, and the outlines you upload and draw can take up to **100 MB** together. Published maps do not count toward the 100 MB. If an upload exceeds a limit, the error message identifies which one. Try splitting a large national file by province or state, simplify the outlines, or delete a set you no longer use.',
      },
      { kind: 'h2', id: 'matching', text: 'How a household gets its areas' },
      {
        kind: 'p',
        text: 'Matching compares a household’s coordinates against each area’s outline and records the ones it falls inside. It is arithmetic on our own servers: it calls no outside service and uses none of your address lookups. On Movement or with the Campaign add-on it re-runs whenever coordinates change, whenever a map changes, and whenever a new map arrives. A household with no coordinates yet has no areas yet. On Movement without the add-on, a household gets its coordinates from our free address files, or when someone opens it — see [Geocoding, boundary matching, and what each costs](/help/geocoding-and-costs).',
      },
      {
        kind: 'p',
        text: 'Only the maps your workspace actually needs are matched, worked out from your active campaigns. An Arizona state house campaign needs Arizona’s lower-chamber districts and its precincts, not fifty states’ worth of everything. Saving a campaign — creating one, or changing its jurisdiction, region or chamber — queues a matching pass over the households you already have right away, and a nightly sweep backstops it, so the areas fill in behind you.',
      },
      { kind: 'h2', id: 'turfs', text: 'Boundaries and canvassing turfs' },
      {
        kind: 'p',
        text: 'Turf cutting uses the finest voting-subdivision map your workspace holds for that campaign’s jurisdiction and region. With none, it falls back to the seat-area map, and then to ward or district names from an imported file. A map you have not drawn any area on yet is left out. With none of these, every door lands in one bucket and turfs are grouped purely by which doors sit near each other — which is what happened before boundary maps existed, now reached deliberately instead of by accident. See [Canvassing](/help/canvassing).',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'When to check an official map',
        text: 'An uploaded map is exactly as accurate as the file you uploaded, and a drawn map is approximate by nature. Neither is a legal source. In particular, the electoral district printed on a donation receipt is a value you enter yourself in the receipting settings and on the campaign — it is never read off one of these maps. See [Donation receipts and giving statements](/help/donation-receipts).',
      },
      { kind: 'h2', id: 'housekeeping', text: 'Renaming, replacing and deleting' },
      {
        kind: 'p',
        text: 'Rename a set or any single area at any time. The turfs cut from an area and the campaigns that represent it take the new name at once; the households in it follow when they are matched again, usually within a few minutes. Deleting a set removes it and every household’s membership in it, and changes nothing else about those households. Matching uses none of your address lookups, so you can replace a map you have outgrown as often as you like. Deleting a set works on every plan. Renaming an area needs the **Movement** plan or the **Campaign add-on**.',
      },
    ],
  },
  {
    id: 'drawing-boundaries',
    category: 'admin',
    title: 'Drawing boundaries on the map',
    summary: 'Draw approximate boundaries to plan canvassing routes. Use official maps for legal purposes.',
    keywords: [
      'draw',
      'drawing',
      'polygon',
      'hand drawn',
      'sketch',
      'boundary',
      'ward',
      'precinct',
      'turf boundary',
      'organizing areas',
      'overlap',
      'gap',
      'snap',
      'vertex',
    ],
    related: ['district-boundaries', 'geocoding-and-costs', 'canvassing', 'campaign-jurisdictions'],
    blocks: [
      {
        kind: 'p',
        text: 'If your municipality doesn’t publish a usable ward or precinct map, you can draw approximate boundaries. Drawing needs the **Movement** plan or the **Campaign add-on**. The map shows your geocoded households as pins so you can see which addresses fall inside each area as you draw.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Drawn boundaries are approximate. Read this before you rely on one.',
        text: 'A shape drawn by hand is close, not exact. Two areas drawn next to each other will have small gaps and small overlaps along their shared edge unless you trace it very carefully, and pplCRM does not pretend otherwise. That is acceptable for what drawn maps are for — **organizing canvassing work**, where the line stands in for the rivers, rail lines and arterial roads you would not send a volunteer across. It is **not acceptable for anything legal or official**: never treat a drawn area as the electoral district printed on a donation receipt, or as evidence of which district someone lives in for a compliance purpose.',
      },
      { kind: 'h2', id: 'draw', text: 'Draw a set' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open Boundaries in [Workspace settings](/workspace) and choose to draw a map',
            detail:
              'The map opens framed on your workspace, showing the households you have coordinates for — as individual pins, or as counted groups when there are too many pins to draw. See **What you see underneath at full size** below.',
          },
          {
            title: 'Name the set and give it a role',
            detail:
              'Seat area, voting subdivision, or locality. A drawn set does not have to be an official area at all — “the three neighbourhoods we are targeting” is a perfectly good set, and turfs can be cut along it exactly like a real precinct map.',
          },
          {
            title: 'Draw the first area',
            detail:
              'Pick up the drawing tool, click each corner around the area, and close the shape back at the point you started. The household pins stay visible the whole time.',
          },
          { title: 'Name the area', detail: '`Ward 3`, `Riverside`, `East of the tracks` — whatever your team says.' },
          {
            title: 'Draw the rest',
            detail:
              'Everything already saved stays on screen while you work. Place a new corner near a corner of a shape that already exists and it snaps onto it, so a shared edge can be traced without pixel-perfect clicking.',
          },
          {
            title: 'Read the two counts',
            detail:
              'The map reports two numbers: households in **no** area and households in **more than one**. They are counted when you open the map and again whenever you press **Check again** — after an edit, a notice reminds you to recheck. That is your quality check.',
          },
        ],
      },
      { kind: 'h2', id: 'counts', text: 'Check for gaps and overlaps' },
      {
        kind: 'list',
        items: [
          '**Households in no area** — a gap, or a genuine outsider. A small number at the edges of your map usually means a seam to close by dragging a vertex. A large number usually means an area you have not drawn yet.',
          '**Households in more than one** — an overlap. Two shapes cover the same ground, and at least one of them reaches further than you meant.',
          'Neither is an error and neither blocks anything. No data is lost either way, and both numbers move as you fix the shapes.',
        ],
      },
      {
        kind: 'p',
        text: 'When an address does land in an overlap, which area wins is not left to chance: areas are checked in name order, so the same address lands in the same area on every single run and your reports do not drift between refreshes. Fix the overlap when you get to it; until then, at least the answer is stable.',
      },
      { kind: 'h2', id: 'find-an-area', text: 'Finding an area on a big map' },
      {
        kind: 'p',
        text: 'Beside the map is the list of every area the map holds. Picking one from the list **moves the map to it** and frames it, so you do not have to know where it is before you can look at it — which matters on a national map of hundreds of ridings, where the area you want may be a province away from where you are looking. Clicking a shape on the map itself selects it without moving anything, because it is already in front of you. **Fit map to everything** returns to the whole map and all of your households.',
      },
      { kind: 'h2', id: 'households-under-the-map', text: 'What you see underneath at full size' },
      {
        kind: 'p',
        text: 'The households drawn under your areas are the ones inside the part of the map you are looking at, and they are redrawn each time you pan or zoom. That is what keeps the page quick for a real list: a provincial candidate can hold 35,000 households or more, which is far more pins than any browser can draw at once.',
      },
      {
        kind: 'list',
        items: [
          'Looking at a whole riding or city, the households are **grouped**: one shaded circle per area with a count in it, bigger where there are more doors. That is a density picture — where your doors are — rather than a list of them.',
          'Zoom in, or click a circle, and the groups break apart. Once fewer than 2,000 households are in view they are drawn as individual pins again.',
          'The caption under the map always says which of the two you are looking at, how many households are in view, and how many your workspace holds in total.',
        ],
      },
      {
        kind: 'p',
        text: 'None of this changes matching. Every household with coordinates is matched against every area, whether or not it was ever drawn on your screen.',
      },
      { kind: 'h2', id: 'edit', text: 'Reshape, rename, delete' },
      {
        kind: 'p',
        text: 'Click a saved area to select it, or pick it from the list. Drag any vertex to reshape it, rename it in place, or delete it after a confirmation. Every change re-runs matching for the whole set, so the two counts and every household’s areas are correct again by the time you look away. Redrawing an area you got wrong is genuinely cheap — there is no reason to leave a bad shape alone.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Cost of drawing boundaries',
        text: 'Drawing, reshaping, renaming, deleting and re-matching use none of your address lookups. They only re-read coordinates that are already on file for your households. The one thing that uses a lookup is turning a brand-new address into coordinates in the first place — see [Geocoding, boundary matching, and what each costs](/help/geocoding-and-costs).',
      },
      { kind: 'h2', id: 'tips', text: 'Tips for drawing boundaries' },
      {
        kind: 'list',
        items: [
          'Work outward from the pins. The doors you actually have are the only part of the map that matters; empty ground can be sloppy without costing you anything.',
          'Trace a shared edge by snapping onto the neighbour’s corners rather than eyeballing a parallel line. It is faster and it removes the gap and the overlap in one go.',
          'Save after each area rather than after all of them. You find a seam problem when one shape is wrong, not when twelve are.',
        ],
      },
    ],
  },
  {
    id: 'custom-domain',
    category: 'admin',
    title: 'Use your own domain',
    summary:
      'Show your website, forms and event pages at a domain of your own, such as www.example.org, by adding one record where you manage the domain.',
    keywords: [
      'custom domain',
      'own domain',
      'domain name',
      'dns',
      'cname',
      'www',
      'godaddy',
      'namecheap',
      'cloudflare',
      'squarespace domains',
      'web address',
      'add-on',
    ],
    related: ['settings', 'website'],
    blocks: [
      {
        kind: 'p',
        text: 'Your public pages are at your pplCRM address, such as `yourname.pplforms.com`. With the Custom domain add-on they also open at a domain you own, such as `www.example.org`: your [website](/help/website), your forms, and your event, shift and donation pages.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'What it costs',
        text: 'The add-on is $10 a month, or $100 a year if you pay for your plan by the year. It is available on the Grassroots and Movement plans and covers one domain. You buy the domain name itself separately, from a domain seller. [Billing](/workspace/billing) shows whether the add-on is on; you add, end and set it up in Organization settings.',
      },
      { kind: 'h2', id: 'connect', text: 'Connect your domain' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Add the add-on',
            detail:
              'An owner or Admin opens [Workspace settings](/workspace), **Organization**, and finds **Your own domain** under the web address. Click **Add a custom domain** and pay on the page that opens.',
          },
          {
            title: 'Enter your domain',
            detail:
              'Type the address you want, with its first part, such as `www.example.org` or `give.example.org`, and click **Connect domain**. pplCRM then shows one record to add.',
          },
          {
            title: 'Add the record where you manage your domain',
            detail:
              'Sign in at the company you bought the domain from, open its DNS settings, and add a record with the three values pplCRM shows: type **CNAME**, the name (for example `www`), and the value (your pplCRM address, such as `yourname.pplforms.com`). Save it.',
          },
          {
            title: 'Wait for “Live”',
            detail:
              'It usually takes a few minutes, and can take up to a day. Click **Check again** to look. When the page says **Live**, your domain works and has its own security certificate.',
          },
        ],
      },
      { kind: 'h2', id: 'where', text: 'Where to add the record' },
      {
        kind: 'p',
        text: 'Every domain seller has a page for DNS records. The names differ a little:',
      },
      {
        kind: 'list',
        items: [
          '**GoDaddy**: My Products, your domain, **DNS**, then **Add New Record**.',
          '**Namecheap**: Domain List, **Manage**, **Advanced DNS**, then **Add New Record**.',
          '**Squarespace Domains** (formerly Google Domains): Domains, your domain, **DNS**, **DNS Settings**, then **Add record**.',
          '**Cloudflare**: your domain, **DNS**, **Records**, then **Add record**. Set **Proxy status** to **DNS only** (the grey cloud). With the orange cloud on, pplCRM cannot see the record.',
        ],
      },
      {
        kind: 'p',
        text: 'If a record for the same name already exists (often an **A** or **CNAME** record for `www`), remove or replace it. A name can have only one.',
      },
      { kind: 'h2', id: 'bare', text: 'The address without www' },
      {
        kind: 'p',
        text: 'A CNAME record cannot be added to a bare domain such as `example.org`, so pplCRM asks for a first part such as `www`. To make `example.org` work too, turn on **forwarding** (also called a redirect) at your domain seller, from `example.org` to `https://www.example.org`. Most sellers offer it free on the same page as the DNS records.',
      },
      { kind: 'h2', id: 'know', text: 'Good to know' },
      {
        kind: 'list',
        items: [
          'Your pplCRM address keeps working. Links you have already shared do not break, and the links pplCRM copies for you still use it.',
          'The value of the record is your pplCRM address. If you later [change that address](/help/settings), the record keeps working.',
          'One domain per workspace. To use a different one, click **Disconnect** and connect the new one.',
          'To stop, click **End the add-on**. Your domain keeps working until the end of the period you paid for. If you move to the Free plan, the add-on ends with your plan.',
        ],
      },
      { kind: 'h2', id: 'trouble', text: 'If it stays on “Waiting for DNS”' },
      {
        kind: 'list',
        items: [
          'Check the three values again. The value must be your pplCRM address exactly as shown.',
          'Some sellers add your domain to the name by themselves. Enter only `www`, not `www.example.org`, if the result shows the domain twice.',
          'Remove any other record for the same name.',
          'On Cloudflare, set the record to **DNS only**.',
          'If the page says another workspace has connected the domain, add the record first and then click **Connect domain** again. The record decides which workspace a domain belongs to.',
        ],
      },
    ],
  },
];
