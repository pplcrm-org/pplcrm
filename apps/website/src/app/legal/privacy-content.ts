import type { LegalDoc } from './legal-types';

/**
 * The privacy policy. Every operational claim in here (retention windows,
 * cookie names, subprocessors, deletion behavior) mirrors what the product
 * actually does; if the product changes, change this document in the same
 * commit. Plain language on purpose: the policy is part of the pitch.
 */
export const PRIVACY_DOC: LegalDoc = {
  eyebrow: 'Legal',
  title: 'Privacy policy',
  intro:
    'What we collect, why, where it lives, and the things we will never do with it. Written to be read, not skimmed past.',
  updated: 'January 2, 2027',
  blocks: [
    {
      kind: 'h2',
      id: 'overview',
      text: 'Who we are and what this covers',
    },
    {
      kind: 'p',
      text: 'pplCRM (“we”, “us”) is a relationship platform for constituency offices, campaigns, non-profits and churches, operated from Canada. This policy covers the marketing site (pplcrm.com), the application (app.pplcrm.com and api.pplcrm.com), the volunteer companion apps (go.pplcrm.com), and the public pages organizations publish through us (their pages on pplforms.com). You can reach us about anything in this policy at hello@pplcrm.com.',
    },
    {
      kind: 'p',
      text: 'The short version: we collect what we need to run the service and nothing else. We never sell, share, rent or mine the people in your workspace. We run no advertising trackers. We count visits to our marketing site, without cookies, and run no analytics in the application. Delete means deleted.',
    },
    {
      kind: 'h2',
      id: 'roles',
      text: 'Two kinds of data: yours and your organization’s',
    },
    {
      kind: 'p',
      text: 'It helps to separate two roles, because your rights differ between them.',
    },
    {
      kind: 'list',
      items: [
        '**Data we control.** Your account details, billing information, support conversations and website interactions. For this data, we decide how it is handled, and this policy is the full story.',
        '**Data your organization controls.** Everything inside a workspace: the constituents, voters, donors and volunteers your organization stores, plus notes, donations, form submissions and synced email. Here the organization is the data controller and we are its service provider; we process this data only on the organization’s instructions and never for our own purposes.',
      ],
    },
    {
      kind: 'p',
      text: 'If you are in an organization’s list rather than a pplCRM account holder, the section “If you are in one of our customers’ lists” below is written for you.',
    },
    {
      kind: 'h2',
      id: 'account-data',
      text: 'What we collect about account holders',
    },
    {
      kind: 'list',
      items: [
        '**Identity and sign-in.** Your name, email address and password. Passwords are stored only as an argon2id hash; nobody at pplCRM can see them. If you enable passkeys or two-factor codes, we store the public credential or a hashed one-time code, never a usable secret.',
        '**Session security data.** The IP address and browser signature of your active sessions. We keep these so we can show you where you are signed in and challenge sign-ins from a new device or location.',
        '**Billing.** Paid plans are billed through Stripe. Stripe collects your card details and billing address directly; card numbers never touch our servers. We keep your plan, invoices and billing contact.',
        '**Phone number.** Only if you provide one, for example to verify sending. Every workspace verifies a mobile number once before its first newsletter. Verification codes are sent by SMS and stored hashed.',
        '**Support.** Emails you send to hello@pplcrm.com, so we can answer them and improve the product.',
      ],
    },
    {
      kind: 'h2',
      id: 'workspace-data',
      text: 'Data your organization stores in its workspace',
    },
    {
      kind: 'p',
      text: 'A workspace can hold contact details for people, households and companies, notes and tags, casework, donation history, event RSVPs, volunteer availability, and campaign facts such as support level and voting status. Some of this is politically sensitive personal information; we treat the entire workspace with the same care regardless of category.',
    },
    {
      kind: 'list',
      items: [
        '**Addresses and maps.** Household addresses can be geocoded so they appear on maps and turfs. We first look the address up in public address files on our own servers. If it is not there, we send the street address to the Google Maps Geocoding API. Either way, we store the resulting coordinates. When someone types into an address box that suggests addresses, the text typed there is sent to Google to get the suggestions.',
        '**Company lookups.** On the Movement plan, and in demo workspaces, we send a company’s name to the Google Places API to fill in its blank website, phone number, description and industry. This happens while someone adds a company, when they ask for a lookup or open a company page that has not been looked up yet, and once a day for companies that have not been looked up yet. Only the company’s name is sent, never the people linked to it. The answer is stored with the company.',
        '**Volunteer locations during canvassing.** While a volunteer walks a turf with the Canvass Companion, the app reports their position to their organization about once a minute, behind a banner on their phone that says so for the whole shift. Positions are visible only to the organization’s admins — never to other volunteers — and are deleted at midnight; only the day’s totals survive (when the shift ran, doors knocked, distance walked). An organization can restrict this to turf-level presence with no coordinates at all, and a volunteer who declines the browser’s location permission can still canvass.',
        '**Synced mailboxes.** If a workspace admin connects Gmail or Microsoft 365, we sync email content into the workspace so conversations sit next to the people they belong to. We take as little as does the job: syncing starts from **the last 48 hours** — we do not import your mail archive — and attachments are not copied to our servers unless someone opens them, apart from small inline images. Attachments on messages your provider marked as spam are never copied at all. The OAuth tokens for these connections are encrypted at rest with AES-256-GCM, and you can disconnect at any time. Our use of data received from Google APIs adheres to the Google API Services User Data Policy, including its Limited Use requirements.',
        '**Newsletter engagement.** When an organization sends a newsletter, delivery and engagement events (bounces, unsubscribes, opens and clicks) are recorded so the sender can respect them. We also keep the list of addresses each newsletter was sent to, so that a follow-up goes only to people who received the original.',
        '**Uploaded files.** Imports and attachments are stored in Canada with the rest of your workspace data. Other uploads are private to the workspace. The exception is an image uploaded into a newsletter or automation email: recipients’ email programs load it without signing in, so anyone with its address can open it. The address is long and random and is not listed anywhere. Camera and location details are removed from the image before it is uploaded.',
        '**Visits to our marketing site.** On pplcrm.com we use Cloudflare Web Analytics to see which pages people visit and how fast they load. It records the page, the site that linked to it, the country, and the type of browser, operating system and device. It sets no cookies, stores nothing in your browser, leaves out the part of a page address after a question mark, and does not follow people from one website to another. Cloudflare may process this information outside Canada. We see totals, not individual visitors.',
      ],
    },
    {
      kind: 'h2',
      id: 'public-pages',
      text: 'Public forms, donations, events, volunteer links and giving pages',
    },
    {
      kind: 'p',
      text: 'Organizations can publish signup forms, donation pages, event pages and volunteer links. Anything you submit on those pages goes into that organization’s workspace, and the organization is responsible for how it is used. Donation payments are processed by Stripe (see the subprocessor list below); we receive the donation record, never your full card details. Volunteers using a companion link verify with a one-time code sent to the email or mobile number the organization has on file; codes and device sessions are stored hashed and expire automatically. An organization can also publish a join code (usually as a QR code at an event). If you scan one and give your name and a contact, we create or match a record for you in that organization\u2019s workspace and send you a one-time code; a person at the organization must still approve you before you can see anything, and they can revoke that at any time.',
    },
    {
      kind: 'p',
      text: 'Donation pages and our page for creating a workspace can run a security check from Cloudflare, called Turnstile, that tells people from automated programs. When it runs, Cloudflare receives the visitor’s IP address and technical details of the browser and connection, and may process them outside Canada. We do not send Cloudflare the answers typed into the form. Cloudflare also uses these technical details to improve its bot detection; its Turnstile privacy addendum (cloudflare.com/turnstile-privacy-policy) explains this. We do not store the result code the check produces. Organizations’ other public forms do not run this check.',
    },
    {
      kind: 'p',
      text: 'Donors can be sent a personal giving-page link. That page shows only that donor’s own information — their gifts, receipts, monthly pledge, mailing address and email preferences — and lets them manage it themselves. The link token is stored hashed, expires automatically, and can be revoked by the organization at any time; card changes happen on Stripe’s own pages, never ours. The page sets no cookies. A donor can also request their link by email; that request page answers the same way whether or not the address matches anyone on file, so it cannot be used to learn who has donated to an organization.',
    },
    {
      kind: 'h2',
      id: 'how-we-use',
      text: 'How we use personal information',
    },
    {
      kind: 'list',
      items: [
        'To run the service: signing you in, storing and displaying your workspace, sending the emails and SMS messages you ask it to send.',
        'To bill you and send you invoices, receipts and important account notices.',
        'To keep the platform safe: rate limiting, new-device challenges, and the sending guards that pause senders whose mail bounces or draws complaints.',
        'To answer support requests, using the minimum data needed to help.',
        'To comply with the law when we genuinely must, and we will tell you when the law allows it.',
      ],
    },
    {
      kind: 'h2',
      id: 'what-we-never-do',
      text: 'What we never do',
    },
    {
      kind: 'list',
      items: [
        'We never sell, share, rent or trade personal information, yours or your organization’s. To anyone.',
        'We never use workspace data for advertising, profiling, or building products for other customers, and we do not use it to train machine-learning models.',
        'We run no advertising pixels or fingerprinting scripts on the website or in the product. The only third-party analytics is the visit count on the marketing site described above; there is none in the application, the volunteer apps, or the pages organizations publish through us. The security check on donation pages reads technical details of the browser to stop automated programs, not to track or advertise.',
        'We never read workspace content out of curiosity. Access by our team is limited to what a specific support request or safety issue requires.',
      ],
    },
    {
      kind: 'h2',
      id: 'subprocessors',
      text: 'Service providers we rely on',
    },
    {
      kind: 'p',
      text: 'We use a small set of infrastructure providers, each for one job. They receive only what that job requires and may not use it for anything else.',
    },
    {
      kind: 'list',
      items: [
        '**Microsoft Azure.** Hosts the application, database and file storage in Canada.',
        '**Cloudflare.** Serves the marketing site and counts visits to it, serves the public form, donation and companion pages at the network edge, runs the availability probe that checks our servers from outside, and provides the security check (Turnstile) on donation pages and on the page for creating a workspace.',
        '**Stripe.** Subscription billing, tax calculation, and card donation processing. Stripe stores payment and donor data in the United States.',
        '**Postmark.** Delivers transactional email such as verification links, security codes and account notices.',
        '**SendGrid.** Delivers newsletters and automation emails from your organization’s own verified domain and reports delivery and engagement events.',
        '**Twilio.** Sends SMS one-time codes for volunteer verification and sending verification, and outage alerts to our own on-call staff.',
        '**Anthropic.** Powers the newsletter deliverability check’s AI content review. It receives only the draft being checked (subject, body text and link list) when a check runs — never your contact lists — and under our agreement the content is not used to train models.',
        '**Sentry.** Collects error reports from our backend servers when something breaks, so we can fix it. Reports contain the technical failure details (the error, where in our code it happened, which background job or request type failed) with sign-in cookies, credentials and request bodies stripped before sending — never your contact lists or workspace records. Sentry stores these reports in the United States. Nothing from Sentry runs in your browser.',
        '**Google Maps and Google Places.** Geocodes household addresses that are not in the address files on our servers, suggests addresses as they are typed, renders maps and looks up companies by name. Google receives the household address, the text typed into an address box, or the company name.',
        '**Google and Microsoft.** Mailbox sync, only for workspaces that connect them.',
        '**Zapier.** Only if your organization creates an integration; data flows are defined by the workflows you build.',
      ],
    },
    {
      kind: 'h2',
      id: 'residency',
      text: 'Where your data lives',
    },
    {
      kind: 'p',
      text: 'Workspaces are hosted in Canada, and your workspace data stays in Canada for processing and backups. Signup asks whether you require a specific region (Canada, the United States or the European Union), and defaults to no requirement; choosing a region is part of the Movement plan. Only Canada is in operation today, so every workspace — including one that asked for another region — is created in Canada, and the request is recorded for if and when that region opens. Five exceptions apply: card payments processed by Stripe are stored by Stripe in the United States, email or SMS necessarily travels to wherever the recipient is, newsletter drafts sent to the AI deliverability review are processed by Anthropic in the United States, household addresses and company names looked up with Google Maps or Google Places are sent to Google, which may process them outside Canada, and technical error reports from our backend (with credentials and workspace content stripped) are stored by Sentry in the United States.',
    },
    {
      kind: 'h2',
      id: 'retention',
      text: 'Retention and deletion',
    },
    {
      kind: 'p',
      text: 'We keep personal information only while it does its job, and the product enforces its own deadlines.',
    },
    {
      kind: 'list',
      items: [
        '**Records you delete** are removed from the live database immediately. Automated backups expire within 7 days, at which point deleted data is gone from those too.',
        '**Workspace deletion** can be scheduled by the workspace owner. After a 30-day grace window (cancelable at any time), every record in the workspace is permanently deleted, and we confirm by email when it is done.',
        "**Login deletion** (deleting an individual user account) permanently removes the person's email address, name, password and sign-in credentials after the same 30-day cancelable window. Work they contributed inside a workspace (records, notes, activity history) belongs to that organization and stays in its workspace, attributed to “Deleted user”.",
        '**Activity logs** are kept for 90 days, then pruned automatically.',
        '**Synced mail you archive or move** out of a synced folder in your own mail client is hidden from the CRM but kept, so any comments, assignment or triage status your team added to it survive. If nobody ever commented on it, assigned it, starred it or closed it, the copy is deleted 90 days later.',
        '**Synced mail after a move to a plan without the shared inbox.** The shared inbox is part of the Movement plan. When a workspace moves to the Grassroots or Free plan, mailbox sync stops and its synced email is kept for 30 days, then permanently deleted along with the mailbox connection. Upgrading within those 30 days restores the inbox intact; the originals always remain in your own Gmail or Microsoft mailbox.',
        '**Export files** are downloadable for 30 days, then removed. **Import source files** are kept for 90 days so you can audit an import, then removed.',
        '**Newsletter images** that have been sent in any email, including a test email, are kept for as long as the workspace exists, because emails already delivered still show them. An uploaded image that was never sent and is not used in any newsletter, template or automation is deleted 30 days after it was uploaded. All of them are permanently deleted with the workspace.',
        '**Who received a newsletter.** The addresses a newsletter was sent to, and whether each one opened, clicked or bounced, are kept for as long as the newsletter is kept, even after the person’s own record is deleted. They are permanently deleted with the newsletter or the workspace.',
        '**Donation receipts and giving statements** (the PDF documents) are kept for as long as the workspace exists — receipt rules require even cancelled receipts to be retained — and count toward the workspace storage quota. They are permanently deleted with the workspace.',
        '**Sessions** expire after 24 hours, or 30 days if you chose “remember me”. Volunteer device sessions expire after 30 days.',
        '**Turf copies on volunteers’ phones.** While a volunteer canvasses or delivers, their phone’s browser stores one copy of the open turf, with names, addresses and door history, so the app works with no signal. The app deletes it when the shift ends or access is refused. It does not open a copy that is 24 hours old, and deletes it then or the next time the app is opened. Results that have not been sent stay on the phone until they are sent or the volunteer discards them.',
        '**Donor giving-page links** expire 365 days after they are sent and are stored hashed. An organization can revoke a donor’s links at any time; expired and revoked link records are purged 90 days later.',
        '**Suppression records** (unsubscribes, bounces, complaints) are kept while a workspace is active, because keeping them is what honors the opt-out. This includes the email address of a person who unsubscribed, also after their contact record is deleted, so that they are not emailed again if the organization imports them later.',
        '**Billing records** are kept as long as tax and accounting law requires.',
      ],
    },
    {
      kind: 'h2',
      id: 'security',
      text: 'How we protect it',
    },
    {
      kind: 'p',
      text: 'Encryption in transit everywhere, encrypted OAuth secrets at rest, hashed tokens, workspace isolation enforced by automated checks on every build, signature-verified webhooks, and least-privilege access for field volunteers. The full, honest detail (including what we do not claim) is on the [security page](/security).',
    },
    {
      kind: 'h2',
      id: 'cookies',
      text: 'Cookies',
    },
    {
      kind: 'p',
      text: 'We use exactly four cookies, all ours, none used for tracking.',
    },
    {
      kind: 'list',
      items: [
        '**pc_refresh.** Keeps you signed in to the app. HttpOnly and secure, so scripts cannot read it.',
        '**pc_signed_in.** A yes/no flag that lets this website show “Dashboard” instead of “Log in” when you already have a session. It contains no personal data.',
        '**pc_oauth_google** and **pc_oauth_ms.** Set only while you connect a Gmail or Microsoft mailbox. Each holds a random value that confirms the sign-in at Google or Microsoft was started in your browser. HttpOnly, removed when the connection finishes, and gone after 10 minutes at most.',
      ],
    },
    {
      kind: 'p',
      text: 'We set no advertising cookies, no analytics cookies, and no third-party cookies. That is the whole list. The security check on donation pages runs in a frame served by Cloudflare. We do not use its option that stores a Cloudflare cookie for our pages. Cloudflare’s own cookie policy covers anything stored by its frame.',
    },
    {
      kind: 'h2',
      id: 'rights',
      text: 'Your rights',
    },
    {
      kind: 'p',
      text: 'Wherever you are, we extend the same rights: access the personal information we hold about you, correct it, receive a portable copy, and have it deleted. Account holders can exercise most of these directly in the product (export lives in settings; deletion is described above). For anything else, email hello@pplcrm.com and we will respond within 30 days. We comply with PIPEDA and applicable provincial privacy law in Canada, and with the GDPR and UK GDPR for workspaces and visitors in those regions. If you are unsatisfied with our answer, you can complain to your privacy regulator; in Canada that is the Office of the Privacy Commissioner.',
    },
    {
      kind: 'h2',
      id: 'in-someones-list',
      text: 'If you are in one of our customers’ lists',
    },
    {
      kind: 'p',
      text: 'If a constituency office, campaign, non-profit or church that uses pplCRM holds your information, that organization decides why and how it is used, and your request is theirs to answer: contact them directly to access, correct or delete your record, or to opt out of contact. Every newsletter sent through pplCRM carries the sender’s name, postal address and a working unsubscribe link. Using it stops all newsletters and automated emails of that organization, and only you can subscribe again. If you contact us instead, we will forward your request to the organization and help them fulfill it.',
    },
    {
      kind: 'h2',
      id: 'children',
      text: 'Children',
    },
    {
      kind: 'p',
      text: 'pplCRM is a tool for organizations and is not directed at children. You must be the age of majority where you live to create an account. We do not knowingly collect personal information from children for our own purposes; organizations are responsible for the lawfulness of the records they store.',
    },
    {
      kind: 'h2',
      id: 'changes',
      text: 'Changes to this policy',
    },
    {
      kind: 'p',
      text: 'When this policy changes materially, we will email workspace admins and update the date at the top before the change takes effect. We will never weaken the commitments in “What we never do” quietly; a change to those would be announced prominently and in advance.',
    },
    {
      kind: 'h2',
      id: 'contact',
      text: 'Contact',
    },
    {
      kind: 'p',
      text: 'Privacy questions, requests and complaints all go to hello@pplcrm.com. A human reads every one.',
    },
  ],
};
