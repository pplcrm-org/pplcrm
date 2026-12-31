import { INBOX_PURGE_DELAY_DAYS, PLANS_BY_KEY, PREFLIGHT_BLOCK, subscriberCapForQuantity } from '@common';
import type { LegalDoc } from './legal-types';

// Check these mechanisms and retention periods against the website claims registry when editing.
export const SECURITY_DOC: LegalDoc = {
  eyebrow: 'Trust',
  title: 'Security',
  intro:
    'Your workspace database and backups are hosted in Canada. You decide who can sign in, what staff can change and which assignments volunteers can access.',
  updated: 'December 30, 2026',
  blocks: [
    {
      kind: 'h2',
      id: 'approach',
      text: 'Protecting sensitive records',
    },
    {
      kind: 'p',
      text: 'Give each staff member their own login, assign the access they need and require two-factor authentication. Review active accounts when staff change. For volunteers who only need field assignments, use companion access instead of a staff login.',
    },
    {
      kind: 'h2',
      id: 'isolation',
      text: 'Workspace isolation',
    },
    {
      kind: 'list',
      items: [
        'The application scopes access to workspace records by organization. An automated code check flags missing workspace filters in supported query patterns. Some operations, such as identifying a session from a token, need to find the workspace before they can apply a filter. PostgreSQL row-level security adds a second check on protected tables.',
        'Public identifiers for people are non-sequential, which makes guessing neighbouring records harder.',
        'Owners and administrators can access all campaigns in their workspace. Keep constituency casework and partisan campaign records in separate workspaces, with separate access reviews.',
      ],
    },
    {
      kind: 'h2',
      id: 'accounts',
      text: 'Account security',
    },
    {
      kind: 'list',
      items: [
        '**Passwords** are hashed with Argon2id using 64 MiB of memory. At signup, pplCRM checks proposed passwords against known breaches using a hash prefix. The lookup sends only the first five characters of the hash. If the breach service is unavailable, signup can continue.',
        '**Passkeys** use WebAuthn for phishing-resistant sign-in. Resetting your password ends every session and removes the passkeys saved on your account.',
        '**Protected changes.** pplCRM asks for your password or a passkey again before it changes your sign-in email, turns off two-factor authentication on your account, turns off the workspace two-factor requirement, adds a passkey or schedules a workspace for deletion.',
        '**Two-factor authentication** can require a short-lived code on a new device or from a new location. Administrators can require two-factor authentication across the workspace.',
        '**Sessions** use a short-lived access token and a refresh token in a Secure, HttpOnly cookie. Page scripts cannot read that cookie. The server stores SHA-256 hashes of session and refresh tokens. Sessions last up to 24 hours, or 30 days with “remember me”. Inactivity for 14 days also ends a session. You can review and revoke active sessions.',
        '**Token rotation.** Refreshing a session issues a new token without extending the original expiry. The previous refresh token remains valid for 60 seconds so simultaneous requests from different tabs can finish.',
        '**Sign-in limits** restrict repeated attempts. Codes expire and have a retry limit. When an email address has no matching account, the server still performs a password hash check to reduce differences in response time.',
      ],
    },
    {
      kind: 'h2',
      id: 'encryption',
      text: 'Encryption',
    },
    {
      kind: 'list',
      items: [
        'HTTPS protects traffic in transit. The backend sets HTTP Strict Transport Security and a Content Security Policy that blocks other sites from framing its pages.',
        'Azure provides encryption at rest for the workspace database. Production database connections use TLS.',
        'OAuth tokens for connected Gmail and Microsoft 365 mailboxes use AES-256-GCM encryption with a key held outside the database.',
      ],
    },
    {
      kind: 'h2',
      id: 'field-access',
      text: 'Field and volunteer access',
    },
    {
      kind: 'p',
      text: 'Volunteers verify a contact method on file using a code valid for ten minutes and up to five attempts. An organizer must approve access. Companion device sessions are stored as hashes on the server and expire after 30 days. Organizers can revoke sessions and assignment links.',
    },
    {
      kind: 'p',
      text: 'A turf or delivery outing can show names, addresses and door history. The door list excludes email addresses, phone numbers and donation history. By default, approved canvassers can choose other turfs within eligible campaigns. An unassigned volunteer who did not join through a campaign’s link may see choices across all active campaigns in the workspace. When a campaign is archived, volunteers who joined through its link or worked only on its turfs lose access until staff assign them to an active campaign or they open an active campaign’s link. You can restrict this access by workspace or volunteer. Individual settings take precedence over workspace defaults.',
    },
    {
      kind: 'p',
      text: 'So that volunteers can work with no signal, the companion app stores one copy of the open turf or delivery outing in the phone’s browser, including names, addresses and door history. The app deletes the copy when the volunteer ends the shift or when the server refuses access. It does not open a copy that is 24 hours old, and deletes it then or the next time the app is opened. Unsent results are stored separately and stay on the phone until they are sent or the volunteer discards them. Protect devices with a screen lock. If a phone goes missing, revoke access promptly. Revocation takes effect on the phone when it next connects.',
    },
    {
      kind: 'p',
      text: 'In sign-up sheet mode a volunteer’s tablet shows one published form to members of the public at a stall. Each entry is stored in the tablet’s browser, not encrypted, until pplCRM confirms it has received it. The tablet then deletes its copy. The volunteer’s screen is behind a 4-digit PIN chosen on the tablet and shows only how many entries are waiting, not what they contain. The PIN keeps a passer-by out of the rest of the app. It does not protect stored entries from someone who has the unlocked tablet and technical knowledge, so keep the tablet with you until it has uploaded. If a link is turned off or a volunteer’s access ends, the tablet keeps any entry pplCRM no longer accepts and tells the volunteer how many it holds.',
    },
    {
      kind: 'p',
      text: 'Canvassers can decline browser location permission and still record results. When the app shares location, a banner stays visible during the shift. End the shift to stop sharing. Before clearing browser storage, check for unsent results, including any the server could not accept.',
    },
    {
      kind: 'p',
      text: 'Staff approval links sent by text cover one volunteer and expire after a decision or 72 hours. Organizer links for QR signups apply to people joining through that code and expire after 12 hours or when the code rotates. The server stores hashes of both links.',
    },
    {
      kind: 'h2',
      id: 'payments',
      text: 'Payments',
    },
    {
      kind: 'p',
      text: 'Stripe processes subscriptions and card donations. We store donation records while Stripe handles card details. A personal giving link shows one donor’s giving history. The server stores a hash of the link, which expires after 365 days and can be revoked earlier. Donors update payment details on Stripe’s hosted pages. Anyone with the link can open the donor page until it expires or is revoked. If a link was forwarded by mistake, ask the organization to revoke it.',
    },
    {
      kind: 'p',
      text: 'Public donation forms accept gifts from 5.00 to 10,000.00 in the organization’s currency and can start at most 30 payments per hour for each workspace. They can also require Cloudflare’s Turnstile check, which tells people from automated programs. If Cloudflare cannot be reached, a donation goes ahead without that check and the other limits still apply. Donations sent by an organization’s own server with its API key skip the check. Creating a workspace can require the same check.',
    },
    {
      kind: 'h2',
      id: 'webhooks-integrations',
      text: 'Integrations and webhooks',
    },
    {
      kind: 'list',
      items: [
        'For incoming events, pplCRM checks Stripe signatures, SendGrid ECDSA signatures and a shared Postmark token. The Postmark check uses a timing-safe comparison.',
        `You authorize mailbox sync through OAuth and can disconnect a mailbox. After a downgrade to a plan without the shared inbox, sync stops and the CRM schedules synced mail for deletion after ${INBOX_PURGE_DELAY_DAYS} days.`,
        'Each workspace can have two integration API keys, so you can replace a key before revoking it. Each key is shown once and stored as a SHA-256 hash. The next request checks whether the key is still valid. API access requires Grassroots or above. After a downgrade to Free, stored keys stop working.',
      ],
    },
    {
      kind: 'h2',
      id: 'sending',
      text: 'Newsletter safeguards',
    },
    {
      kind: 'list',
      items: [
        '**Sender verification.** Before sending, verify a mobile number by SMS, add a postal address and use an authenticated sending domain. For your own domain, follow the SPF and DKIM instructions. These checks cannot guarantee inbox placement. Receiving systems may also consider the reputation of shared mail infrastructure.',
        `**Draft review.** A pre-send check scores content from 0 to 100 and blocks scores below ${PREFLIGHT_BLOCK}. On any plan, the AI review can send Anthropic the subject, up to 8,000 characters of body text and linked domains. The review does not require the recipient list. Avoid putting sensitive information in drafts.`,
        '**External checks.** If AI review is unavailable, automated content rules still apply. Running the manual deliverability check also sends the subject and HTML to Postmark for spam analysis.',
        `**Sending limits.** A new Free workspace can send up to 100 emails per 24 hours for its first seven days. Above ${subscriberCapForQuantity('free', 1).toLocaleString('en-US')} email subscribers, Free workspaces must reduce the count or upgrade before sending newsletters.`,
        `**Monthly allowances.** The limit is the subscriber cap for your bracket multiplied by ${PLANS_BY_KEY.free.pricing?.emailsPerSubscriber} on Free, ${PLANS_BY_KEY.grassroots.pricing?.emailsPerSubscriber} on Grassroots or ${PLANS_BY_KEY.movement.pricing?.emailsPerSubscriber} on Movement. Automated emails count towards the same allowance. Hourly limits also apply.`,
        '**Bounces and complaints.** With at least 20 recipients, hard bounces above 5% trigger a sending pause and spam complaints above 1% trigger suspension. Checks apply per newsletter and over seven days for automation emails. Sending also checks unsubscribes, suppressed addresses and do-not-contact preferences.',
      ],
    },
    {
      kind: 'h2',
      id: 'infrastructure',
      text: 'Hosting, backups and deletion',
    },
    {
      kind: 'list',
      items: [
        'Azure Canada Central is the only active workspace region. US and EU requests are recorded. Cloudflare serves the website and public pages. Some providers process information outside Canada, including Stripe, Anthropic and Sentry. The [privacy policy](/privacy) lists our service providers.',
        'Azure retains automated database backups for seven days. The current configuration uses a single region with geo-redundant backup disabled.',
        'Authorized staff can export supported records to CSV. Export files are scheduled for cleanup after 30 days and processed import files after 90 days.',
        'Uploaded files are private to the workspace: downloading one needs a signed-in session or a link that expires within a day. Images uploaded into newsletters are the exception: they are served without sign-in at a long random address so that recipients can see them, only as JPEG, PNG or GIF, with camera and location details removed.',
        'You can cancel scheduled workspace deletion during a 30-day grace period. The deletion job then removes workspace records from the live database. Older backups expire on their own schedule.',
      ],
    },
    {
      kind: 'h2',
      id: 'monitoring',
      text: 'Audit trails and monitoring',
    },
    {
      kind: 'p',
      text: 'The workspace activity log records actions such as edits and exports, along with the actor and time. You can export the log, which covers 90 days. A failed mailbox sync can provide a support code to help us locate the server event.',
    },
    {
      kind: 'p',
      text: 'External probes check the API and background worker every few minutes and alert us to sustained outages. Probes run outside Azure and check the API separately from the worker, so a stalled background job processor can trigger an alert even when the application is reachable. The backend excludes cookies, request bodies and authorization headers from Sentry error reports.',
    },
    {
      kind: 'h2',
      id: 'honesty',
      text: 'Security reviews',
    },
    {
      kind: 'p',
      text: 'We do not hold a SOC 2 report or ISO 27001 certification. For a procurement questionnaire, contact hello@pplcrm.com. See [data ownership](/data-ownership) for details about access and export.',
    },
    {
      kind: 'h2',
      id: 'disclosure',
      text: 'Reporting a vulnerability',
    },
    {
      kind: 'p',
      text: 'If you believe you have found a security issue, email hello@pplcrm.com with “Security” in the subject line and we will respond within 3 business days. Please give us reasonable time to fix the issue before disclosing it publicly, do not access data that is not yours, and do not degrade the service while testing. We will not take legal action against good-faith research that follows these rules, and we credit reporters who want credit once a fix ships.',
    },
  ],
};
