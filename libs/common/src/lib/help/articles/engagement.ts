import type { HelpArticle } from '../help-types';

export const ENGAGEMENT_ARTICLES: HelpArticle[] = [
  {
    id: 'donations',
    category: 'engagement',
    title: 'Donations, pledges, and fundraising pages',
    summary: 'Record donations, track unpaid pledges and create a fundraising page.',
    keywords: [
      'donation',
      'gift',
      'pledge',
      'fundraising',
      'donate page',
      'giving',
      'contribution',
      'donor',
      'record donation',
      'receipt',
      'cash',
      'check',
      'stripe',
      'processor',
      'residency',
      'paused',
      'minimum',
      'maximum',
      'security check',
      'turnstile',
    ],
    related: ['donation-receipts', 'person-profile', 'forms', 'export', 'grid-basics'],
    blocks: [
      { kind: 'h2', id: 'donations', text: 'Donations: money received' },
      {
        kind: 'p',
        text: 'The [Donations](/donations) grid is the ledger of received gifts. Each donation belongs to a person, so a donor’s full giving history is always one click away on their profile’s **Donations** tab. The list works like the other grids — search finds donors by name or email, columns filter and sort, and long ledgers page instead of loading every gift at once — but rows are read-only: donation amounts and receipts have legal weight, so open a gift to change anything about it. See [Working in grids](/help/grid-basics).',
      },
      {
        kind: 'p',
        text: 'Four tabs sit at the top. **All** is the whole ledger, led by the total you have raised to date — every gift, including the monthly installments (they carry a **Monthly** chip). **One-time** narrows it to single gifts, so the month-over-month numbers are not moved by recurring money. **Monthly pledges** is the recurring commitments themselves, and **Receipts & statements** is where receipts and year-end documents live.',
      },
      {
        kind: 'p',
        text: 'Most gifts arrive on their own through a fundraising page. For cash, a check, or a bank transfer collected offline, click **Record donation** at the top of the Donations page: pick the donor, enter the amount and their mailing address (no gift is recorded without one — receipts must print it), and choose a method (Card, Check, Cash, or Bank transfer). Official receipts are covered in [Donation receipts and giving statements](/help/donation-receipts): configure the regime in Workspace settings → Donations, then issue receipts by hand or turn on auto-issue. There is no upper limit on a gift you record yourself. For an amount above **10,000.00**, pplCRM shows the amount and asks you to confirm it before saving.',
      },
      {
        kind: 'p',
        text: 'If a card gift is later refunded in full or charged back through Stripe, the donation updates itself. It shows as **refunded** or **disputed** and stops counting toward the donor’s giving totals and contribution limits, so your reports stay honest without any manual cleanup. Any receipt covering the gift is cancelled at the same moment — a reversed gift never keeps a live receipt. A chargeback you later win flips the gift back to succeeded automatically; its receipt stays cancelled until you reissue it (receipt numbers are never silently reused).',
      },
      {
        kind: 'p',
        text: 'If a donor wants most of a gift back, refund the entire gift and ask them to make a new, smaller donation. For a smaller refund, refund only that part: Stripe keeps its processing fee on the first gift and charges another on a new donation, so a full refund usually costs your organization more. If only part of a gift is refunded, the gift stays in the list and counts for the **amount kept** in totals, contribution limits and reports. The refunded part is shown beside it. Its receipt states the old amount, so it is cancelled and the gift is marked **Reissue required**. An administrator opens the gift and presses **Reissue** to send the donor a receipt for the amount kept. To find these gifts, filter the **Receipt** column by **Reissue required**.',
      },
      { kind: 'h2', id: 'processor', text: 'Set up Stripe' },
      {
        kind: 'p',
        text: 'Online donations require Grassroots or Movement. Connect Stripe in [Workspace → Donations](/workspace/donations) to accept one-time or monthly gifts.',
      },
      {
        kind: 'p',
        text: 'Click **Connect with Stripe** and choose your organization’s country. Follow Stripe’s verification steps. Stripe charges gifts to your connected account. The standard pplCRM platform fee is **1%** of each card donation, plus Stripe’s processing fees. On a full refund, pplCRM requests a refund of the platform fee. On a partial refund, the fee is not returned. Stripe keeps its processing fee on any refund.',
      },
      {
        kind: 'p',
        text: 'Select **Open Stripe dashboard** to manage payouts, refunds and disputes.',
      },
      {
        kind: 'p',
        text: '**Remove connection** disconnects Stripe. It is not available while donors have monthly gifts that Stripe can still charge, including gifts whose last payment failed. The page shows how many there are. Cancel them under [Monthly pledges](/donations/pledges) first.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Donations are paused until you confirm residency',
        text: 'A new organization cannot accept donations until you confirm your residency restrictions under [Workspace → Donations](/workspace/donations). Press **Confirm residency settings** on that card once and the pause lifts, whether you restrict donors to certain places or allow everyone. Saving the rest of the page does not lift it — confirming residency is its own deliberate act.',
      },
      {
        kind: 'p',
        text: 'If you do restrict where donors may live, the provinces or states you pick apply only to donors from the country they belong to. Allowing Canada and Ontario alongside the United Kingdom accepts every UK donor, because no UK regions were named — it does not refuse them for living outside Ontario. Contribution-limit windows and the Stripe connection itself are administrator or owner settings; editors can record and view gifts but cannot change them.',
      },
      {
        kind: 'p',
        text: 'When you record an offline gift by hand, the **Gift date** field is the day the money arrived, not the day you typed it in. A cheque dropped off on December 31st and entered in January is still a December gift, so it lands in the right tax year on the receipt. Future dates are refused. The gift also joins the campaign you are currently working in, so keep an eye on the campaign switcher before recording one.',
      },
      { kind: 'h2', id: 'pledges', text: 'Pledges: money promised' },
      {
        kind: 'p',
        text: 'Pledges live in their own view beside donations. Keeping promised and received money separate keeps reports honest, and gives you a follow-up queue of pledges yet to convert.',
      },
      { kind: 'h2', id: 'donor-portal', text: 'The giving portal: donors help themselves' },
      {
        kind: 'p',
        text: 'Every donor can be given a personal giving page. On it they see their own giving history and nothing else: their gifts, their receipt PDFs, the monthly pledge behind their card, their mailing address, and their newsletter preferences. From that one page a donor can download any receipt, update the card behind a monthly gift, change its amount, cancel it, fix their mailing address, unsubscribe or resubscribe, raise a hand to volunteer, or ask for a yard sign.',
      },
      {
        kind: 'p',
        text: 'The link travels three ways. Every receipt and acknowledgement email now carries it automatically. You can send one by hand from the **Giving** band on the person’s record under [People](/people) — the band appears for anyone with recorded giving and also shows their totals at a glance; for a person with no giving yet, the same panel sits on their Donations tab instead. The panel also offers **Copy link**, which is the way in when the donor has no email on file or your workspace still holds demo data (demo workspaces never email real contacts). And donors themselves can request one: the public request page asks only for an email address and answers the same way whether or not it matches anyone, so nobody can use it to learn who has donated.',
      },
      {
        kind: 'p',
        text: 'Links expire on their own after a year, and sending a new one never breaks the old one — the link in last month’s receipt email keeps working. **Revoke link** on the same panel stops every live link for that donor at once. When a donor cancels their monthly pledge from the portal, administrators are told by bell and email; the toggle for that notice lives in personal settings under “Donor cancelled a monthly pledge”.',
      },
      {
        kind: 'p',
        text: 'When a monthly gift is changed on a giving page, pplCRM emails the donor what changed: the old and new amount, a new card, or the cancellation. The email asks the donor to contact your organization if they did not make the change. It shows the contact email and phone number from [Workspace → Organization](/workspace), so keep those up to date.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Addresses feed tax receipts',
        text: 'The year-end run can only issue an official tax receipt to a donor with a mailing address on file. The portal asks donors to keep their own address current, which quietly turns year-end summaries into real tax receipts without any data entry on your side.',
      },
      { kind: 'h2', id: 'pages', text: 'Fundraising pages: money online' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Forms](/forms), click **New form**, then **Create a fundraising form**',
            detail: 'Build the giving page: your appeal, your branding.',
          },
          { title: 'Share the link', detail: 'The page stands on its own for email, social, or QR codes.' },
          {
            title: 'Watch gifts arrive',
            detail: 'Donations made through the page land in the CRM attached to the right people. No retyping.',
          },
        ],
      },
      { kind: 'h2', id: 'online-limits', text: 'Limits on online gifts' },
      {
        kind: 'list',
        items: [
          'An online gift, one-time or monthly, must be between **5.00 and 10,000.00** in your workspace’s currency. The same limits apply when a donor changes a monthly amount on their giving page. Gifts you enter with **Record donation** are not held to these limits.',
          'Your donation pages together can start at most **30 payments per hour**. After that, a donor is told that nothing was charged and to try again later.',
          'Your own contribution limit and residency rules still apply, so a gift inside these limits can still be refused.',
        ],
      },
      { kind: 'h2', id: 'security-check', text: 'The security check on donation pages' },
      {
        kind: 'p',
        text: 'A donation page can show a security check from Cloudflare, called Turnstile, that tells people from automated programs. Most donors do nothing or tick one box. Signup, RSVP and other forms do not show it.',
      },
      {
        kind: 'list',
        items: [
          'If you pasted a donation form’s HTML into your own website, it keeps working. After the donor presses the button, a page on our site runs the check and then continues to payment.',
          'If a donor says the check will not load, ask them to turn off any ad or script blocker for the page and reload it, or to use another browser. The check needs JavaScript.',
          'Donations your own server submits with a workspace API key skip the check. A script that submits without a key is refused while the check is on.',
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Thank fast',
        text: 'Gratitude is a retention strategy. Pair a page with an automation that thanks donors the moment a gift lands. See [Automations](/help/automations).',
      },
    ],
  },
  {
    id: 'donation-receipts',
    category: 'engagement',
    title: 'Donation receipts and giving statements',
    summary: 'Donors get an email when they give. You can issue official tax receipts at year end or on request.',
    keywords: [
      'receipt',
      'acknowledgement',
      'thank you',
      'official receipt',
      'tax receipt',
      'giving statement',
      'year-end',
      'CRA',
      'charity',
      'political contribution',
      'registered agent',
      'cancel receipt',
      'reissue',
      'signature',
      'statement',
    ],
    related: ['donations', 'person-profile', 'settings'],
    blocks: [
      { kind: 'h2', id: 'every-gift', text: 'Email confirmations for donations' },
      {
        kind: 'p',
        text: 'When a donation is recorded — through a fundraising page, a monthly pledge charge, or the **Record donation** dialog — pplCRM emails the donor a **donation receipt** within moments, with a PDF attached. It shows your organization, the donor, the amount, the date and the payment method, and it carries a numbered reference beginning with **A-**. There is nothing to set up and nothing to turn on: it works in a brand-new workspace, and it works for organizations that issue no tax receipts at all.',
      },
      {
        kind: 'p',
        text: 'Donors do not have to keep those emails. The receipt email also carries a link to the donor’s personal giving page, where every current receipt, acknowledgement, and year-end statement of theirs can be downloaded again — see the giving-portal section of [Donations](/help/donations). A donor asking you to re-send a receipt usually just needs that link.',
      },
      {
        kind: 'p',
        text: 'This document is deliberately **not** a tax receipt, and it says so on its face. It makes no claim about deductibility, so it needs no registration number, no authorized signatory and no mailing address. If a gift is later refunded or charged back, its receipt is cancelled along with any tax receipt covering the gift. After a partial refund, an administrator can reissue it for the amount kept.',
      },
      { kind: 'h2', id: 'setup', text: 'Set up tax receipting once' },
      {
        kind: 'p',
        text: 'Official tax receipts are a separate document, and they are optional: a municipal campaign or a United States committee has no tax receipt to issue, and leaving this unconfigured is a perfectly normal resting state. If your organization does issue them, go to [Workspace → Donations](/workspace/donations) and choose your **receipting regime**: registered charity (CRA official donation receipts), federal political, or a provincial political regime (Ontario, British Columbia, Alberta, Quebec). The regime decides what a receipt must contain and who may sign it. Then fill in your legal organization name and address, registration number, the signatory’s name and title, a receipt number prefix, and the place of issue. **Preview receipt** shows a SPECIMEN-watermarked sample before anything real is issued.',
      },
      {
        kind: 'p',
        text: 'You can also upload a **signature image**, which is printed above the signatory’s name; a scanned facsimile is accepted under every regime here. Uploading one is your organization’s decision, not a requirement pplCRM imposes: if there is none on file the receipts page says so, and receipts still issue, printing the signatory’s name and the words “Authorized signature” without an image above them.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Check who may issue receipts',
        text: 'Only specific roles may issue contribution receipts — federally a registered agent or official agent; provincially the role your electoral authority prescribes; for charities, someone the charity authorizes. Confirm with your own counsel or electoral authority before issuing. Two special cases the app enforces: Ontario candidate campaigns are receipted by Elections Ontario (gifts are recorded here, not receipted here), and Quebec provincial receipts are issued by Élections Québec, so pplCRM never prints them.',
      },
      { kind: 'h2', id: 'statements', text: 'The year-end run' },
      {
        kind: 'p',
        text: 'Official tax receipts go out once a year. On the [Receipts & statements](/donations/receipts) tab, pick a year and press **Run year-end**. Every donor with a successful gift in that year receives one document: a **numbered official tax receipt** covering their receiptable giving, where your workspace is set up to issue one and the donor has a mailing address on file — otherwise a **giving summary**, which lists every gift but is explicitly not an official receipt. Gifts your regime says are receipted by the electoral authority — Ontario candidate-campaign contributions — are never included on an official receipt issued here; a donor whose gifts were all of that kind receives the giving summary instead.',
      },
      {
        kind: 'p',
        text: 'Donors with an email on file receive theirs automatically (large batches send in waves over a few hours); the rest are marked **Print & mail** for you to download. You are notified when the run completes, with a count of tax receipts, summaries and to-print documents. Rerunning a year only fills in donors who do not already have a document for it.',
      },
      { kind: 'h2', id: 'issuing', text: 'Issuing a tax receipt on request' },
      {
        kind: 'p',
        text: 'A donor who wants their tax receipt before year end does not have to wait. Open the gift from the [Donations](/donations) grid (or the person’s Donations tab) and press **Issue receipt**. Tax receipts are **numbered gap-free per year** and immutable once issued: corrections go through **cancel and replace**, which cancels the old receipt (kept forever, marked cancelled, with your reason) and issues a successor that prints “cancels and replaces receipt No. …”. If a receipted gift is refunded or charged back, its receipt is cancelled automatically.',
      },
      {
        kind: 'p',
        text: 'After a **partial refund**, the cancelled receipt is marked **Reissue required**. Press **Reissue** on the gift or on the [Receipts & statements](/donations/receipts) tab. The new receipt takes the next number, states the amount kept, and names the receipt it replaces. If the gift was on a year-end giving summary, that summary is cancelled too. Run year-end again to create a new one. The same rules decide who may issue receipts, so a gift receipted by an electoral authority is not reissued here.',
      },
      {
        kind: 'p',
        text: 'A tax receipt needs the donor’s **mailing address** — online checkout collects it, and the Record donation dialog requires it. An older gift recorded without one shows “needs donor address”: add an address to the donor’s household, then issue. The immediate donation receipt is unaffected; it needs no address.',
      },
      {
        kind: 'p',
        text: 'The receipts list hides the per-gift donation receipts by default, because there is one for every gift and they would bury everything else. Turn on **Show acknowledgements** to see them.',
      },
      { kind: 'h2', id: 'pdf-failed', text: 'When a PDF says “Retry PDF”' },
      {
        kind: 'p',
        text: 'The PDF is drawn and filed a moment after the receipt itself is created, so a brand-new receipt shows a greyed-out **PDF** button for a few seconds. If the button turns into a red **Retry PDF**, that generation failed for good — usually something outside the receipt, such as file storage being briefly unreachable. The receipt is still valid and keeps its number; only the document is missing. Press **Retry PDF** and it is generated again. Retrying does not email the donor: once the PDF is there, download it and send it yourself if the original email never went out.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Receipts are records, not legal advice',
        text: 'pplCRM prepares documents from the details you configure; issuing legally valid receipts remains your organization’s responsibility. When in doubt, ask your counsel, the CRA, or your electoral authority.',
      },
      { kind: 'h2', id: 'demo-receipts', text: 'The sample receipts in a new workspace' },
      {
        kind: 'p',
        text: 'A workspace that starts with sample donations also starts with a donation receipt for each of them, so the ledger reads the way the real thing behaves. A charity or church workspace adds a few sample official tax receipts on top, configured under the sample organization’s name and registration number. All of it is cleared when you remove the demo data — your own details replace them, and nothing real is ever issued under the sample ones. See [Demo mode and sample data](/help/demo-mode).',
      },
    ],
  },
  {
    id: 'events-shifts',
    category: 'engagement',
    title: 'Events and volunteer shifts',
    summary: 'Set up event registration and schedule volunteer shifts.',
    keywords: ['event', 'shift', 'volunteer', 'schedule', 'signup', 'registration', 'attendance', 'rsvp'],
    related: ['teams', 'automations', 'forms', 'person-profile'],
    blocks: [
      {
        kind: 'p',
        text: 'Open [Forms](/forms) and click **New form**. Choose **Events** for people attending an event or **Shifts** for volunteers signing up to work at it.',
      },
      { kind: 'h2', id: 'events', text: 'Events' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Forms](/forms), click **New form**, then **Create an event page**',
            detail: 'Set the what, when, and where, and publish the event page.',
          },
          {
            title: 'Share the page',
            detail:
              'Every event gets a public link on your organization’s own web address. Copy it from the event’s **Public link** panel. Registrations flow straight into the CRM as people sign up.',
          },
          {
            title: 'Add ticket tiers and set their order',
            detail:
              'On the event’s edit page, add ticket types under **Ticket types** (leave it empty for a free RSVP). Drag a ticket by its handle to set the order; the order you set is the order attendees see on the public page.',
          },
          {
            title: 'Set a capacity if seats are limited',
            detail:
              'Once every seat is taken, nobody else can register, on the public page or through your team, until a registration is cancelled or you raise the capacity. A ticket type can have its own limit. Ticket prices are shown for information: pplCRM does not collect payment for events. Someone who cancelled can register again if there is a seat, and their earlier notes are kept.',
          },
          {
            title: 'Review turnout',
            detail: 'Registrations and attendance appear on the event, and on each person’s **Events** tab.',
          },
          {
            title: 'Follow up automatically',
            detail:
              'Every registration — a stranger on the public page or a supporter your team registers by hand — can start an [automation](/help/automations) on the **Event registration** trigger: a confirmation sequence, a day-after thank-you, an ask to bring a friend. Limit it to one event or let it run for all of them.',
          },
        ],
      },
      { kind: 'h2', id: 'shifts', text: 'Volunteer shifts' },
      {
        kind: 'p',
        text: 'Create shifts from [Forms](/forms) (click **New form**, then **Create a volunteer shift**) with a time and a place. Each shift has its own public signup link, and your organization also gets a public **Volunteer events** page listing every upcoming public shift. The link is on the shift’s edit page. As volunteers sign up and serve, their hours accumulate on their profile’s **Volunteer** tab, which makes recognizing your most dedicated people easy. If you set a capacity, sign-ups stop once every place is taken, including the ones your team adds. A cancelled volunteer gives up their place and can sign up again while there is room.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Automate the follow-through',
        text: 'Attach an [automation](/help/automations) to an event to thank attendees or brief volunteers automatically. The trigger fires per signup.',
      },
    ],
  },
  {
    id: 'forms',
    category: 'engagement',
    title: 'Web forms',
    summary: 'Create a signup form, RSVP, pledge form or survey and review the responses.',
    keywords: [
      'form',
      'web form',
      'signup form',
      'survey',
      'rsvp',
      'pledge',
      'embed',
      'subscribe',
      'submission',
      'publish',
      'archive',
      'responses',
      'api',
      'api key',
      'zapier',
      'integration',
    ],
    related: ['newsletters', 'automations', 'import', 'tags-issues'],
    blocks: [
      {
        kind: 'p',
        text: 'In [Forms](/forms), choose Signup, Pledge, RSVP, Request or Survey. Preview your draft as you edit it, then publish it and share the public link. Each response creates or updates a person’s record. Archive the form when you’re finished.',
      },
      { kind: 'h2', id: 'create', text: 'Create from a template' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Forms](/forms) and click New form',
            detail: 'Pick a starting template card, then name the form. It opens as a draft in edit mode.',
          },
          {
            title: 'Turn fields on and set what’s required',
            detail:
              'Check a field to add it; click its Optional/Required pill to toggle. Drag a field by its handle to reorder it; the order you set is the order people see on the public form. The preview updates as you type and changes save automatically. On a published form, saved changes show the next time someone opens it. Every form also carries an optional **“I’d like a yard sign”** checkbox: turn it on and a checked box creates a sign request in [Deliveries](/help/deliveries) for the submitter’s address (Movement plan; turn the address fields on with it so new supporters have an address to deliver to).',
          },
          {
            title: 'Publish when it’s ready',
            detail:
              'Publish activates the public link and the form starts accepting responses. Unpublish pauses it; the link keeps working again the moment you republish.',
          },
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Email is the identity key',
        text: 'Every form always collects an email, always required. It’s how each response is matched to (or creates) a person. That’s why the email field can’t be turned off or made optional.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Every form has its own address',
        text: 'Selecting a form puts it in the address bar, and editing it adds `/edit`. So you can bookmark a form, send a colleague a link straight to the one you mean, refresh without losing your place, and use the browser’s Back button to step back through the forms you looked at.',
      },
      { kind: 'h2', id: 'responses', text: 'Responses are people' },
      {
        kind: 'p',
        text: 'The **Responses** tab lists each submission and links straight to the person it created or updated. Every response also applies the form’s tags, including an automatic `Source: <form name>` tag, and joins the lists you chose under **Audience**, so your segmentation stays effortless. Export the responses to CSV anytime.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'What a response may change on someone you already have',
        text: 'A form is public, so anybody can submit one. When the email matches a person already in your workspace, the response is **linked** to them rather than allowed to rewrite them: it can fill a first name, last name or mobile that is currently blank, and nothing else. It never overwrites a value you already have, never changes their household or address, and never edits their notes. The full answers — address and message included — are kept on the response itself, where you can read them and apply anything worth keeping by hand. A brand-new person is created in full, address and all.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Only the fields your form defines are accepted',
        text: 'A submission is matched against your form’s own field list. Answers to fields the form doesn’t define are discarded and never reach the person record or the response — so a form with no address inputs cannot receive an address, whoever posts to it.',
      },
      { kind: 'h2', id: 'share', text: 'Share and embed' },
      {
        kind: 'list',
        items: [
          'Copy the public link or open the standalone page from the link row.',
          'Use the `</>` embed to drop the form into any site: an auto-updating iframe, or a raw HTML form that reflects your currently enabled fields.',
          'Turn on a confirmation email to thank people automatically, or notify your team when a response lands (both under **After submit**).',
        ],
      },
      { kind: 'h2', id: 'api', text: 'Bring your own form (API)' },
      {
        kind: 'p',
        text: 'Already have a form that matches your website’s design? Keep it. Point its submit action at your form’s public endpoint — `POST /api/forms/submit/<slug>?t=<workspace>` on the API domain (the same URL the raw-HTML embed uses) — with your enabled field names, and every submission still becomes a person, applies your tags and lists, and respects double opt-in. Include the hidden `_hp` field and leave it empty; it’s the spam trap.',
      },
      {
        kind: 'p',
        text: 'Submitting from your own server or backend instead? Create a **workspace API key** (Workspace settings → **API keys**) and send it as an `Authorization: Bearer` header. The key identifies your workspace on its own — no `?t=` needed — and lifts the anonymous per-visitor rate limit in favor of a per-workspace one built for batch traffic. The same key authenticates Zapier and the event RSVP and volunteer signup endpoints. API access is available on **Grassroots** and above.',
      },
      { kind: 'h2', id: 'api-endpoints', text: 'What the key unlocks (endpoint reference)' },
      {
        kind: 'list',
        items: [
          '`POST /api/forms/submit/<slug>` — submit a form response. Keyless from a browser (with `?t=<workspace>`); keyed from a server.',
          '`POST /api/event-pages/rsvp/<slug>` — RSVP to an event page, using the same field names as the public page.',
          '`POST /api/events/signup/<slug>` — sign a volunteer up for a shift, using the same field names as the public page.',
          '`POST /api/zapier/persons/upsert` — create a person, or update the person with that email. `email` is required; names, phones, social links and notes are optional.',
          '`POST /api/zapier/persons/tag` and `POST /api/zapier/persons/untag` — add or remove a tag, identifying the person by `email` and the tag by `tag_name`.',
          '`GET /api/zapier/persons/search?email=<address>` — find people by exact email match. Returns a list; an empty list means no match.',
          '`GET /api/zapier/persons/recent` — the ten most recently added people.',
          '`GET /api/zapier/me` — names the workspace behind the key; useful as a connection test.',
        ],
      },
      {
        kind: 'p',
        text: 'Webhooks out: `POST /api/zapier/subscribe` with a JSON body of `event_type` and `hook_url` registers an HTTPS URL to be called whenever the event happens — `person_created`, `person_updated`, `person_deleted`, `person_tag_added` or `person_tag_removed`. It returns an `id`; `DELETE /api/zapier/subscribe/<id>` stops that webhook. Several webhooks can listen to the same event, so more than one Zap or service can subscribe at once. Any service that can send HTTP requests and receive webhooks — Zapier included — can drive all of this. Keyed requests are limited to **120 per minute per workspace**.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Never put the API key in a public page',
        text: 'The key is a secret — anyone who has it can write into your workspace. Browser-side forms don’t need it (the public endpoint works keyless); the key belongs only in server-side code. If it ever leaks, **Revoke** it in Workspace settings → API keys: it stops working instantly. A workspace can hold **two keys at once**, which is how you rotate without downtime — add a second key, move your integrations onto it, then revoke the first. Each key shows when it was last used, so you can tell which one is still in service before you revoke anything.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Archive, don’t delete',
        text: 'A form with responses can be archived. Its public link shows a friendly closed notice and every record keeps pointing at it. Restore brings it back as a draft. Only an untouched draft with zero responses can be deleted outright.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Forms need a paid plan — including forms already published',
        text: 'Forms are available on **Grassroots** and above. If your workspace moves to the Free plan, published forms stop accepting submissions: anyone opening one on your website sees an error. Nothing is deleted — your forms and every response you have already collected stay exactly as they are, and everything resumes the moment you upgrade again. The Billing page warns you about this, and tells you how many published forms are affected, before the change goes through.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Double opt-in and your forms',
        text: 'If your workspace enables double opt-in (**Workspace → Communications**), new subscribers confirm by email before receiving newsletters: better list quality and compliance in one setting.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Donation forms show here too',
        text: 'Donation pages appear in the [Forms](/forms) list with a **Donation** chip, and selecting one previews it right beside the list like any other form. Because they collect card payments through your connected Stripe account, they aren’t edited in the live editor. **Edit donation form** opens the [Donations](/donations) fundraising builder, where the giving type and settings live, and their responses arrive as gifts in the Donations ledger rather than a form responses tab.',
      },
    ],
  },
  {
    id: 'canvassing',
    category: 'engagement',
    title: 'Canvassing: turfs, the Companion, and the field report',
    summary: 'Divide addresses into routes, assign volunteers and track visits in the Canvass Companion.',
    keywords: [
      'canvass',
      'canvassing',
      'turf',
      'door',
      'knock',
      'walk',
      'field',
      'companion',
      'volunteer',
      'gotv',
      'boundary',
      'ward',
      'precinct',
      'coverage',
      'print',
      'paper',
      'walk sheet',
      'live',
      'location',
      'shift',
      'where is',
    ],
    related: ['teams', 'lists', 'district-boundaries', 'drawing-boundaries', 'events-shifts'],
    blocks: [
      {
        kind: 'p',
        text: 'A **turf** is a group of addresses assigned to volunteers. Volunteers record each visit on their phones using the Canvass Companion. To check progress, open **Field → [Canvassing](/canvassing)**. The summary shows total, active and unassigned turfs and how many doors volunteers have tried.',
      },
      { kind: 'h2', id: 'cut', text: 'Cut new turfs' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Pick what the outing is for',
            detail:
              '**Every door** is the classic persuasion canvass: survey, issues, follow-ups. **GOTV** sends volunteers to remind identified supporters to vote — quick taps instead of a survey. **Sign & flyer delivery** cuts an outing from the approved request pool instead of a list: pick whether it carries yard signs, flyers, or both, and every waiting request of that kind with a located address becomes a door.',
          },
          {
            title: 'Pick whose doors',
            detail:
              'Choose **Everyone** for all households with a known location, **All supporters**, **All untouched** for doors nobody has tried, or **Not canvassed in X days**. pplCRM saves each preset as a smart list the first time you use it. You can also choose an existing [list](/lists).',
          },
          {
            title: 'Choose doors per turf, and on foot or by car',
            detail:
              'Start with 40 doors per turf. Try 30 for a short shift, 50 for experienced canvassers or 60 for pairs. The preview estimates walking time. Walking routes group addresses by street. Driving routes include directions and a list of stops in order.',
          },
          {
            title: 'Confirm',
            detail:
              'pplCRM groups nearby mapped households into turfs, using available electoral boundaries. Doors already in a turf for the same campaign and the same kind of outing are left out, and the preview says how many. To cut those doors again, retire the turf they are in first. Review the route for physical obstacles before assigning it.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'Which line that is depends on the maps your workspace holds for this campaign. Cutting uses the finest voting subdivision available — a precinct, a polling division, a poll — and falls back to the seat area (the ward, riding or congressional district) when there is no subdivision map. With no boundary map at all, doors are grouped purely by which ones sit near each other, and those turfs are labelled as unbounded so nobody mistakes the grouping for a real line. Getting a map in is quick and free: see [Boundary maps](/help/district-boundaries), or [draw one yourself](/help/drawing-boundaries) if your municipality publishes nothing usable.',
      },
      { kind: 'h2', id: 'gotv', text: 'GOTV outings: remind supporters to vote' },
      {
        kind: 'p',
        text: 'A turf cut in **GOTV** mode changes what the volunteer’s phone shows, not how anything is stored. Tapping a door’s row unfolds its one-tap buttons — **Reminded**, **Already voted**, **Nobody home** — plus a Navigate button and an **Open this door** link to the full door screen; the Navigate button is there because a GOTV walk skips most doors and the next one is rarely next door. Opening a door shows one card per person with the same two taps; "Already voted" records the person’s voting status, so the green already-voted check appears everywhere the person does. A door that turns into a real conversation is one tap from the full survey. GOTV turfs wear a badge on the [Canvassing](/canvassing) list so you can tell the outings apart.',
      },
      {
        kind: 'p',
        text: 'Persuasion turfs get row-level quick taps too — **Supporter**, **Undecided**, **Non-supporter**, **Not home** — so the common outcomes are recorded without opening the door screen. On a door with several residents the tap records the household’s stance and the confirmation says so; open the door to record each person. The buttons disappear once a door is attempted. Every row shows who lives there, the address, and who last visited ("Julie L. spoke to someone here 1 day ago"), so nobody re-knocks a door a teammate finished an hour ago.',
      },
      { kind: 'h2', id: 'delivery-outings', text: 'Delivery outings: signs and flyers as turfs' },
      {
        kind: 'p',
        text: 'A turf cut in **delivery** mode takes its doors from the approved [delivery requests](/deliveries) pool rather than a list. Cutting one claims those requests — they leave the pool and the planning screens, so a request belongs to only one outing at a time — and each request shows which outing is carrying it. Declining a request mid-outing takes its door off the volunteer’s list and frees nothing else; retiring the outing returns its undelivered requests to the pool. **Refresh doors from the request pool** (in the turf’s row menu) pulls in nearby requests approved after the cut and drops doors whose requests were pulled back; doors already delivered stay put. Delivery outings default to **by car**, so the doors come in a driving order. On the volunteer’s phone each door offers **Delivered**, **Couldn’t deliver** (with a reason the office sees on the request), and **Navigate**; a signs-and-flyers outing serves both requests at a door in one tap, and everything works offline like any other turf.',
      },
      { kind: 'h2', id: 'statuses', text: 'What the badge on a turf means' },
      {
        kind: 'list',
        items: [
          '**Needs canvassers**: cut and ready to walk, but nobody is on it yet.',
          '**Links sent**: its canvassers have their personal Companion links. No knocks logged yet.',
          '**Knocking now**: a knock was logged on this turf in the last few hours.',
          '**Every door knocked**: every door in the turf has been tried at least once.',
          '**Retired**: closed to new knocks. Everything it collected stays in the field report.',
        ],
      },
      {
        kind: 'p',
        text: 'Nothing here is a setting you switch. Each badge is worked out from the knocks that have actually come in, so a turf tells you the truth about itself without anyone remembering to update it.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Only located doors get cut',
        text: 'A turf is built from households the app has geocoded. Addresses still being located are reported in the preview, never silently dropped — and once they resolve, **Refresh doors from list** brings them into the turf (see “Keeping a turf in step with its list” below).',
      },
      { kind: 'h2', id: 'open-turf', text: 'Open a turf' },
      {
        kind: 'p',
        text: 'Click a turf’s name — in the list, or its pin on the map — to open it. The turf page is where you see what is actually happening on the ground: a map of its doors (green where a volunteer had a conversation, amber where they knocked and nobody answered, grey where nobody has been yet) inside the turf’s dashed boundary, everyone walking it with the doors and conversations credited to each of them, and then every door in walk order with who lives there, what the last visit recorded, which canvasser recorded it, and when. The door list and map now follow the same suggested walking order, with numbered pins marking the route up one side of the street and back down the other. Filter the door list to talked, knocked-no-answer, or not-yet to see what is left. Addresses link to the household and names to the person, so a doorstep note is one click from the record it belongs to. Managing canvassers, the join QR, refreshing from the list, and retiring the turf are all here too, alongside the turf’s activity log.',
      },
      {
        kind: 'p',
        text: 'Turfs arrive from the cutter with generated names, and the first thing worth doing is calling them what your organizers call them. **Rename turf** — in a turf’s ⋯ menu on the list, or the pencil beside the name on the turf page — changes it everywhere at once: canvassers already walking it see the new name the next time their Companion refreshes, and the field report files it under the new name too. Nothing else moves. Its doors, the knocks already logged and every link you have handed out all keep working, and the rename itself is recorded in the turf’s activity log with who did it.',
      },
      { kind: 'h2', id: 'assign', text: 'Put canvassers on a turf' },
      {
        kind: 'p',
        text: '**Add canvassers** opens the turf’s roster. Search for people and add as many as you like at once, because a turf holds a whole group walking it together, not one person. Everyone you add gets their own personal Companion link, **sent to them automatically** by email and text (whichever contacts their [person record](/people) has on file). Links are personal on purpose: each volunteer proves it’s them with a one-time code sent to their own email or mobile, and a brand-new volunteer needs a one-time admin approval on the Volunteer access page before the turf loads. Remove someone from the roster and their link stops working immediately, while everyone else keeps walking and the doors they already knocked stay credited to them.',
      },
      {
        kind: 'p',
        text: 'By default a canvasser can also pick their own turf. Once they’re on at least one turf in a campaign, the Companion shows them every other turf in that campaign — nearest first if they let the phone share its location — so they can start on an unclaimed one or join a turf someone else is already walking, and switch between turfs mid-shift without you sending anything. If you would rather place every canvasser by hand, set **Which turfs a canvasser can see** to “Only turfs you assign them” in Settings → Companion Apps. You can also override it for one person from the Volunteer access page.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Before you assign',
        text: 'Make sure the volunteer’s person record has an email or mobile number. That’s where their link and verification code go. No contact on file means nothing can be sent and the link can’t be opened — the app shows you the link so you can share it once you’ve added one to their record.',
      },
      { kind: 'h2', id: 'refresh', text: 'Keeping a turf in step with its list' },
      {
        kind: 'p',
        text: 'A list keeps moving after you cut from it: people are added, people move away, a smart list re-decides who belongs. **Refresh doors from list**, in a turf’s ⋯ menu or on the turf page, re-reads the list and brings the turf back in line. Doors still in the list are left exactly as they are, new addresses in the list that fall inside the turf’s own boundary are added, and doors that have left the list come off the turf. Knocks already logged are kept either way, so nothing disappears from the field report. The app tells you how many doors were added and removed.',
      },
      {
        kind: 'p',
        text: 'A refresh never adds doors past one and a half times the number the turf was cut for; the nearest doors are added first. A turf labelled unbounded has no boundary of its own, so it only takes doors as close as the ones it already has, or within 500 metres on foot and 5 kilometres by car. The message afterwards says how many matching doors were left out. Cut turfs from the same list again to put those into turfs of their own.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Greyed out? The turf has no list behind it',
        text: 'Only a cut turf can be re-read from its universe, because that is where the doors came from. A turf cut from **Everyone** re-reads the whole workspace the same way. A turf built by hand has nothing to compare against, so the action is offered but disabled and says why.',
      },
      { kind: 'h2', id: 'print-walk-map', text: 'Print a paper walk map' },
      {
        kind: 'p',
        text: '**Print walk map**, in a turf’s ⋯ menu on the list or on the turf page, opens a printable walk sheet for that turf. The page has a header with the turf’s facts, a street map with a numbered dot for each door and a dashed line through the suggested route (door positions are approximate; without a Google Maps key the sheet falls back to a plain schematic with street names), and the full door list in walking order with blank Result and Notes columns for recording in pencil. A QR code on the sheet lets a volunteer with a phone scan it and join the same turf in the app.',
      },
      {
        kind: 'p',
        text: 'Printing partway through a campaign shows which doors are already done, so a paper round picks up where the app left off instead of retreading finished ground.',
      },
      { kind: 'h2', id: 'join-qr', text: 'Sign volunteers up on the spot with a QR code' },
      {
        kind: 'p',
        text: 'Everything above assumes the volunteer is already in your database. For the five people who turned up at the launch and aren’t, use a **join code**. On the [Volunteer access](/volunteer-access) page, **Join by QR** gives you a QR code and an eight-character code to go with it — show it on your phone, project it, or print it on the sign-in sheet. Someone scans it, types their name and one contact, gets a one-time code to prove that contact is theirs, and lands in your approval queue. If they are already in your rolodex we match them rather than making a second copy; if they aren’t, we create them with volunteer status **Prospective** so you can tidy them up later.',
      },
      {
        kind: 'p',
        text: 'The eight-character code under the QR is not decoration — it is the way in for the phone whose camera won’t focus. Opening the companion app’s address on its own (**go.pplcrm.com** in production) asks for that code and then runs exactly the same sign-up. Read it out; the field ignores spaces, dashes, and case.',
      },
      {
        kind: 'p',
        text: 'A turf can have its own QR too — **Show join QR** in a turf’s ⋯ menu. Everyone who scans that one lands on that turf, which is how you get a group walking together off one poster. The campaign-wide code on Volunteer access drops people on the turf picker instead. Either way nobody sees a single door until you approve them: **Rotate code** replaces the code with a new one that accepts 200 volunteers. The old code stops working immediately, including on anything already printed.',
      },
      {
        kind: 'p',
        text: 'To prevent misuse, one phone number or email address can be sent at most five sign-up codes an hour and ten a day through join links. Someone who reaches that limit can try again later or sign up with their other contact.',
      },
      { kind: 'h2', id: 'join-link-limit', text: 'How many people one link accepts' },
      {
        kind: 'p',
        text: 'A new link accepts 200 volunteers. The panel shows how many have joined, for example “142 of 200 volunteers have joined.” A person counts once, when they enter their code for the first time. Asking for another code or signing in on a new phone does not use a place.',
      },
      {
        kind: 'p',
        text: 'To let more people in, an admin or owner clicks **Allow 100 more** next to the count. The link, the code and the printed posters stay the same. One link can accept at most 500 volunteers. For more than that, click **Create another link**.',
      },
      {
        kind: 'p',
        text: 'Admins and owners get an email and an in-app notification when a link reaches 80% of its limit, and again when it is full. When a link is full, new people are told to ask you for a new link. People who already joined keep their access and can still sign in with it.',
      },
      {
        kind: 'p',
        text: 'Each link also has a limit on sign-up requests: three for each volunteer it allows, so 600 for a limit of 200. Requests include people who ask for a code more than once and people who never enter it. If a link uses all its requests, the panel says so, and **Allow 100 more** adds 300.',
      },
      { kind: 'h2', id: 'several-join-links', text: 'Use several links' },
      {
        kind: 'p',
        text: 'You can have several links at the same time, for example one named “Saturday launch” and one named “Campus table”. Each has its own code, QR and count. Only your team sees the names. **Turn off** stops one link for good and leaves the others working. The printed walk map and **Copy join link** use the newest link that still has room.',
      },
      { kind: 'h2', id: 'approve-by-text', text: 'Approve from your phone' },
      {
        kind: 'p',
        text: 'If you are the one running the launch, **Send to my phone** on the Join by QR panel texts you the whole thing on one page: the QR blown up to hold across a room, the eight-character code under it, and everyone who has scanned it waiting, with **Approve** next to each name. The list refreshes itself while you stand there. That link only ever goes to the mobile on your own profile (set it under **Mobile number** on [your profile](/profile) — the panel offers you the link if there is none on file), it only reaches the people who scanned that one code, and it stops working after twelve hours or the moment you rotate the code — whichever comes first.',
      },
      {
        kind: 'p',
        text: 'Approving from the Volunteer access page always works. But when you are the one who invited someone — you assigned them a turf, or you created the join link they scanned — we can also text you a link that approves them in one tap. It shows who is asking and what they’d be joining before you decide, and it expires after three days. It’s on by default — an unapproved volunteer is standing at a door unable to work, and a text is the fastest way to unblock them — but it only ever reaches you if your profile has a mobile number (**Mobile number** on [your profile](/profile)), and you can switch it off from the **Volunteer waiting for approval** row in your notification settings. Email and in-app alerts go out either way.',
      },
      { kind: 'h2', id: 'companion', text: 'The Canvass Companion' },
      {
        kind: 'p',
        text: 'The Companion is a web app, nothing to install. After verifying, the volunteer lands on their assignment, taps **Start walking**, and works the door list in the suggested walk order (any order works). Each row shows who lives there by full name — with a shared surname said once, so “Heather & Ross Gagnon” rather than the surname twice — plus a small people count, so a full house reads as one before the knock even when the names are cut short on a narrow screen. Tapping a row unfolds the common outcomes as one-tap buttons — **Supporter**, **Undecided**, **Non-supporter**, **Not home** — with an **Open this door** link to the full door screen, so a walk list stays compact until a door needs attention. On the door screen they survey the people on file (support level, top issues, follow-up flags, and notes) or record a one-tap result like not home or moved. There is no save button — every answer is saved the moment it is tapped, and the visit syncs as one record when the volunteer moves on. No answer is required: a visit with only a note, an issue, a phone number or a yard-sign request is saved without a support level. Door-level outcomes (nobody home, inaccessible, refused, moved out) close a door with one tap and can be cleared just as fast, and “+ Add someone at this door” captures a new name on the spot. One recorded answer resolves the door — canvassers talk to whoever answers, so nobody has to survey every name on file before moving on. A conversation marks the door **Canvassed**; a one-tap result for one person (not home, moved, refused) marks it **Visited**. Either way the door counts as attempted and leaves the **Remaining** filter, and the other residents keep their open state on the door screen for a later pass. Results sync to the CRM when connected. With no signal, the app says how many results are waiting and keeps them on the phone until they are sent.',
      },
      {
        kind: 'p',
        text: 'The Companion works **one street at a time**. A turf is a neighbourhood; a shift is a street. It opens already narrowed to the street holding the volunteer’s next unknocked door, and the bar above the door list names it. Tapping that bar opens the street picker: every street in the turf, nearest first once the phone shares its location and in walk order otherwise, each with its own progress. There is no “all doors” option — nothing is hidden by that, because every street is in the list (including one bucket for doors with no street on file) and the whole turf’s total is stated underneath. Within a street, an **Odd / Even** toggle under the filters narrows the list to one side of the street — house numbers are odd on one side and even on the other, and that is how streets are actually walked. It appears only when the street genuinely has two numbered sides, doors whose numbers can’t be read stay visible on both, and when one side is finished the list offers **Switch to the other side** before suggesting the next street. The progress bar tracks exactly what is in view — “6 of 9 doors attempted on the odd side of James Street” — with the turf’s own count on the line below, so a finished street never reads as a finished turf.',
      },
      {
        kind: 'p',
        text: 'Rows carry what a canvasser needs before they knock. A coloured left edge and a thumb say where the door stands — green thumbs-up for a supporter, red thumbs-down for someone against, an amber question mark for undecided, and an amber group icon when the people at one door disagree. That reading comes from whatever the CRM already knows, from any source, so a turf is useful on its first morning rather than only after your own team has knocked it. A yard-sign icon means somebody there is already owed a sign, and a green check means somebody there has already voted. Doors nobody has ever ID’d carry no mark at all — an icon on every row would say nothing while competing with the ones that do.',
      },
      {
        kind: 'p',
        text: 'The **Map** tab opens a walking view of the street. Yellow pins are doors still to walk, green is done, blue is knocked with nobody home, and red is do not contact; one pin is highlighted as the next door. Yellow pins carry a number, following a suggested order that walks up one side of the street by house number and back down the other, and a dashed line runs through the remaining doors, shrinking as each one is finished. **Find me on the map** shows the volunteer’s own position as a blue dot; it asks for location only when tapped, never on its own, and **Center on me** re-frames the map on that position afterward. A **Results** toggle switches the pins to the same support-reading colors the walk list rows use: green for a supporter, red for someone against, amber for undecided. The map shows the same doors the list does — narrowing to the odd or even side narrows the pins and the dashed line too. Once every door in view is done, the map says so and offers the other side of the street if it still has doors, or **Pick the next street**.',
      },
      {
        kind: 'p',
        text: 'Opening a door adds one more line at the top: whether anyone has canvassed that house recently, who it was, and how long ago — “Julie L. spoke to someone here 1 day ago”, or “Julie L. tried this door 2 hours ago” when they knocked and nobody answered. It counts visits from **every turf in the same campaign**, not just the turf in hand, so a street two turfs overlap on, or a second pass a fortnight later, still shows up. A visit the volunteer logged themselves reads “You”. Anything older than 30 days is not mentioned at all, and a door nobody has been to says nothing.',
      },
      {
        kind: 'p',
        text: 'Apartments fold into their building. Forty flats at 58 Huron Avenue arrive as forty households sharing one street address, so the walk list shows one row — “58 Huron Avenue N · 40 units · 3 attempted” — that opens into the unit list. Units are ordered the way a hallway runs (101, 102, then 1003, with lettered units like PH2 last), and each one behaves exactly like a door on a street. A building only counts as done when every unit in it does.',
      },
      {
        kind: 'p',
        text: 'When a group is splitting one turf, the street picker also shows who has taken what — “Dana is here” next to a street someone else picked. It’s a note to the group, never a lock: any volunteer can still take any street, and nothing stops a knock. Streets are handed back automatically when someone picks a different one, switches turfs, or ends their shift.',
      },
      {
        kind: 'p',
        text: 'Because several people can walk one turf at once, the door list re-checks itself about once a minute and says how fresh it is (“Updated just now”). Tap that line to update immediately. It means a door someone else just knocked shows up as knocked instead of being knocked twice — and anything the volunteer recorded but hasn’t synced yet is kept, not overwritten.',
      },
      {
        kind: 'p',
        text: 'The Companion keeps working with no signal, even after the page is reloaded. Open the turf once with a signal first. The phone keeps one copy of the open turf, including the names and addresses in it, and replaces it each time it syncs. It deletes the copy when the volunteer ends the shift or loses access to the turf. It never opens a copy that is 24 hours old: it deletes that copy then, or the next time the app is opened. Unsent results are kept separately and are not deleted with the turf. The map needs a signal. Use one browser tab at a time; a second tab takes over from the first.',
      },
      {
        kind: 'p',
        text: '**End shift on this device**, on the volunteer’s **Me** tab, signs that phone out: the device session is revoked, so the phone has to verify a fresh one-time code before it can see the turf again. Worth doing on a shared or borrowed phone, and worth knowing before doing it on a personal one. It syncs anything still waiting first and deletes the turf from the phone. If something cannot be sent, it says how many results are left. They stay on the phone and are sent after the same volunteer signs in there again and opens the turf. A volunteer who ends a shift by mistake is not locked out — their turf assignment is untouched, and they verify a code and carry on.',
      },
      {
        kind: 'p',
        text: 'Occasionally a result cannot be sent — the turf’s door list changed while the phone was offline, for instance, so the household it names is no longer part of the turf. The Companion never deletes that result. A red bar appears at the top of every screen saying how many results couldn’t sync, and the **Me** tab lists each one by name with the reason. The same list holds the results for a turf the volunteer was taken off, or that was retired, while they were still on the phone — and results recorded on their other turfs still sync. **Try again** re-sends the ones a retry could still fix (useful right after you refresh a turf’s doors from its list, or put the volunteer back on the turf), and **Discard this one** removes a result the volunteer decides is not worth keeping. Nothing on that list has reached the CRM, so it is worth clearing before the phone is put away.',
      },
      {
        kind: 'p',
        text: 'Survey answers do real work: a support level updates the person’s support reading for the turf’s [campaign](/workspace/campaigns), **Wants a yard sign** drops a request straight into the delivery [Requests tab](/deliveries), **Wants to volunteer** sets their volunteer status to Prospective on the person record, **65 or older** records their age band on the person record so you can build a seniors list, contact details fill in blanks on the person record, and **Do not contact** suppresses them everywhere, immediately.',
      },
      {
        kind: 'p',
        text: 'A canvasser carrying signs can also **deliver one at the door**. When a household has asked for a sign, the door screen says so and offers **I delivered the sign**; tapping it records the same “delivered” status a delivery outing would record, so the request stops showing as owed everywhere — including on a delivery outing that was carrying it, where the door shows as already served. **Undo** on the same card puts the sign back on the list.',
      },
      {
        kind: 'p',
        text: 'For somebody who asks for a sign and is handed one on the spot, the survey does both in one step: tick **Wants a yard sign** and the line underneath it, **I gave them one just now**. That creates the request and marks it delivered together, so there is no second step to forget and nothing to wait for a signal to sync. The line is hidden on a door whose sign has already been delivered — a sign cannot arrive twice.',
      },
      {
        kind: 'p',
        text: 'A canvasser also meets things that are wrong with the record itself, and the bottom of the survey is where those go. **Deceased** stamps the date on the person record and stops all contact immediately — one more letter to someone who has died is the worst thing a campaign’s data can do, so it does not wait for review. **Error in data** asks what is wrong and opens a task for the campaign admin with the volunteer’s own words; it changes nothing about the person, because “this is wrong” is a report, not a diagnosis. Both sit at the end behind a confirmation rather than in the quick-code row at the top, so neither is one mis-tap away from the most-tapped buttons on the screen. One open review task per person — a family of four at a wrong address does not become four identical tasks.',
      },
      {
        kind: 'p',
        text: 'Both facts are visible and editable on the person record, under **At the door** in the standing card: the senior band as a three-way choice (65 or older / under 65 / not recorded — “not recorded” is a real answer, because nobody has asked), and the deceased mark with the date it was recorded. Undoing a deceased mark restores the record but deliberately leaves do-not-contact in place. Both are filters in the [smart-list](/lists) rule builder as **Senior (65+)** and **Deceased**.',
      },
      {
        kind: 'p',
        text: '**Survey settings** (top of the Canvassing page) controls what canvassers see: the top-issues chips they can tag and the door script that opens every survey, both scoped to the campaign the turf was cut for. The same dialog holds **Live location detail** — whether the Live tab shows street-level dots and paths, or only who is on which turf.',
      },
      { kind: 'h2', id: 'live', text: 'The Live tab: where the crew is right now' },
      {
        kind: 'p',
        text: 'The **Live** tab (admins and owners only) answers where the crew is right now. While a volunteer walks a turf, their Companion shares its position with the campaign once a minute. The tab shows one pin per turf coloured by status, a violet dot for each canvasser out now, and a **shift board**: one row per canvasser with their turf, when they were last heard from, doors so far, and a knock tape — a strip showing when their knocks landed, so steady work and a forty-minute gap both read at a glance. Selecting a row rings that canvasser on the map and opens a street-level panel with their path so far today against the turf’s doors, which is how “did the route actually get walked” gets answered. Canvassers who finished earlier appear under **Wrapped up today** with their end times, so an absent volunteer reads as finished rather than missing.',
      },
      {
        kind: 'list',
        items: [
          '**Positions exist only during a shift.** A shift opens when the Companion starts reporting and closes when the volunteer taps End shift, after 30 minutes with no activity (shown ending at their last activity, not the timeout), or at midnight. A closed shift shows an end time and totals, never a position.',
          '**Coordinates are deleted every night.** Only the day’s totals survive: when the shift ran, doors knocked, distance walked.',
          '**The volunteer always knows.** The Companion shows a “Sharing your location with the campaign” banner for the whole shift, and confirms when sharing stops. A volunteer who declines location still appears on the board — their row says “Location off” and their knocks and door counts work as usual.',
          '**Canvassers never see each other’s positions.** The Live tab, and the matching blocks on the person record and the turf page, are visible to admins and owners only.',
          '**Turf-level mode.** Set **Live location detail** to turf level in Survey settings and the CRM is only ever sent who is on which turf — no dots, no paths.',
        ],
      },
      {
        kind: 'p',
        text: 'The tab is deliberately read-only: it reports and links out to the canvasser’s record and their turf, and nothing more. Turfs with nobody on them are named in the amber block beside the map along with who is nearest — the acting happens in **Turfs & assignments**, where the assignment tools live. The same live picture appears in two more places: a person record shows an **OUT NOW** pill with today’s map and figures while that person’s shift is open, and a turf page shows **SOMEONE ON IT NOW** with each walker’s last-seen time.',
      },
      { kind: 'h2', id: 'report', text: 'The field report' },
      {
        kind: 'p',
        text: 'The **Field report** tab turns those knocks into the picture of the operation: doors, conversations, contact rate and support IDs; what voters said at the door; doors knocked per day; performance by team; when doors answer best; and your top canvassers. Change the range or **Export CSV** for the raw numbers by team and by day. Days and hours follow the time zone set under **Settings → Organization**, so an evening knock counts under the day it happened for you. Every figure flows in from synced Companions. Nothing is entered by hand. Deleting a household keeps its past visits in these figures, but erases the notes, phone number and email address recorded at that door.',
      },
      {
        kind: 'p',
        text: 'The **Coverage** card shows where you have actually walked. Flip to the **By area** tab for the picture as a table: doors, how much of each area has been knocked, and how many are still waiting. That tab is named with your campaign’s own word — **By ward**, **By riding**, **By precinct** — from the office it is running for (see [What office a campaign is running for](/help/campaign-jurisdictions)), and doors that fall in no area are grouped under **Unbounded**. Like the rest of the report it follows the range you pick, and it appears as soon as turfs are cut, even before the first knock.',
      },
      { kind: 'h2', id: 'coverage-map', text: 'Reading the Street map' },
      {
        kind: 'p',
        text: 'The **Street map** shows one of two things, and it says underneath which one you are looking at. Which you get depends only on how many doors are inside the part of the map on screen.',
      },
      {
        kind: 'list',
        items: [
          '**Zoomed out, or any view holding more than 2,000 doors** — each turf is shaded by how much of it has been knocked: grey for not started, amber for under half, blue for half or more, green for 90% or more. Those percentages count **every** door in the turf, not just the ones on screen, and they count every door that was knocked at all — a door where nobody came was still walked. So the shading is exact, not a sample.',
          '**Zoomed in past that** — the individual doors come back, one dot each: green where a volunteer had a conversation, amber where they knocked and got no answer, grey where no one has been yet.',
        ],
      },
      {
        kind: 'p',
        text: 'Turf outlines are drawn dashed at both zooms, and clicking one opens that turf. The dashes are not decoration: the outline is drawn around the turf’s own doors rather than along a real boundary, so it is the right shape for finding a turf and the wrong shape for reading a border off.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Why the doors disappear when you zoom out',
        text: 'A campaign that has cut its whole riding into turfs has as many doors as it has households — 35,000 or more for a provincial seat. No browser draws that many dots smoothly, and nobody could read them if it did. Rather than draw a few thousand of them and let you assume you were seeing everything, the map switches to shaded turfs, which is both faster and a truer answer to "where have we been". Zoom in and the doors return.',
      },
    ],
  },
  {
    id: 'deliveries',
    category: 'engagement',
    title: 'Yard signs, flyers and delivery outings',
    summary: 'Review requests for yard signs and flyers, then assign deliveries to volunteers.',
    keywords: ['yard sign', 'delivery', 'flyer', 'requests', 'outing', 'volunteer', 'sign', 'drive', 'canvass drop'],
    related: ['canvassing', 'events-shifts', 'teams', 'forms', 'households'],
    blocks: [
      {
        kind: 'p',
        text: 'Deliveries live inside [Canvassing](/canvassing): the **Requests** tab holds every yard-sign and flyer request, and approved requests go out as **delivery outings** — batches of doors cut and handed to volunteers exactly like canvassing turfs, in the same phone app. There is one flow to learn: requests come in, you approve the good ones, you press **Cut into outings**, and you put a volunteer on each outing. The tab wears a badge with how many approved, located requests are ready to go out, and the same number sits on the Canvassing entry in the sidebar.',
      },
      { kind: 'h2', id: 'requests', text: 'Requests: approve what comes in' },
      {
        kind: 'p',
        text: 'Every request is tied to a household, so its map location comes from the household’s address. The **Readiness** chip tells you the geocode state (**Located**, **Locating…**, or **Address problem**), and a request must be approved and located before it can go out. Select rows and use **Approve** or **Decline** in the selection bar; the count is repeated on every button. The **Kind** column says what the household is owed — a yard sign or a flyer.',
      },
      {
        kind: 'p',
        text: 'Requests arrive three ways: staff record one on a household or person page, canvassers record one at the door in the [Canvass Companion](/help/canvassing), and supporters can ask for one themselves on any [web form](/help/forms) that has the **“I’d like a yard sign”** checkbox turned on — a checked box lands here as a new request for the submitter’s address, waiting for your approval like any other.',
      },
      {
        kind: 'p',
        text: '**Add from list** (top of the tab) is the bulk targeting path — “flyer this neighbourhood” as one action. Pick any [list](/lists) and a kind (yard signs or flyers), and one **approved** request is created per household in it, ready to cut. It skips households that asked not to be contacted, households already owed one of the same kind, and stops at 5,000 households per run — the result message reports each number, and running it again picks up where the cap stopped.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Address problem?',
        text: 'A request that can’t be located shows an **Edit household** link right on the row. Fixing the address there re-triggers geocoding automatically. The request becomes ready on its own.',
      },
      { kind: 'h2', id: 'outings', text: 'Cut approved requests into delivery outings' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Press Cut into outings · N ready',
            detail:
              'It opens the turf-cutting wizard with **Sign & flyer delivery** already chosen. Pick what the volunteers carry — yard signs, flyers, or both (one trip serves both kinds at a door) — then how many doors per outing. Delivery outings default to **by car**, so doors come in a driving order.',
          },
          {
            title: 'Put a volunteer on each outing',
            detail:
              'Same as any turf: assign a volunteer (their personal link is sent automatically by email or text), or let approved volunteers pick outings up themselves where roaming is on. Cutting claims the requests, so a request belongs to only one outing at a time; each request’s row says which outing is carrying it.',
          },
          {
            title: 'Volunteers deliver from their phone',
            detail:
              'Each door offers **Delivered**, **Couldn’t deliver** (with a reason you see back on the request), and **Navigate**; the list is ordered for driving, with the next stop ringed and an “open the next stops in Google Maps” button for turn-by-turn. Open the outing once with a signal. After that the app works with no signal and sends the results later. Navigation may need a connection.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'Requests approved after the cut? **Refresh doors from the request pool** (in the outing’s row menu) pulls in the ones near the outing’s doors and drops doors whose requests were declined; doors already delivered stay put. Retiring an outing returns its undelivered requests to the pool for the next batch. Declining a request mid-outing takes its door off the volunteer’s list. See [Canvassing](/help/canvassing) for everything outings share with turfs — assignment, join QR codes, progress, the field report.',
      },
      {
        kind: 'p',
        text: 'Delivery is also an [automation](/help/automations) trigger: the moment a request reaches **Delivered** — by a delivery volunteer, a canvasser at the door, or a staff flip — the person who asked for the sign can enter a sequence on the **Yard sign delivered** trigger, so the thank-you goes out while the sign is still news. A request with no named requester enrolls nobody.',
      },
      { kind: 'h2', id: 'standing', text: 'Yard sign standing on profiles' },
      {
        kind: 'p',
        text: 'You don’t have to open the Requests tab to check a sign. Every household page carries a **Yard sign** card, and every person page shows the same control inside the **Campaign standing** card, right next to support level and voting status. It reads straight from the request pool for the campaign you are working in: **None requested**, **Requested**, **Approved**, **Declined**, or **Delivered**, with who asked, where it came from, and a link to the outing carrying it.',
      },
      {
        kind: 'p',
        text: 'Flip the status yourself when reality happens outside the app. Pick **Delivered** if someone installed a sign by hand, or record a brand-new request for a household that asked in person. The change lands in the household’s and requester’s activity history.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Had driving routes before?',
        text: 'The separate route-planning pages are gone: every route that was still live was converted into a delivery outing with the same doors in the same order, waiting under Canvassing for a volunteer to be re-assigned (assigning sends them a fresh link). Old volunteer route links show a “this link has moved” note. Delivered history is untouched.',
      },
    ],
  },
];
