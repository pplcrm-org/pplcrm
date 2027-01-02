import type { HelpArticle } from '../help-types';

export const ENGAGEMENT_ARTICLES: HelpArticle[] = [
  {
    id: 'donations',
    category: 'engagement',
    title: 'Donations, pledges, and donation pages',
    summary: 'Record donations, track unpaid pledges and create a donation page.',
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
      'quickbooks',
      'accounting',
      'journal entries',
    ],
    related: ['donation-receipts', 'person-profile', 'forms', 'export', 'grid-basics'],
    blocks: [
      { kind: 'h2', id: 'donations', text: 'Donations: money received' },
      {
        kind: 'p',
        text: 'The [Donations](/donations) grid is the ledger of received gifts. Each donation belongs to a person, so a donor’s full giving history is always one click away on their profile’s **Donations** tab. The list works like the other grids — search finds donors by name or email, columns filter and sort (**Receipt** only filters), and long ledgers page instead of loading every gift at once — but rows are read-only: donation amounts and receipts have legal weight, so open a gift to change anything about it. See [Working in grids](/help/grid-basics).',
      },
      {
        kind: 'p',
        text: 'Four tabs sit at the top. **All** is the whole ledger, led by the total you have raised to date — every gift, including the monthly installments (they carry a **Monthly** chip). **One-time** narrows it to single gifts, so the month-over-month numbers are not moved by recurring money. **Monthly pledges** is the recurring commitments themselves, and **Receipts & statements** is where receipts and year-end documents live. Among the numbers at the top, **Average gift this month** counts this month’s gifts only. Open a gift to see its receipts and its own history: when it was recorded, refunds, and what happened to its receipts.',
      },
      {
        kind: 'p',
        text: 'Most gifts arrive on their own through a donation page. For cash, a check, or a bank transfer collected offline, click **Record donation** at the top of the Donations page: pick the donor, enter the amount and their mailing address (no gift is recorded without one — receipts must print it), and choose a method (Card, Check, Cash, or Bank transfer). Official receipts are covered in [Donation receipts and giving statements](/help/donation-receipts): choose the type of tax receipt in Workspace settings → Donations, then issue official receipts with the year-end run or from a gift’s page. The donor’s page has the same button: open the person’s **Donations** tab and click **Record donation**, and the donor and their household’s address are already filled in. There is no upper limit on a gift you record yourself. For an amount above **10,000.00**, pplCRM shows the amount and asks you to confirm it before saving.',
      },
      {
        kind: 'p',
        text: 'If the donor is not in pplCRM yet, type their name or email address and click **Add … as a new person** under the search field. They are added to People when you record the gift. The mailing address stays with the gift and is not added to their record. To enter several gifts, click **Record and add another**: the form stays open and keeps the method and the date. If you close the form with something filled in, pplCRM asks first.',
      },
      {
        kind: 'p',
        text: 'To charge a donor’s card yourself, open their **Donations** tab and click **Take a card payment**. pplCRM checks your residency rules and the donor’s giving limit, then opens the card payment page. The donor needs an address on their record first.',
      },
      {
        kind: 'p',
        text: 'If a card gift is later refunded in full or charged back through Stripe, the donation updates itself. It shows as **refunded** or **disputed** and stops counting toward the donor’s giving totals and contribution limits, so your reports stay honest without any manual cleanup. Any receipt covering the gift is cancelled at the same moment — a reversed gift never keeps a live receipt. A chargeback you later win flips the gift back to succeeded automatically; its receipt stays cancelled until you reissue it (receipt numbers are never silently reused). A gift you already refunded in full stays **refunded**, even if the donor’s bank opens a chargeback afterwards. A bank sometimes asks about a payment before taking any money back. The gift and its receipt stay as they are unless that becomes a chargeback.',
      },
      {
        kind: 'p',
        text: 'A chargeback can cover only part of a gift. The whole gift shows as **disputed** and does not count until the bank decides. If you lose, only the disputed part is subtracted: the gift counts again for the **amount kept**, and its receipt is marked **Reissue required**. If the bank rejects a refund, Stripe returns the money to your organization and the gift counts again. A receipt that was cancelled because of that refund stays cancelled.',
      },
      {
        kind: 'p',
        text: 'A donor can finish paying after their person record was merged or deleted. The gift is still recorded, with the name and email the donor typed on the payment page, but it is not linked to a person and no receipt is sent for it.',
      },
      {
        kind: 'p',
        text: 'A gift made on a campaign’s donation page is recorded under that campaign, and so is every payment of a monthly gift started there. This stays true after the campaign is archived. A draft donation page without any gifts can be deleted. Every other page can be archived instead, from the menu beside its buttons: its public page then says that it is closed, and its gifts and history stay. A person with a monthly gift that is still being charged cannot be deleted: cancel the gift under [Monthly pledges](/donations/pledges) first.',
      },
      {
        kind: 'p',
        text: 'If a donor wants most of a gift back, refund the entire gift and ask them to make a new, smaller donation. For a smaller refund, refund only that part: Stripe keeps its processing fee on the first gift and charges another on a new donation, so a full refund usually costs your organization more. If only part of a gift is refunded, the gift stays in the list and counts for the **amount kept** in totals, contribution limits and reports. The refunded part is shown beside it. Its receipt states the old amount, so it is cancelled and the gift is marked **Reissue required**. An administrator opens the gift and presses **Reissue** to send the donor a receipt for the amount kept. To find these gifts, filter the **Receipt** column by **Reissue required**.',
      },
      { kind: 'h2', id: 'export-gifts', text: 'Export gifts for bookkeeping' },
      {
        kind: 'p',
        text: 'On the **All** or **One-time** tab, search or filter the list until it shows the gifts you need, then choose **Export** in the toolbar. The file holds the same gifts as the list, in the same order. To export only some of them, tick their rows and click **Export** in the bar that appears. The file is prepared in the background: download it from **Import / export → Exports** when it is ready.',
      },
      {
        kind: 'p',
        text: 'Each row has the date received, the donor’s name, email and address, the amount given, refunded and kept, the currency, the method, whether the gift is one-time or monthly, the campaign, and the receipt status and number. The columns are the same whatever the list shows. Amounts are plain numbers, such as 50.00. Gifts that were refunded in full or are disputed are not in the list, so they are not in the file. Viewers cannot export, and a person who works in one campaign gets only the gifts of that campaign.',
      },
      { kind: 'h2', id: 'quickbooks', text: 'Export to QuickBooks Online' },
      {
        kind: 'p',
        text: 'Select **QuickBooks export** at the top of any Donations page to make a file of journal entries. It holds every gift received in the days you choose and every refund and chargeback made in those days, whatever the list shows. A refund is entered on its own date, even when the gift is from an earlier month.',
      },
      {
        kind: 'steps',
        items: [
          {
            title: 'Create the accounts',
            detail:
              'The file names three accounts: one for card gifts, one for cash, checks and bank transfers, and one for donation income. Each must already be in your QuickBooks chart of accounts, spelled the same way. For a subaccount, write the parent, a colon and the name. To include Stripe’s fees and payouts you need two more: an expense account for the fees and the bank account that receives the payouts.',
          },
          {
            title: 'Make the file',
            detail:
              'Choose the first and last day, the date format and the accounts. Administrators and owners can turn on **Include Stripe fees and payouts**. pplCRM starts with last month and remembers your accounts in this browser. Download the file from **Import / export → Exports** when it is ready.',
          },
          {
            title: 'Import it',
            detail:
              'In QuickBooks, open **Settings**, select **Import data**, then **Journal entries**, and upload the file. Match the columns and choose the date format you used here. Not every QuickBooks plan may offer this import.',
          },
        ],
      },
      {
        kind: 'list',
        items: [
          'Use a separate account, such as **Stripe Clearing**, for card gifts. With **Include Stripe fees and payouts** on, the fees and payouts are taken from that account, so what is left in it is the money Stripe still holds for you. Without it, enter them yourself.',
          'A fee entry has everything kept from one payment: Stripe’s fee, the pplCRM platform fee and any tax. The description shows each part. The fee for a chargeback is included too.',
          'A payout is entered on the day Stripe created it. It can reach your bank a few days later. Match it to the bank deposit in QuickBooks, and do not enter the deposit a second time.',
          'If your bank feed or another app already brings Stripe’s fees or payouts into QuickBooks, leave the option off, or they are counted twice.',
          'Other movements in Stripe, such as a balance adjustment or money you added yourself, are not in the file. If the card account does not agree with your Stripe balance, look for them in your Stripe dashboard.',
          'Import each period once. An entry keeps the same number in every export: **G-** and the gift’s ID, **R-** for a refund, **F-** for a fee or **P-** for a payout. If you import a period again, for example after you entered a late check, import only the numbers that are new.',
          'A chargeback is entered when it opens and entered back if you win it. A refund that failed is entered back too.',
          'pplCRM did not store the dates of partial refunds made before this export was added. They are dated by the last change to the gift, so check older ones against Stripe.',
          'If you take gifts in more than one currency, check how your QuickBooks company handles the **Currency** column before you import. Stripe states its fees and payouts in the currency of your Stripe balance, which can differ from the gift’s.',
        ],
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
        text: 'If you do restrict where donors may live, choose the allowed countries first. While no province, state or region is selected, every donor from those countries is accepted. As soon as one is selected, only donors who live in a selected province, state or region are accepted, whichever country they are from. Allowing Canada, the United Kingdom and Ontario therefore refuses every donor from the United Kingdom. A donor may write the province or state as a code or as its name in English, such as ON or Ontario. A donation page offers only the countries you allow. Contribution-limit windows and the Stripe connection itself are administrator or owner settings; editors can record and view gifts but cannot change them.',
      },
      {
        kind: 'p',
        text: 'When you record an offline gift by hand, the **Date received** field is the day the money arrived, not the day you typed it in. A cheque dropped off on December 31st and entered in January is still a December gift, so it lands in the right tax year on the receipt. Future dates are refused. The gift also joins the campaign you are currently working in, so keep an eye on the campaign switcher before recording one.',
      },
      { kind: 'h2', id: 'pledges', text: 'Pledges: money promised' },
      {
        kind: 'p',
        text: 'Open the pledges view beside donations to see which gifts have been promised but haven’t arrived. Donation totals include money you’ve received. To find a pledge, type a donor’s name, email, status or region in the filter box, or click a column heading to sort.',
      },
      { kind: 'h2', id: 'donor-portal', text: 'The giving portal: donors help themselves' },
      {
        kind: 'p',
        text: 'Every donor can be given a personal giving page. On it they see their own giving history and nothing else: their gifts, their receipt PDFs, the monthly pledge behind their card, their mailing address, and their newsletter preferences. From that one page a donor can download any receipt, update the card behind a monthly gift, change its amount, cancel it, fix their mailing address, unsubscribe or resubscribe, raise a hand to volunteer, or ask for a yard sign. A donor who resubscribes there starts your **New subscriber** automations, as when you subscribe them yourself. Turning one newsletter on also ends an earlier unsubscribe from all your emails; the other newsletters stay off until they turn those on too.',
      },
      {
        kind: 'p',
        text: 'Receipt and acknowledgement emails include the donor’s personal link. To send it again, open the donor’s record under [People](/people). Open their **Donations** tab. The giving portal is at the end of it.',
      },
      {
        kind: 'p',
        text: 'Use **Copy link** if the donor has no email address on file or you’re using demo data. Demo workspaces don’t email real contacts. Donors can also enter their email on the public request page. The page gives the same response for every address to protect donor privacy.',
      },
      {
        kind: 'p',
        text: 'The giving page shows a donor’s gifts to every campaign. So an Editor who works in one campaign can email the link to the donor but is not shown **Copy link**, and cannot send it at all to a donor who also gives to another campaign. An Admin or Owner can.',
      },
      {
        kind: 'p',
        text: 'Each link expires after one year. Sending a new link leaves older links active. To disable all current links for that donor, select **Revoke link**. If a donor cancels a monthly pledge in the portal, admins receive an email and a notification in the bell menu. Change this in personal settings under “Donor cancelled a monthly pledge”.',
      },
      {
        kind: 'p',
        text: 'When a monthly gift is changed on a giving page, pplCRM emails the donor what changed: the old and new amount, a new card, or the cancellation. The email asks the donor to contact your organization if they did not make the change. It shows the contact email and phone number from [Workspace → Organization](/workspace), so keep those up to date. If your workspace has reached its hourly email limit or its sending is paused, the email waits and is tried again for up to seven days.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Addresses feed tax receipts',
        text: 'The year-end run can only issue an official tax receipt to a donor whose mailing address is on file or was given with a gift that year. The portal asks donors to keep their own address current, which quietly turns year-end summaries into real tax receipts without any data entry on your side.',
      },
      { kind: 'h2', id: 'pages', text: 'Donation pages: money online' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Donations](/donations) and click **New donation page**',
            detail:
              'Write your appeal and set up the page. Every page you have made is listed on the **Donation pages** tab of Donations; click its name to open it. A published page also has **Copy link** there. To show a draft to someone before you publish it, save it, then click **Copy private preview link** above the preview in the editor. Anyone with that link sees the page as last saved, marked as a private preview, and it takes no gifts. The link stays the same until you click **Turn link off**.',
          },
          {
            title: 'Share the link',
            detail:
              'Copy the page link into an email or social post, or use it to create a QR code. To put the form on your own website, click **Put it on your website** beside the link in the editor and copy the code. [Put a form, event or shift on your website](/help/website-embed) has the steps for each website builder.',
          },
          {
            title: 'Watch gifts arrive',
            detail: 'Donations made through the page appear on the donor’s record.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'The **Donation pages** tab and each donation page show **Gifts** and **Raised**. **Gifts** is the number of payments made through the page: each one-time gift, and each monthly payment of a gift started there. **Raised** is what those payments add up to, less anything refunded; gifts in different currencies are added up separately. A gift that was refunded in full or is disputed is not counted. Gifts you enter with **Record donation** and gifts from before pages were tracked are not counted either. If your access is limited to one campaign, only that campaign’s gifts are counted.',
      },
      {
        kind: 'p',
        text: 'The page’s own confirmation email and team alert are sent once the gift is paid. If a donor closes the payment page without paying, nobody is emailed about a gift. After paying, the donor goes to the address you set under **Redirect after payment**, or to a thank-you page if you left it blank. That page names your organization, thanks the donor for the amount and has a button to ask for the link to their giving page. A donor who goes back without paying reads on the donation page that nothing was charged and can try again.',
      },
      { kind: 'h2', id: 'online-limits', text: 'Limits on online gifts' },
      {
        kind: 'list',
        items: [
          'An online gift, one-time or monthly, must be between **5.00 and 10,000.00** in your workspace’s currency. The same limits apply when a donor changes a monthly amount on their giving page. Gifts you enter with **Record donation** are not held to these limits.',
          'Your donation pages together can start at most **30 payments per hour**. After that, a donor is told that nothing was charged and to try again later.',
          'Your own contribution limit and residency rules still apply, so a gift inside these limits can still be refused. Each campaign has its own contribution limit, and only gifts to that campaign count toward it. Payments still to come on the donor’s monthly gifts count too, so a new gift is refused when it would pass the limit together with them. A payment that Stripe has already taken is always recorded. The **Donations** tab of a person shows how much they may still give to the campaign you have selected, and what is still to come on their monthly gifts. Until you set one under [Workspace → Donations](/workspace/donations), the limit is **2,400 a year** per person for each campaign.',
          'A monthly gift is checked against your contribution limit by adding up the payments left in the limit period, or in the calendar year if you have not set a period. With a yearly limit, twelve payments of all the donor’s monthly gifts together must fit it too, because the gifts continue into the next year. A donor who raises a monthly gift on their giving page is checked the same way, using the new amount from the next payment on in place of the old one. Cancelled monthly gifts are not counted.',
        ],
      },
      { kind: 'h2', id: 'security-check', text: 'The security check on donation pages' },
      {
        kind: 'p',
        text: 'Donation pages may use Cloudflare Turnstile to check for automated responses. Most donors either pass automatically or tick a box. Signup, RSVP and other forms don’t show this check.',
      },
      {
        kind: 'list',
        items: [
          'If you pasted a donation page’s HTML into your own website, it keeps working. After the donor presses the button, a page on our site runs the check and then continues to payment.',
          'If a donor says the check will not load, ask them to turn off any ad or script blocker for the page and reload it, or to use another browser. The check needs JavaScript.',
          'Donations your own server submits with a workspace API key skip the check. A script that submits without a key is refused while the check is on.',
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Send an automatic thank-you email',
        text: 'To thank donors after each gift, set up an email that runs when a donation is recorded. See [Automations](/help/automations).',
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
        text: 'When a donation is recorded — through a donation page, a monthly pledge charge, or the **Record donation** dialog — pplCRM emails the donor a **donation receipt** within moments, with a PDF attached. It shows your organization, the donor, the amount, the date and the payment method, and it carries a numbered reference beginning with **A-**. There is nothing to set up and nothing to turn on: it works in a brand-new workspace, and it works for organizations that issue no tax receipts at all.',
      },
      {
        kind: 'p',
        text: 'If a donor needs another copy, send them the link to their personal giving page. The link also appears in their receipt email. They can download current receipts, acknowledgements and year-end statements there. See [Donations](/help/donations).',
      },
      {
        kind: 'p',
        text: 'This document is deliberately **not** a tax receipt, and it says so on its face. It makes no claim about deductibility, so it needs no registration number, no authorized signatory and no mailing address. If a gift is later refunded or charged back, its receipt is cancelled along with any tax receipt covering the gift. After a partial refund, an administrator can reissue it for the amount kept.',
      },
      { kind: 'h2', id: 'setup', text: 'Set up tax receipting once' },
      {
        kind: 'p',
        text: 'Official tax receipts are a separate document, and they are optional: a municipal campaign or a United States committee has no tax receipt to issue, and leaving this unconfigured is a perfectly normal resting state. If your organization does issue them, go to [Workspace → Donations](/workspace/donations) and choose the **Type of tax receipt**: registered charity (CRA official donation receipts), federal political, or provincial political (Ontario, British Columbia, Alberta, Quebec). The type decides what a receipt must contain and who may sign it. Then fill in your legal organization name and address, registration number, the signatory’s name and title, a receipt number prefix, and the place of issue. **Preview receipt** shows a SPECIMEN-watermarked sample before anything real is issued.',
      },
      {
        kind: 'p',
        text: 'You can also upload a **signature image**, which is printed above the signatory’s name; a scanned facsimile is accepted for every type here. Uploading one is your organization’s decision, not a requirement pplCRM imposes: if there is none on file the receipts page says so, and receipts still issue, printing the signatory’s name and the words “Authorized signature” without an image above them.',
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
        text: 'Official tax receipts go out once a year. On the [Receipts & statements](/donations/receipts) tab, pick a year and press **Run year-end**. Every donor with a successful gift in that year receives one document: a **numbered official tax receipt** covering their receiptable giving, where your workspace is set up to issue one and the donor has a mailing address on file or gave one with a gift that year — otherwise a **giving summary**, which lists every gift but is explicitly not an official receipt. Gifts that the electoral authority itself receipts — Ontario candidate-campaign contributions — are never included on an official receipt issued here; a donor whose gifts were all of that kind receives the giving summary instead. Both documents print the address on the donor’s household. When the household has none, they print the one given with the newest gift. An official receipt needs the donor’s name. A donor without a name gets the giving summary, which shows their email address in place of the name. A donor with neither a name nor an email address gets no document, and the finished run says who was left out.',
      },
      {
        kind: 'p',
        text: 'Donors with an email on file receive theirs automatically (large batches send in waves over a few hours); the rest are marked **Print & mail** for you to download. While a run is active, its progress on this tab updates by itself. You are notified when the run completes, with a count of tax receipts, summaries and to-print documents. Rerunning a year fills in donors who do not already have a document for it, and tries again to send any that failed. **Record every gift from the year before you run it**, including cheques that arrived late: a rerun skips a donor who already has a document, even if you have added a gift for them since. When you merge two donors, a giving summary that does not list both donors’ gifts is cancelled. Rerun the year to write one summary for the merged donor. Official tax receipts are not cancelled by a merge. A donor who already has an official tax receipt for the year is still skipped.',
      },
      {
        kind: 'p',
        text: 'If a donor’s email address is refused, the run continues with everyone else. The document is marked **Email failed**, and the **Failed** column of the run counts it. Turn on **Needs attention only** to list these documents, then download the PDF and send it yourself. If the mail service is briefly unavailable, the run waits and tries again on its own for several hours. A receipt is also marked **Email failed**, with the reason, when it was not sent because your workspace’s sending is paused or demo data is still loaded.',
      },
      { kind: 'h2', id: 'issuing', text: 'Issuing a tax receipt on request' },
      {
        kind: 'p',
        text: 'A donor who wants their tax receipt before year end does not have to wait. Open the gift from the [Donations](/donations) grid (or the person’s Donations tab) and press **Issue receipt**. Tax receipts are **numbered gap-free per year** and immutable once issued: corrections go through **cancel and replace**, which cancels the old receipt (kept forever, marked cancelled, with your reason) and issues a successor that prints “cancels and replaces receipt No. …”. The new receipt takes the name from the donor’s record and the address from their household as they are now, so correct those first. The PDF of a cancelled receipt is made again with a CANCELLED mark. If a receipted gift is refunded or charged back, its receipt is cancelled automatically.',
      },
      {
        kind: 'p',
        text: 'After a **partial refund**, the cancelled receipt is marked **Reissue required**. Press **Reissue** on the gift or on the [Receipts & statements](/donations/receipts) tab. The new receipt takes the next number, states the amount kept, and names the receipt it replaces. The mark goes away when every gift on the receipt has been refunded in full, because nothing is left to reissue. If the gift was on a year-end giving summary, that summary is cancelled too. Run year-end again to create a new one. The same rules decide who may issue receipts, so a gift receipted by an electoral authority is not reissued here.',
      },
      {
        kind: 'p',
        text: 'A tax receipt needs the donor’s **mailing address** — online checkout collects it, and the Record donation dialog requires it. An older gift recorded without one shows “needs donor address”: add an address to the donor’s household, then issue. The immediate donation receipt is unaffected; it needs no address.',
      },
      {
        kind: 'p',
        text: 'Receipts can print names and addresses in the Latin, Greek and Cyrillic alphabets. If a name uses other characters, such as Arabic or Chinese, the PDF is marked as failed and says which characters it could not print. Enter that name in Latin letters, then press **Replace** on the tax receipt.',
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
        text: 'A workspace that starts with sample donations also starts with a donation receipt for each of them, so the ledger reads the way the real thing behaves. A charity or church workspace adds a few sample official tax receipts on top, configured under the sample organization’s name and registration number. All of it is cleared when you remove the demo data, together with any receipt or statement you issued for a sample gift. Receipt settings you entered yourself are kept; sample details you left unchanged are removed. Your own receipts are then numbered from 1. If you issued a receipt for a real gift during the demo, it keeps its number and the next one follows it. See [Demo mode and sample data](/help/demo-mode).',
      },
    ],
  },
  {
    id: 'events-shifts',
    category: 'engagement',
    title: 'Events and volunteer shifts',
    summary: 'Set up event registration and schedule volunteer shifts.',
    keywords: ['event', 'shift', 'volunteer', 'schedule', 'signup', 'registration', 'attendance', 'rsvp'],
    related: ['event-check-in', 'website-embed', 'teams', 'automations', 'forms', 'person-profile'],
    blocks: [
      {
        kind: 'p',
        text: 'Use [Events](/events) for pages where guests register, and [Shifts](/shifts), under **Volunteers** in the sidebar, to schedule volunteers. Each list shows the next one first, and the **See past events** or **See past shifts** button shows the ones that have ended.',
      },
      {
        kind: 'p',
        text: 'The edit page of an event or a shift shows a preview of its public page beside the settings (below them on a narrow screen). The preview updates as you type, before you save.',
      },
      { kind: 'h2', id: 'events', text: 'Events' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Events](/events) and click **New event**',
            detail: 'Set the what, when, and where, and publish the event page.',
          },
          {
            title: 'Share the page',
            detail:
              'Copy the registration URL from the event’s **Public link** panel. The page uses your organization’s web address. To show the RSVP page inside your own website, click **Put it on your website** beside the link and copy the code; [Put a form, event or shift on your website](/help/website-embed) has the steps for each website builder. Registrations appear in pplCRM as guests sign up. To show the page to someone before you publish the event, open the event and click **Copy private preview link**. Anyone with that link sees the page, marked as a private preview, and it takes no registrations. The link stays the same until you click **Turn link off**.',
          },
          {
            title: 'Add ticket tiers and set their order',
            detail:
              'On the event’s edit page, add ticket types under **Ticket types** (leave it empty for a free RSVP). A new ticket type goes to the end of the list. Drag a ticket by its handle, or use its **Move up** and **Move down** buttons, to set the order; the order you set is the order attendees see on the public page. Type the price in your workspace’s currency, such as 25 or 25.50, and leave it blank for a free ticket. Click the pencil beside a ticket type to change its name, description, price or limit.',
          },
          {
            title: 'Set a capacity if seats are limited',
            detail:
              'Once every seat is taken, nobody else can register, on the public page or through your team, until a registration is cancelled or you raise the capacity. A ticket type can have its own limit. Ticket prices are shown for information, in the currency set under **Workspace > Organization**: pplCRM does not collect payment for events. Someone who cancelled can register again if there is a seat, and their earlier notes are kept. At the door, type part of a name, email address or mobile number in **Find an attendee** and press **Check in** beside the person; **Undo** in the message takes it back. For somebody who did not register, search for them under **Add registration**, or add them there as a new person. From three hours before the start you can register and check in with one button. If someone who cancelled arrives anyway, click **Check in** beside their name. When the event is full, pplCRM asks first, then checks them in over the limit. On the Movement plan, volunteers can do the door from their own phones: see [Event check-in at the door](/help/event-check-in).',
          },
          {
            title: 'Review turnout',
            detail:
              'Registrations and attendance appear on the event, and on each person’s **Events** tab. What someone wrote in **Notes** when they registered appears under their name in the event’s attendee list. It is not added to the notes of a person you already have.',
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
        text: 'Open [Shifts](/shifts), click **New shift**, and give it a time and a place. Each shift has its own public signup link, and your organization also gets a public **Volunteer shifts** page listing every upcoming public shift. The link is on the shift’s edit page, and **Put it on your website** beside it gives the code that shows the signup page inside your own website ([steps for each website builder](/help/website-embed)). As volunteers sign up and serve, their hours accumulate on their profile’s **Volunteer** tab, which makes recognizing your most dedicated people easy. If you set a capacity, sign-ups stop once every place is taken, including the ones your team adds. A cancelled volunteer gives up their place and can sign up again while there is room.',
      },
      {
        kind: 'p',
        text: 'Someone who signs up on the public page and has no volunteer status yet gets the status **Prospective**, so they appear in the **All Volunteers** list. To add a volunteer to a shift yourself, open the shift and search by name on its **Volunteer roster** tab. The search finds people whose volunteer status is Prospective, Active or Inactive. If someone is missing, set their volunteer status on their profile first.',
      },
      { kind: 'h2', id: 'shift-attendance', text: 'Record who came' },
      {
        kind: 'p',
        text: 'Open the shift and use its **Volunteer roster** tab. Choose **Attended**, **No show** or **Cancelled** beside each person, and type their hours and any notes. Each change is saved by itself: a status when you choose it, hours and notes when you leave the field. When you choose **Attended** for someone without hours, the length of the shift is filled in, and you can change it. Hours count on a person’s profile only when their status is **Attended**.',
      },
      {
        kind: 'p',
        text: 'If nearly everyone came, click **Mark all attended**. It changes everyone who is still **Signed up** and fills in the length of the shift where no hours are recorded. **Undo** in the message that follows puts their status and hours back. An automation that starts when someone attended a shift starts for each person, and **Undo** does not take back what it already sent. People with view-only access see the roster but cannot change it.',
      },
      { kind: 'h2', id: 'sign-up-details', text: 'Sign-up details and times' },
      {
        kind: 'p',
        text: 'For both events and shifts, you choose which fields the sign-up page shows and which are required. A sign-up without a required answer is refused. If you ask for an address, a new person is placed in the household at that address. If they leave out the street, they get a household of their own. For a person you already have, the address does not change their record: it is added to the notes of their registration or shift, where your team can read it.',
      },
      {
        kind: 'p',
        text: 'Event and shift times are always in your workspace’s time zone, wherever you or your visitors are. This applies when you type a start and end, in the lists, on the public pages and in the emails. Public pages, emails and exports name the time zone. Inside pplCRM it is named beside a time only when your own device is in another time zone. An administrator can change it under **Workspace → Organization**. Events and shifts that are already saved keep their real start and end when it changes, so the clock times shown for them change: check them afterwards. Sign-up closes when the event ends. Event registration also closes while the event’s campaign is archived.',
      },
      { kind: 'h2', id: 'sign-up-emails', text: 'Confirmation and reminder emails' },
      {
        kind: 'p',
        text: 'Each event and shift has its own settings for a confirmation email and a reminder email. The reminder goes out 24 hours before the start. pplCRM limits how many of these emails a workspace sends in an hour, so for a large event some people get theirs later. Reminders are not sent once the event or shift has started.',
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
    summary: 'Create a signup form, headcount, promise-to-give form or survey and review the responses.',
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
    related: ['website-embed', 'sign-up-sheet', 'newsletters', 'automations', 'import', 'tags-issues'],
    blocks: [
      {
        kind: 'p',
        text: 'In [Forms](/forms), choose Signup, Promise to give, Headcount, Request or Survey. **Promise to give** records an amount someone intends to give and takes no payment; to take gifts by card, make a donation page in [Donations](/donations). **Headcount** counts who is coming and how many seats they need; for registration, tickets and attendance, make an event in [Events](/events). Preview your draft as you edit it, then publish it and share the public link. Each response creates or updates a person’s record. Archive the form when you’re finished.',
      },
      { kind: 'h2', id: 'create', text: 'Create from a template' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Forms](/forms) and click New form',
            detail:
              'Pick a starting template card, then name the form; a preview beside the name shows the fields that template starts with. It opens as a draft in edit mode. Donation pages, event pages and volunteer shifts are not form templates: the New form page links to [Donations](/donations), [Events](/events) and [Shifts](/shifts), where each one is made.',
          },
          {
            title: 'Turn fields on and set what’s required',
            detail:
              'Check a field to add it; click its Optional/Required pill to toggle. To reorder a field, drag it by its handle or use its **Move up** and **Move down** buttons; the order you set is the order people see on the public form. The preview looks like the public form, stays beside the settings on a wide screen and updates as you type. Changes save automatically. The form name and the redirect address are checked when you leave the field. If one is not valid, a message appears under it and that value is not saved; your other changes are. On a published form, saved changes show the next time someone opens it. Every form also carries an optional **“I’d like a yard sign”** checkbox: turn it on and a checked box creates a sign request in [Deliveries](/help/deliveries) for the submitter’s address (Movement plan; turn the address fields on with it so new supporters have an address to deliver to).',
          },
          {
            title: 'Publish when it’s ready',
            detail:
              'To show a draft to someone who does not sign in to pplCRM, click **Copy private preview link** under the public link. Anyone with that link sees the draft, marked as a private preview, and it sends nothing. The link stays the same until you click **Turn link off**; once you publish, it opens the live form. Publish activates the public link and the form starts accepting responses. Your last edits are saved first; if one cannot be saved, a message says so and the form is not published. Unpublish pauses it; the link keeps working again the moment you republish. The link can be copied and opened only while the form is published.',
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
        text: 'Open a form to copy or bookmark its address. On a phone, tap a form in the list to open it, and tap **All forms** to go back to the list. The edit link ends in `/edit`. Use your browser’s Back button to return to the previous form.',
      },
      { kind: 'h2', id: 'responses', text: 'How form responses update contacts' },
      {
        kind: 'p',
        text: 'The **Responses** tab lists each response, shows every answer next to its question and links straight to the person it created or updated. Every response also applies the form’s tags, including an automatic `Source: <form name>` tag, and joins the lists you chose under **Audience**. Only static lists of people can be chosen there. When someone ticks several options, the response shows them together, separated by commas. Export the responses to CSV anytime.',
      },
      {
        kind: 'p',
        text: 'If **Confirmation email** is on, a person is sent at most three thank-you emails a day from your workspace’s forms, however often their address is entered. This stops someone from using your form to fill another person’s inbox. Every response is still saved. Choose **Edit the confirmation email** to write its subject and body; `[First name]` becomes the person’s first name. In the inbox the sender is your organization’s name followed by “via pplCRM”.',
      },
      {
        kind: 'p',
        text: 'If **Notify the team** is on, each response is emailed to one person: the workspace owner, or an admin if there is no active owner.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Which fields can change on an existing contact',
        text: 'A form is public, so anybody can submit one. When the email matches a person already in your workspace, the response is **linked** to them rather than allowed to rewrite them: it can fill a first name, last name or mobile that is currently blank, and nothing else. It never overwrites a value you already have, never changes their household or address, and never edits their notes. The full answers — address and message included — are kept on the response itself, where you can read them and apply anything worth keeping by hand. A brand-new person is created in full, address and all. With a street address they join the household you already have there, or a new one. With only a town or a postal code they get a household of their own.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Only the fields your form defines are accepted',
        text: 'A response is matched against your form’s own field list. Answers to fields the form doesn’t define are discarded and never reach the person record or the response — so a form with no address inputs cannot receive an address, whoever posts to it.',
      },
      { kind: 'h2', id: 'share', text: 'Share and embed' },
      {
        kind: 'list',
        items: [
          'The public link is above the preview. The buttons beside it copy the link or open the page.',
          'To show the form on another website, click **Put it on your website** beside the link and copy the code. **The form as it is** grows to fit the form and changes by itself when you edit the form. [Put a form, event or shift on your website](/help/website-embed) has the steps for Squarespace, Wix, WordPress and other website builders.',
          '**Plain HTML** is for a web developer: it has the fields that are on now, so copy it again after you change them. In the HTML form, a list of choices starts at “Choose one”. If yours starts at the first answer instead, copy the HTML again, because people who skip the question are saved with that answer. It also has a hidden field that stops spam programs; if your copy has no `_hp` field, copy the HTML again.',
          'Under **After submit**, choose whether to send a confirmation to the person who filled out the form and whether to notify your team.',
        ],
      },
      { kind: 'h2', id: 'api', text: 'Connect a form on your website' },
      {
        kind: 'p',
        text: 'To use a form on your own website, submit the enabled field names to `POST /api/forms/submit/<slug>?t=<workspace>` on the API domain. The HTML embed uses the same URL. Include an empty hidden `_hp` field for spam detection. Responses create or update contacts, apply tags and lists and follow your double opt-in settings.',
      },
      {
        kind: 'p',
        text: 'Submitting from your own server or backend instead? Create a **workspace API key** (Workspace settings → **API keys**) and send it as an `Authorization: Bearer` header. The key identifies your workspace on its own — no `?t=` needed — and lifts the anonymous per-visitor rate limit in favor of a per-workspace one built for batch traffic. The same key authenticates Zapier and the event RSVP and volunteer signup endpoints. API access is available on **Grassroots** and above.',
      },
      {
        kind: 'p',
        text: 'To stop automated abuse, your public forms together accept up to 10,000 responses a day, and up to 30 an hour from one internet address. Visitors past a limit see a message asking them to try again later. Responses sent with your API key have their own limit.',
      },
      { kind: 'h2', id: 'zapier', text: 'Connect pplCRM in Zapier' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Create an API key in pplCRM',
            detail:
              'Open Workspace settings → **API keys** and create a key. Copy it before you leave the page, because it is shown only once.',
          },
          { title: 'Choose pplCRM in Zapier', detail: 'Create a Zap and choose **pplCRM** as the app.' },
          {
            title: 'Connect your workspace',
            detail: 'When Zapier asks you to connect your account, paste the key into **Workspace API key**.',
          },
          {
            title: 'Set up and turn on the Zap',
            detail: 'Choose what starts the Zap, or what it does in pplCRM. Test it, then turn it on.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'A Zap can start with **New Person**, **Updated Person**, **Deleted Person**, **Tag Added to Person** or **Tag Removed from Person**. It can also use **Create or Update Person**, **Add Tag to Person**, **Remove Tag from Person** and **Find Person**, which all identify the person by email address. You need a Zapier account, and pplCRM on **Grassroots** or above.',
      },
      { kind: 'h2', id: 'api-endpoints', text: 'API endpoints' },
      {
        kind: 'list',
        items: [
          '`POST /api/forms/submit/<slug>` — submit a form response. Keyless from a browser (with `?t=<workspace>`); keyed from a server.',
          '`POST /api/event-pages/rsvp/<slug>` — RSVP to an event page, using the same field names as the public page.',
          '`POST /api/events/signup/<slug>` — sign a volunteer up for a shift, using the same field names as the public page. For both events and shifts, a request without a required field is refused.',
          '`POST /api/zapier/persons/upsert` — create a person, or update the person with that email. `email` is required; names, phones, social links and notes are optional. It returns the person with the same fields as a search.',
          '`POST /api/zapier/persons/tag` and `POST /api/zapier/persons/untag` — add or remove a tag, identifying the person by `email` and the tag by `tag_name`.',
          '`GET /api/zapier/persons/search?email=<address>` — find people by exact email match. Returns a list; an empty list means no match.',
          '`GET /api/zapier/persons/recent` — the ten most recently added people.',
          '`GET /api/zapier/me` — names the workspace behind the key; useful as a connection test.',
        ],
      },
      {
        kind: 'p',
        text: 'Webhooks out: `POST /api/zapier/subscribe` with a JSON body of `event_type` and `hook_url` registers an HTTPS URL to be called whenever the event happens — `person_created`, `person_updated`, `person_deleted`, `person_tag_added` or `person_tag_removed`. It returns an `id`; `DELETE /api/zapier/subscribe/<id>` stops that webhook. `person_created` is also sent for people a volunteer adds at the door and people who join through a volunteer link, but not for imported people. `person_tag_added` is also sent when an automation adds a tag the person did not have, and for the tag **added at door** that people added at the door get. `person_updated` is sent only when a save changed something. Several webhooks can listen to the same event, so more than one Zap or service can subscribe at once. A workspace can have up to **100** webhooks. If a webhook does not accept an event, pplCRM tries again for about eight hours. A webhook that answers `410 Gone`, or that keeps failing for several days, is removed. Any service that can send HTTP requests and receive webhooks — Zapier included — can drive all of this. Keyed requests are limited to **120 per minute per workspace**.',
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
        text: 'A form with responses can be archived: open **Edit form** and choose **Archive form** in the menu beside the buttons. Its public link shows a friendly closed notice and every record keeps pointing at it. The same notice appears while the form’s campaign is archived. See [Campaigns and contexts](/help/campaigns-contexts). Restore brings it back as a draft. Only a draft without responses can be deleted, with **Delete draft** in the same menu. A draft whose [sign-up sheet](/help/sign-up-sheet) has entries in **Needs review** can’t be deleted until you accept or discard them. Deleting a draft also turns off its sign-up sheet links.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Forms need a paid plan — including forms already published',
        text: 'Forms are available on **Grassroots** and above. If your workspace moves to the Free plan, published forms stop accepting responses: anyone who opens one sees that it is closed. Donation pages do the same. Nothing is deleted — your forms and every response you have already collected stay exactly as they are, and everything resumes the moment you upgrade again. The Billing page warns you about this, and tells you how many published forms are affected, before the change goes through.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Double opt-in and your forms',
        text: 'If your workspace enables double opt-in (**Workspace → Communications**), new subscribers confirm by email before receiving newsletters: better list quality and compliance in one setting. This includes people who are already in your contacts. The link works for 7 days; a person who has not confirmed can submit the form again to get a new one, up to three times a day.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'When someone who unsubscribed signs up again',
        text: 'Anyone can type another person’s address into a form. So a person who unsubscribed is not subscribed by the form alone, even if double opt-in is off. pplCRM sends them an email with a link, and opening it subscribes them to the campaign of that form. Your other campaigns stay unsubscribed. The form shows the same message to everyone, so it does not reveal who had unsubscribed.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Donation pages are in Donations',
        text: 'A donation page is not listed here. Open [Donations](/donations) and choose the **Donation pages** tab to see every page, open one or make a new one. These pages accept payments through your connected Stripe account, and their gifts are in the donations ledger, not on a form’s Responses tab.',
      },
    ],
  },
  {
    id: 'website-embed',
    category: 'engagement',
    title: 'Put a form, event or shift on your website',
    summary:
      'Copy one piece of code from pplCRM and paste it into Squarespace, Wix, WordPress or another website builder.',
    keywords: [
      'embed',
      'website',
      'squarespace',
      'wix',
      'wordpress',
      'godaddy',
      'weebly',
      'square online',
      'google sites',
      'webflow',
      'iframe',
      'html',
      'code',
      'paste',
      'widget',
      'custom code',
    ],
    related: ['website', 'forms', 'events-shifts', 'donations'],
    blocks: [
      {
        kind: 'p',
        text: 'What you make in pplCRM can appear on the website you already have. You copy one piece of code from pplCRM and paste it into a page of your website. You do not need to read or change the code.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'No code needed: use a button',
        text: 'Every form, event, shift and donation page has a public link. Add a button to your website and give it that link. This works in every website builder and on every plan, and it is the thing to do when yours does not accept code.',
      },
      { kind: 'h2', id: 'what', text: 'What you can put on your website' },
      {
        kind: 'list',
        items: [
          '**A form** from [Forms](/forms). The whole form appears in your page, at its full height. When you edit the form in pplCRM, your website shows the change by itself.',
          '**An event’s RSVP page** from [Events](/events) and **a shift’s signup page** from [Shifts](/shifts). They work the same way as a form.',
          '**A donation page** from [Donations](/donations). Your page shows the donation form, and the donor finishes the payment on a pplCRM page.',
        ],
      },
      { kind: 'h2', id: 'copy', text: 'Step 1: Copy the code from pplCRM' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open the form, event, shift or donation page',
            detail:
              'Publish it first. A form shows the button only once it is published, and an event or a donation page that is not published shows on your website as not available.',
          },
          {
            title: 'Click **Put it on your website**',
            detail: 'It is the button with the code symbol beside the public link. The code appears under the link.',
          },
          {
            title: 'Click **Copy code**',
            detail:
              'For a form, leave **The form as it is** selected. **Plain HTML** is for a web developer who wants to style the form themselves.',
          },
        ],
      },
      { kind: 'h2', id: 'paste', text: 'Step 2: Paste it into your website' },
      {
        kind: 'p',
        text: 'Find your website builder below. The menu and button names are the builders’ own, and they change them from time to time. If yours looks different, search your builder’s help for “embed code” or “custom HTML”: the steps are always to add a code block to the page, paste, and save.',
      },
      { kind: 'h2', id: 'squarespace', text: 'Squarespace' },
      {
        kind: 'steps',
        items: [
          { title: 'Open the page and click **Edit**' },
          {
            title: 'Click **Add Block** where the form should go and choose **Code**',
            detail: 'In some sections the button is a **+**.',
          },
          {
            title: 'Click the pencil icon and paste the code',
            detail: 'Leave the type on **HTML** and leave **Display Source** off.',
          },
          { title: 'Click **Save**' },
        ],
      },
      {
        kind: 'p',
        text: 'Squarespace runs this kind of code on its Core, Plus and Advanced plans and on some older plans, not on Basic. On Basic, use a button with the public link. While you are logged in to Squarespace the form may not show; open your page in a private browser window to check it.',
      },
      { kind: 'h2', id: 'wix', text: 'Wix' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Click **Add Elements**, then **Embed Code**, then **Embed HTML**',
            detail: 'In Wix Studio it is **Add Elements**, then **Embed & Social**, then **Embed Code**.',
          },
          { title: 'Click **Enter Code**, paste the code and click **Apply**' },
          {
            title: 'Drag the box until the whole form fits',
            detail:
              'Wix keeps the box at the size you give it, so make it as wide as the page and tall enough for the last field and the button.',
          },
          { title: 'Publish your site' },
        ],
      },
      { kind: 'h2', id: 'wordpress', text: 'WordPress' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Edit the page and add a **Custom HTML** block',
            detail: 'Or type `/html` on an empty line and press Enter.',
          },
          { title: 'Paste the code into the block' },
          { title: 'Click **Publish** or **Update**' },
        ],
      },
      {
        kind: 'p',
        text: 'On WordPress.com, a free site removes this kind of code. It needs a paid plan with hosting features activated; if you pasted the code before that, paste it again. On a WordPress site you host yourself, paste it while signed in as an administrator, because WordPress removes the code when other roles save the page.',
      },
      { kind: 'h2', id: 'godaddy', text: 'GoDaddy Websites + Marketing' },
      {
        kind: 'steps',
        items: [
          { title: 'Open your site in the website builder and go to the page' },
          { title: 'Add a section, search for **HTML** and click **Add**' },
          { title: 'Paste the code into **Custom Code**' },
          {
            title: 'Set **Forced Height** if the form is cut off',
            detail: 'It is the height in pixels. Try 900 and raise it until the whole form shows.',
          },
          { title: 'Click **Publish**' },
        ],
      },
      { kind: 'h2', id: 'weebly', text: 'Weebly and Square Online' },
      {
        kind: 'list',
        items: [
          '**Weebly:** drag the **Embed Code** element onto the page, click inside it, choose **Edit Custom HTML**, paste the code and click outside the element. Publish the site to see the form; the editor may show nothing.',
          '**Square Online:** edit your site, open the page, click **+Add**, then **Section**, and choose **Embed code**. Paste the code into the box and publish. Embed code needs a Plus or Premium plan.',
        ],
      },
      { kind: 'h2', id: 'google-sites', text: 'Google Sites' },
      {
        kind: 'steps',
        items: [
          { title: 'Click **Insert**, then **Embed**, and choose the **Embed code** tab' },
          { title: 'Paste the code, click **Next**, then **Insert**' },
          {
            title: 'Drag the box taller until the whole form fits',
            detail: 'Google Sites keeps the box at the size you give it. Check the phone preview too.',
          },
          { title: 'Click **Publish**' },
        ],
      },
      { kind: 'h2', id: 'webflow', text: 'Webflow' },
      {
        kind: 'steps',
        items: [
          { title: 'Open the Add panel and drag **Code Embed** onto the page' },
          { title: 'Paste the code, then save and close the code window' },
          {
            title: 'Publish the site',
            detail: 'The Designer shows only a placeholder. The form appears on the published page.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'Code Embed needs a paid Webflow Workspace or a site with a Site plan.',
      },
      { kind: 'h2', id: 'troubleshooting', text: 'If it does not look right' },
      {
        kind: 'list',
        items: [
          '**The form is cut off, or scrolls inside a box.** Wix, GoDaddy and Google Sites keep the box at the size you set, so make the box taller. In other builders the form sets its own height. If it does not, your builder removed part of the code: find `height="640"` in the pasted code and type a larger number.',
          '**Nothing shows while you are editing.** Many builders do not run pasted code in their editor. Save or publish, then open the page in a private browser window.',
          '**The code is gone after you save.** Your plan or your role does not allow code. Use a button with the public link.',
          '**Your website says the page is not available or the form is closed.** Publish it in pplCRM. A form also closes when it is archived, or when your plan no longer includes Forms.',
          '**You changed the form.** A form, an event and a shift update on your website by themselves. For a donation page, or for a form you pasted as **Plain HTML**, copy the code and paste it again.',
        ],
      },
    ],
  },
  {
    id: 'website',
    category: 'engagement',
    title: 'Build a one-page website',
    summary:
      'Choose a template, write a few lines and publish one page at your organization’s own address, with your forms, events, shifts and donation page on it.',
    keywords: [
      'website',
      'site',
      'web page',
      'home page',
      'landing page',
      'template',
      'church',
      'congregation',
      'candidate',
      'campaign',
      'constituency office',
      'publish',
      'pplforms',
    ],
    related: ['website-embed', 'forms', 'events-shifts', 'donations'],
    blocks: [
      {
        kind: 'p',
        text: 'pplCRM can give your organization one public page at its own address, such as `yourname.pplforms.com`. You choose the address when you sign up and can change it later: see **Your web address** in [Settings and configuration](/help/settings). You choose a template, write a few lines and pick the forms it shows. Your upcoming events, open volunteer shifts and donation page appear on it by themselves, so the page stays current without anyone editing it.',
      },
      {
        kind: 'p',
        text: 'It is one page, not a website builder. If you need several pages or a blog, use a builder such as Squarespace or Wix and put your pplCRM forms on it: see [Put a form, event or shift on your website](/help/website-embed). To show the page at a domain of your own, such as `www.example.org`, see [Use your own domain](/help/custom-domain).',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Who can use it',
        text: 'Owners and Admins build the website, under [Website](/website). It is available on **Grassroots** and above, the plans that include Forms. If your workspace moves to the Free plan, the address shows “Page not found” until you upgrade again. Nothing is deleted.',
      },
      { kind: 'h2', id: 'templates', text: 'The six templates' },
      {
        kind: 'list',
        items: [
          '**Congregation.** For a church or other place of worship. It leads with your welcome and a picture, then service details, the week’s events, a visit form, giving and ways to serve.',
          '**Candidate.** For someone running for office. It leads with the candidate’s name and a supporter sign-up, then priorities, ways to help, events and donations.',
          '**Constituency office.** For an elected representative’s office. It leads with what the office helps with and a request form, then community events and contact details.',
          '**Community organization.** For a non-profit, charity or association. It leads with your mission and a door to each thing a visitor can do (ask for help, volunteer, give), then what you do, a request form, shifts, events and giving.',
          '**Single-issue campaign.** For one cause, such as a petition. It leads with the demand and the form to sign beside it, then the reasons, something a supporter said, the dates that matter, ways to help and donations.',
          '**Event.** For one gathering. It leads with the date of your next published event and a form to reserve a place, then the schedule, how to get there, jobs on the day and giving.',
        ],
      },
      {
        kind: 'p',
        text: 'Each template comes in several colour schemes of its own: five for Congregation and Community organization, seven for Candidate, and six each for Constituency office, Single-issue campaign and Event. A scheme sets every colour of the page together (the background, the text, the bands and the buttons), so the page looks designed in whichever you pick. You can change the template later: what you wrote is kept, and text you never changed is replaced by the new template’s starting text.',
      },
      { kind: 'h2', id: 'build', text: 'Build the page' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Choose a template and its colours',
            detail:
              'Open [Website](/website). pplCRM starts with the template for your kind of organization. The page on the right is the real page: it changes as you type. To see it at full size before anyone else can, click **Preview** at the top: it shows the whole page as a visitor will see it, with what is in the fields now, and **Phone** shows it at the width of a phone. Nothing is saved or published by looking, and forms in the preview send nothing. To show the page to someone who does not sign in to pplCRM, such as a board member, save a draft and click **Copy private preview link** above the page. Anyone with the link sees the page as you last saved it, whether or not it is published; it is not listed by search engines, and forms on it send nothing. The link stays the same until you click **Turn link off**, which stops it for everyone who has it. Under **Colours**, click a swatch to see the page in that scheme; its name shows underneath. The fields are in sections: click a section’s title to open or close it. Beside the title you can read what the section has on the page now.',
          },
          {
            title: 'Write the top of the page',
            detail:
              'Fill in the headline and the introduction. Leave **Name** blank to show your organization’s name. Every template except Constituency office takes one picture: click **Upload picture**. On the Single-issue campaign template, **In someone’s words** adds a short quotation beside it. On the Event template, the date at the top comes from your next published event in [Events](/events), and **Getting there** is for how to arrive.',
          },
          {
            title: 'Keep or change the contact form',
            detail:
              'A new website starts with a contact form in its main place. Under **Main form** you can choose a form of your own from [Forms](/forms) instead, such as a visit card, a supporter sign-up or a request for help, or click **Remove from the page**. The whole form appears on the page, and responses arrive in pplCRM as they do from the form’s own link. A form of your own shows only once it is published.',
          },
          {
            title: 'Keep or change the newsletter sign-up',
            detail:
              'A new website also has a short newsletter sign-up near the end. Under **Email sign-up** you can choose another form, or click **Remove from the page**.',
          },
          {
            title: 'Choose what else appears',
            detail:
              '**Events** and **Volunteer shifts** list what you have published, soonest first, each with a link to its own page. **Giving** shows a button that opens your donation page. Each section has a link to create what it shows, if you have none yet. A section with nothing to show is left out.',
          },
          {
            title: 'Add your contact details',
            detail:
              'Address, hours, phone and email appear at the foot of the page. **Small print** is for a line you are required to show, such as who authorized the page or your charity number.',
          },
          {
            title: 'Publish',
            detail:
              'Click **Publish**. The page is then live at the address shown above the preview. **Copy** it for your emails, posters and social profiles.',
          },
        ],
      },
      { kind: 'h2', id: 'ready-made-forms', text: 'The two forms a new website comes with' },
      {
        kind: 'p',
        text: 'The contact form asks for a name, an email address, a phone number and a message, and has a box **Also send me news by email**; only the name and email are required. The newsletter sign-up asks for an email address and, if the visitor likes, a name. The first time you save the website, pplCRM adds them to [Forms](/forms) as **Website contact form** and **Website newsletter sign-up**, already published. Change their questions, messages and lists there, as with any form.',
      },
      {
        kind: 'list',
        items: [
          '**Messages are emailed to your workspace’s administrator** as they arrive, and are kept under **Responses** of the form. Newsletter sign-ups send no such email. You can switch either on or off in the form’s settings.',
          '**Sending the contact form does not subscribe anyone by itself.** Only people who tick **Also send me news by email** are subscribed. If you switch that box off in the form, nobody who sends it is subscribed. Everyone who sends the newsletter sign-up is subscribed, as with your other forms. People who unsubscribed before, or everyone if you require confirmation, are first asked to confirm by email.',
          '**A form you remove from the page** stays in Forms and keeps its responses. Choose it again at any time to put it back. To close it completely, unpublish or archive it in Forms.',
          '**A website you saved before these forms existed** is not changed. To add one, choose it in the list under **Main form** or **Email sign-up**.',
        ],
      },
      { kind: 'h2', id: 'search', text: 'Being found on Google and other search engines' },
      {
        kind: 'p',
        text: 'A published website can be listed by search engines under its name, with the introduction as its description. Nothing needs switching on. A new page can take days or weeks to appear, and pplCRM cannot speed that up or promise a position.',
      },
      {
        kind: 'list',
        items: [
          '**What search engines show:** the **Name** (or your organization’s name) as the title, and the **Introduction** as the description. Write an introduction that says who you are and where.',
          '**One address is listed.** With a [domain of your own](/help/custom-domain) that is live, the page is listed under that domain; otherwise under your pplforms.com address.',
          '**Your other pages stay unlisted.** Form, event, shift and donation pages are not offered to search engines. People reach them from your website or from a link you share.',
          '**A page you take down** tells search engines to drop it. It can linger in results for a while.',
        ],
      },
      { kind: 'h2', id: 'change', text: 'Change it or take it down' },
      {
        kind: 'list',
        items: [
          '**To change a live page**, edit the fields and click **Save changes**. Visitors see the change the next time they open the page.',
          '**A new event, shift or form change** needs nothing from you: the page reads them each time it is opened.',
          '**To take the page down**, click **Take down**. The address then shows “Page not found”. Your forms, events, shifts and donation page keep working at their own links, and the website stays in pplCRM as a draft.',
        ],
      },
      { kind: 'h2', id: 'missing', text: 'If something is missing from the page' },
      {
        kind: 'list',
        items: [
          '**The form does not show.** Publish the form in [Forms](/forms). A draft or archived form is left out.',
          '**The giving section does not show.** Choose a donation page under **Giving**, and publish it in [Donations](/donations).',
          '**Events or shifts do not show.** Only published events and shifts that have not ended are listed.',
          '**The address shows “Page not found”.** The website is a draft, or your plan no longer includes Forms.',
        ],
      },
    ],
  },
  {
    id: 'sign-up-sheet',
    category: 'engagement',
    title: 'Sign-up sheet on a tablet',
    summary:
      'Put a published form on a tablet at a stall. People sign one after another, also with no connection, and the entries upload later.',
    keywords: [
      'sign-up sheet',
      'signup sheet',
      'stall',
      'table',
      'tablet',
      'ipad',
      'kiosk',
      'offline',
      'no signal',
      'market',
      'booth',
      'petition table',
      'pin',
      'needs review',
      'volunteer',
    ],
    related: ['forms', 'volunteer-access', 'newsletters'],
    blocks: [
      {
        kind: 'p',
        text: 'A sign-up sheet shows one of your published [forms](/help/forms) on a volunteer’s tablet. A member of the public types their own details and submits. The tablet thanks them and shows an empty form for the next person. It keeps working with no connection and uploads the entries when it is back online. Sign-up sheets use the volunteer app, which is part of the Campaign add-on. Donation pages can’t be used as a sign-up sheet.',
      },
      { kind: 'h2', id: 'create', text: 'Create a link' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open a published form in [Forms](/forms) and choose the Sign-up sheet tab',
            detail: 'A draft or archived form has no sign-up sheet. Publish it first.',
          },
          {
            title: 'Type a name for the stall and click Create link',
            detail:
              'The name is for your team only, for example “Saturday market”. Editors, admins and owners can create a link. Copy the link and send it to the volunteer, or open it on the tablet yourself.',
          },
          {
            title: 'Approve the volunteer once',
            detail:
              'The first time, the volunteer enters their name and email or mobile and types the code they are sent. An admin or owner approves them on the [Volunteer access](/volunteer-access) page. A volunteer you already approved gets in with the code alone.',
          },
        ],
      },
      { kind: 'h2', id: 'tablet', text: 'Set up the tablet' },
      {
        kind: 'list',
        ordered: true,
        items: [
          'Open the link on the tablet **while it has a connection**. It needs one the first time, to sign the volunteer in and to load the form.',
          'Choose a 4-digit PIN. The PIN is asked for before anyone can see the volunteer screen or leave the sign-up sheet.',
          'Hand the tablet over. It works upright and on its side, and the screen stays on while the form is showing. On a browser that can’t keep the screen on, the volunteer screen says so: set the tablet’s auto-lock to Never for the day.',
          'Don’t use a private or incognito window, and don’t clear the browser’s data during the day. Entries that have not uploaded are kept in the browser on that tablet.',
        ],
      },
      { kind: 'h2', id: 'signing', text: 'What each person sees' },
      {
        kind: 'p',
        text: 'The person fills in the form and submits it. The tablet checks the answers with the form’s own rules, saves the entry, shows your thank-you message for five seconds and then shows an empty form. Nothing a person typed is left for the next one: the fields are new each time, the browser is told not to suggest earlier values, and the Back button shows an empty form. **Clear the form** empties a form someone started. A form that is left half filled empties itself after a minute and a half.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'The time of consent is the time they signed',
        text: 'Each entry carries the time on the tablet when the person pressed submit. The response and the person’s email consent are recorded with that time, not with the later upload time. The response also records that it came from a sign-up sheet and which volunteer’s tablet sent it.',
      },
      { kind: 'h2', id: 'offline', text: 'With no connection' },
      {
        kind: 'p',
        text: 'Every entry is saved on the tablet first. With a connection it uploads within seconds. With none it waits, and the bottom of the form says how many entries are saved on the tablet. They upload by themselves when the connection returns, also if the browser was closed in between: open the link again on the same tablet. An entry that was sent twice is saved once.',
      },
      {
        kind: 'p',
        text: 'The volunteer taps **Volunteer** and enters the PIN to see how many entries are waiting and to upload them now. The volunteer screen shows the number only, never what people typed.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Keep the tablet with you until it has uploaded',
        text: 'Waiting entries exist only on that tablet. They are stored in the browser, not encrypted, so someone with the unlocked tablet and technical knowledge could read them. Upload before you lend the tablet to anyone or reset it.',
      },
      { kind: 'h2', id: 'responses', text: 'In the CRM' },
      {
        kind: 'list',
        items: [
          'An uploaded entry is a normal response to the form. It matches or creates a person, applies the form’s tags, joins its lists and starts its automations exactly as a response from the web does. The **Responses** tab marks it **Sign-up sheet** and shows the time the person signed.',
          'If **Confirmation email** is on, the person gets the thank-you email when the entry uploads, which can be hours after they signed. If your workspace asks new subscribers to confirm their email, that email is sent too. As with a form on the web, one address is sent at most three thank-you emails a day, however often it is entered.',
          '**Notify the team** does not email you for sign-up sheet entries, because one tablet can upload a hundred at once.',
          'The **Sign-up sheet** tab shows, for each link, how many entries its tablets last said they still hold and when a tablet last reported.',
        ],
      },
      { kind: 'h2', id: 'review', text: 'Entries that need review' },
      {
        kind: 'p',
        text: 'The tablet checks each entry before saving it, but the form can still refuse one at upload, for example when a field was made required after the tablet loaded the form. The person has left by then, so the entry is kept in **Needs review** at the top of the form’s **Responses** tab with the reason. Nobody is added or emailed until you decide. **Review and accept** lets you correct the answers and makes it a response with the time the person signed. **Discard** erases it.',
      },
      { kind: 'h2', id: 'stop', text: 'Turning a link off or ending a volunteer’s access' },
      {
        kind: 'list',
        items: [
          '**Turn off link** (admins and owners) stops the tablets from taking new entries the next time they reach pplCRM. The confirmation tells you how many entries the tablets last reported. Entries made before you turned the link off still upload normally for 7 days. Entries made after it go to **Needs review**. A link can’t be turned back on; create a new one.',
          'When you revoke a volunteer on the [Volunteer access](/volunteer-access) page, the confirmation tells you how many entries their tablet last reported. For 7 days those entries are accepted into **Needs review** instead of becoming responses, and admins and owners get a notification when they arrive.',
          'After 7 days pplCRM refuses the entries. The tablet keeps them and tells the volunteer how many it could not upload, so nothing is deleted without anyone knowing. To upload them after a volunteer’s access ended, approve the volunteer again, or ask another approved volunteer, and have them tap **Sign in again** on that tablet. Entries for a link that was turned off more than 7 days ago can no longer be uploaded, so bring every tablet online within the 7 days.',
          'Unpublishing or archiving the form pauses the sign-up sheet. Entries already on a tablet go to **Needs review**.',
        ],
      },
      { kind: 'h2', id: 'leave', text: 'Leaving the sign-up sheet' },
      {
        kind: 'p',
        text: 'Tap **Volunteer**, enter the PIN, tap **Leave sign-up mode** and confirm. Waiting entries stay on the tablet and upload the next time the link is opened there. After five wrong PINs the tablet waits 30 seconds. A volunteer who forgot the PIN taps **I forgot the PIN** and signs in again with a new code, which needs a connection. Waiting entries are kept.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Upload limits',
        text: 'A tablet uploads up to 25 entries at a time. One tablet can upload up to 1,000 entries an hour, and all the tablets of one link up to 10,000 a day. Past that, entries wait on the tablet and upload later. An answer can be up to 2,000 characters long.',
      },
    ],
  },
  {
    id: 'event-check-in',
    category: 'engagement',
    title: 'Event check-in at the door',
    summary:
      'A volunteer at the door marks guests as arrived from a phone, with no pplCRM account and also with no signal.',
    keywords: [
      'check-in',
      'check in',
      'checkin',
      'door',
      'door list',
      'guest list',
      'arrived',
      'attendance',
      'walk-in',
      'walk in',
      'event',
      'volunteer',
      'phone',
      'offline',
      'no signal',
      'capacity',
      'qr code',
    ],
    related: ['events-shifts', 'volunteer-access', 'sign-up-sheet'],
    blocks: [
      {
        kind: 'p',
        text: 'A door check-in link opens the guest list of one event on a volunteer’s phone. The volunteer searches by name and taps **Check in**. It keeps working with no signal and sends the check-ins when the connection returns. The volunteer needs no pplCRM account. Door check-in uses the volunteer app, which is part of the Campaign add-on. Without it, check guests in on the event’s **Attendees** tab, as described in [Events and shifts](/help/events-shifts).',
      },
      { kind: 'h2', id: 'create', text: 'Create the link' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open the event in [Events](/events) and find Door check-in link',
            detail:
              'Click **Create check-in link**. Editors, admins and owners can create it. An event has one link at a time, and every volunteer at the door uses the same one.',
          },
          {
            title: 'Give the link to the volunteers',
            detail:
              'Copy the link and send it, or click **Show QR code** and let them scan it with a phone camera. The eight-character code under the QR code can also be typed at the volunteer app’s address.',
          },
          {
            title: 'Approve a new volunteer once',
            detail:
              'A volunteer you already approved, for canvassing or anything else, opens the guest list without a second approval. Somebody new enters their name and an email or mobile, types the code they are sent, and waits. An admin or owner approves them on the [Volunteer access](/volunteer-access) page. The panel on the event page shows how many volunteers are waiting.',
          },
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Open the link once before the doors open',
        text: 'The phone needs a connection the first time, to sign the volunteer in and to read the guest list. Have every volunteer open the link at home or on arrival. After that it works without a signal.',
      },
      { kind: 'h2', id: 'door', text: 'At the door' },
      {
        kind: 'list',
        items: [
          'The top of the page shows how many guests have arrived out of how many are expected. Guests who cancelled are not counted as expected.',
          'Type part of a name in **Search by name**. The words can be in any order, and accents can be left out.',
          'Tap **Check in** beside a guest. **Undo** in the message, or beside the guest, takes it back. A volunteer can undo only their own check-ins.',
          'A guest who has arrived shows the time and who checked them in.',
          'When the event or a ticket type has no place left, a warning at the top of the list says so.',
          'A guest who cancelled gave up their place. They are still in the list, marked **Cancelled**. If the event is full, the phone asks **Check in anyway?** before it checks them in over the limit, as the Attendees tab does.',
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'What the volunteer sees',
        text: 'Names, ticket types, and whether each guest has arrived. The phone is never sent a guest’s email address, phone number, address, donations or notes.',
      },
      { kind: 'h2', id: 'walk-in', text: 'A guest who is not on the list' },
      {
        kind: 'p',
        text: 'Tap **Add a walk-in**. A first name is required; a last name, an email, a mobile and a ticket type are optional. With an email or a mobile, pplCRM uses the person you already have with that contact instead of adding a second one. Without either, a new person is added. The walk-in is registered for the event and marked as arrived in one step. They get no confirmation or reminder email. If they were already on the guest list, they are checked in there. A walk-in can’t be added when the event is full: raise the capacity on the event first.',
      },
      { kind: 'h2', id: 'offline', text: 'With no signal' },
      {
        kind: 'p',
        text: 'Every tap is saved on the phone first. With a connection it is sent within seconds. With none, the line under the search field says how many changes are saved on the phone, and they are sent by themselves when the connection returns, also if the browser was closed in between: open the link again on the same phone. A check-in keeps the time of the tap, not the time it was sent. A change that is sent twice is applied once, so nobody is checked in twice and a walk-in is added once.',
      },
      {
        kind: 'p',
        text: 'If pplCRM refuses a change, for example a walk-in after the event filled up, the phone keeps it under **changes were not saved** with the reason, and the volunteer chooses **Try again** or **Remove**.',
      },
      { kind: 'h2', id: 'two-volunteers', text: 'Several volunteers at one door' },
      {
        kind: 'p',
        text: 'Each phone reads the guest list again every 30 seconds, so a guest checked in on one phone shows as arrived on the others. If two volunteers check the same guest in, the first one counts. The second phone shows a message with the name of the volunteer who was first and the time. A phone with no signal can’t see the other phones’ check-ins until it is back online.',
      },
      { kind: 'h2', id: 'crm', text: 'In the CRM' },
      {
        kind: 'p',
        text: 'A check-in from the door is the same as one from the **Attendees** tab: the guest’s status becomes **Attended** with the check-in time. The event’s activity shows each check-in with the volunteer’s name. A walk-in appears in the attendee list like any other guest, and starts an [automation](/help/automations) on the **Event registration** trigger as any registration does.',
      },
      { kind: 'h2', id: 'end', text: 'When the link stops working' },
      {
        kind: 'list',
        items: [
          'The link stops by itself **12 hours after the event’s end time**. The guest list is removed from each phone at that moment. If you move the event’s end time, the link’s end moves with it.',
          'A check-in that a phone recorded before the link ended is still accepted for 7 days afterwards, for a phone that had no signal at the venue.',
          '**Turn off link** on the event page stops the link at once on every phone. The guest list is removed from a phone the next time it reaches pplCRM, and check-ins that were not sent yet are not saved. The phone keeps them in a list so that the volunteer can tell you which guests they were for. You can create a new link afterwards.',
          'Revoking a volunteer on the [Volunteer access](/volunteer-access) page ends their access on every phone. A phone that was offline keeps the guest list it already holds until it is online again, or until the link ends.',
          'A volunteer who is done taps **End check-in on this phone**. That sends what is waiting, removes the guest list and signs the phone out.',
          'Archiving the event’s campaign stops the link in the same way as **Turn off link**. It works again when the campaign is unarchived.',
          'Deleting the event removes its link. A volunteer who signed up through it is still offered no canvassing turfs.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'A check-in link is for the door only',
        text: 'It opens one event’s guest list and nothing else. A volunteer who signed up through a check-in link is not offered canvassing turfs; give them a canvassing link or assign them a turf for that.',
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
        text: 'A **turf** is a group of addresses assigned to volunteers. Volunteers record each visit on their phones using the Canvass Companion. To check progress, open **Field → [Canvassing](/canvassing)**. The summary shows how many turfs you have, how many volunteers are in the field now, how many doors volunteers have tried and how many turfs wait for a canvasser. It leaves out retired turfs. The numbers and the table refresh every 30 seconds while the page is open.',
      },
      { kind: 'h2', id: 'cut', text: 'Cut new turfs' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Choose the type of outing',
            detail:
              '**Every door** is the classic persuasion canvass: survey, issues, follow-ups. **Get out the vote** sends volunteers to remind identified supporters to vote, with quick taps instead of a survey. **Sign & flyer delivery** cuts an outing from the approved request pool instead of a list: pick whether it carries yard signs, flyers, or both, and every waiting request of that kind with a located address becomes a door.',
          },
          {
            title: 'Choose which households to visit',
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
              'pplCRM groups nearby mapped households into turfs, using available electoral boundaries. Doors already in a turf for the same campaign and the same kind of outing are left out, and the preview says how many. To cut those doors again, retire the turf they are in first. Households marked **Do not contact** are never cut into a turf. Review the route for physical obstacles before assigning it.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'Which line that is depends on the maps your workspace holds for this campaign. Cutting uses the finest voting subdivision available — a precinct, a polling division, a poll — and falls back to the seat area (the ward, riding or congressional district) when there is no subdivision map. With no boundary map at all, doors are grouped purely by which ones sit near each other, and those turfs are labelled as unbounded so nobody mistakes the grouping for a real line. Boundary maps come with the Campaign add-on, like canvassing: see [Boundary maps](/help/district-boundaries), or [draw one yourself](/help/drawing-boundaries) if your municipality publishes nothing usable.',
      },
      { kind: 'h2', id: 'gotv', text: 'Get out the vote: remind supporters to vote' },
      {
        kind: 'p',
        text: 'A turf cut in **Get out the vote** mode changes what the volunteer’s phone shows. Tapping a door’s row unfolds its one-tap buttons — **Reminded**, **Already voted**, **Nobody home** — plus a Navigate button and an **Open this door** link to the full door screen; the Navigate button is there because a volunteer on such a turf skips most doors and the next one is rarely next door. Opening a door shows one card per person with the same two taps; **Reminded** records that they were reminded and leaves their support level as it was. **Already voted** records the person’s voting status, so the green already-voted check appears everywhere the person does. A door that turns into a real conversation is one tap from the full survey. These turfs have a badge on the [Canvassing](/canvassing) list so you can tell the outings apart.',
      },
      {
        kind: 'p',
        text: 'Persuasion turfs get row-level quick taps too — **Supporter**, **Undecided**, **Non-supporter**, **Nobody home** — so the common outcomes are recorded without opening the door screen. The confirmation has an **Undo** button for a wrong tap: **Nobody home** and **Delivered** can be taken back even after they were sent. A support answer or a reminder waits a few seconds on the phone, so that you can take it back in that time. On a door with several residents the tap records the household’s stance and the confirmation says so; open the door to record each person. The buttons disappear once a door is attempted. Every row shows who lives there, the address, and who last visited ("Julie L. spoke to someone here 1 day ago"), so nobody re-knocks a door a teammate finished an hour ago.',
      },
      { kind: 'h2', id: 'delivery-outings', text: 'Delivery outings: signs and flyers as turfs' },
      {
        kind: 'p',
        text: 'In **delivery** mode, stops come from approved [delivery requests](/deliveries). Each request is reserved for one outing and shows the outing name. The default **by car** option puts stops in driving order.',
      },
      {
        kind: 'list',
        items: [
          'To update an outing, open its row menu and select **Refresh doors from the request pool**. This adds newly approved requests near the outing’s stops and at stops still to be delivered, removes withdrawn requests and keeps completed stops.',
          'Declining a request removes that stop from the volunteer’s list. Retiring the outing returns outstanding requests to the pool.',
          'On the phone, tap **Navigate**, **Delivered** or **Couldn’t deliver**. Staff can see the reason for a missed delivery. One tap records both items at a combined sign and flyer stop. Drivers can record results offline.',
        ],
      },
      { kind: 'h2', id: 'statuses', text: 'Turf status' },
      {
        kind: 'list',
        items: [
          '**Needs canvassers**: not finished, and nobody is assigned to it. The summary and the **Live** tab count these same turfs as waiting for a canvasser.',
          '**Links sent**: its canvassers have their personal Companion links or joined with its code. No knocks in the last few hours.',
          '**Knocking now**: a knock was logged on this turf in the last few hours.',
          '**Every door knocked**: every door in the turf has been tried at least once.',
          '**Retired**: closed to new knocks and new canvassers, for good. Everything it collected stays in the field report.',
        ],
      },
      {
        kind: 'p',
        text: 'Turf badges update automatically as volunteers sync their visits.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Only located doors get cut',
        text: 'The preview lists households that are still waiting for coordinates. Once they appear on the map, use **Refresh doors from list** to add them to the turf.',
      },
      { kind: 'h2', id: 'open-turf', text: 'Open a turf' },
      {
        kind: 'p',
        text: 'Open a turf by clicking its name or map pin. The dashed outline marks the boundary. Green pins show conversations, blue pins show visits without a conversation and amber pins show doors still to walk. Point at a pin to read the result of the last visit.',
      },
      {
        kind: 'list',
        items: [
          '**Route**. The numbered pins match the door list, up one side of the street and back down the other. Filter the doors by result: **Talked**, **Nobody home**, **Refused**, **Couldn’t reach** and any other result the turf has, or **To walk**. The printed walk map uses the same words.',
          '**Visits**. Check who lives at each address, the last result, the canvasser and the time. Click the address for the household or a name for the person’s record. When a volunteer writes a note or ticks issues in a survey, they appear under the door here, and in the activity of the person and the household.',
          '**Volunteers**. Review each canvasser’s door and conversation counts. You can also manage assignments, show the join QR code, refresh the doors from the list, review activity or retire the turf. Retiring cannot be undone: the links of its canvassers stop working, and the turf no longer offers canvassers, a join link or a QR code. Results that a canvasser’s phone has not sent yet are lost, so ask canvassers to sync first. To knock its doors again, cut new turfs.',
        ],
      },
      {
        kind: 'p',
        text: 'To change a generated name, open the turf’s ⋯ menu and select **Rename turf**, or click the pencil beside its name. The field report uses the new name, and volunteers see it when the Companion refreshes. Existing links, doors and visits stay intact. The activity log records who renamed the turf.',
      },
      { kind: 'h2', id: 'assign', text: 'Assign volunteers to a turf' },
      {
        kind: 'p',
        text: '**Add canvassers** opens the turf’s roster. Search for people and add as many as you like at once, because a turf holds a whole group walking it together, not one person. Everyone you add gets their own personal Companion link, **sent to them automatically** by email and text (whichever contacts their [person record](/people) has on file). Links are personal on purpose: each volunteer proves it’s them with a one-time code sent to their own email or mobile, and a brand-new volunteer needs a one-time admin approval on the Approvals page before the turf loads. A link works for 30 days, or until the end of the campaign’s last day if that comes first. After that, add the person again to send a new one. Remove someone from the roster and their link stops working immediately, while everyone else keeps walking and the doors they already knocked stay credited to them.',
      },
      {
        kind: 'p',
        text: 'By default a canvasser can also pick their own turf. Once they’re on at least one turf in a campaign, the Companion shows them every other turf in that campaign — nearest first if they let the phone share its location — so they can start on an unclaimed one or join a turf someone else is already walking, and switch between turfs mid-shift without you sending anything. If you would rather place every canvasser by hand, set **Which turfs a canvasser can see** to “Only turfs you assign them” under **Workspace → Companion apps**. You can also override it for one person from the Approvals page. After the campaign’s last day, volunteers can no longer pick a turf or join one with a code. You can still add them yourself.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Before you assign',
        text: 'Make sure the volunteer’s person record has an email address, or a mobile number in Canada or the US. That’s where their link and verification code go. No contact on file means nothing can be sent and the link can’t be opened — the app shows you the link so you can share it once you’ve added one to their record.',
      },
      { kind: 'h2', id: 'assign-many', text: 'Assign many turfs at once' },
      {
        kind: 'p',
        text: '**Assign turfs**, at the top of the Canvassing page, lists every turf that nobody walks yet, with your volunteers beside it. It also opens after you cut new turfs. Choose **Add** on a turf, then tick the people for it. Volunteers without a turf come first, and everyone else shows the turfs they already have. **Next empty turf** moves you to the next turf without canvassers. To find someone who is not a volunteer yet, type the name and choose **Search everyone in People**.',
      },
      {
        kind: 'p',
        text: 'Nothing is saved or sent while you choose. **Review and send links** shows each person, their turf, and whether the link goes by email, text or both. **Send links** then adds everyone and sends each person their own link. Someone with no email address, and no mobile number in Canada or the US, is not added: add a contact to their record first. If one person cannot be added, the others still are, and the page says why.',
      },
      {
        kind: 'p',
        text: 'You can send links to as many different volunteers as you need. There are limits on repeats: three links an hour to one person for the same turf, and five an hour to one mobile number. If your workspace has emailed its contacts more than 200 times in an hour, the remaining link emails wait and go out later, within 24 hours. A workspace can send 500 text messages a day and 1,500 a month, codes included. After that, links and codes go by email only, and the page shows who did not get a text. To raise the limit for a large volunteer drive, contact support a few days before.',
      },
      { kind: 'h2', id: 'refresh', text: 'Refresh addresses after a list changes' },
      {
        kind: 'p',
        text: 'If your source list changes, select **Refresh doors from list** on the turf page or in its ⋯ menu. New addresses inside the boundary are added. Addresses removed from the list leave the turf. Other doors stay as they were. The field report keeps visits already recorded, while the turf’s progress counts only the doors it has now. A message then shows how many doors were added, removed and left out. A retired turf can’t be refreshed.',
      },
      {
        kind: 'p',
        text: 'A refresh adds the nearest doors first and stops at one and a half times the number of doors the turf was cut for. A turf labelled unbounded takes doors no farther away than the ones it already has, or within 500 metres on foot and 5 kilometres by car if that’s farther. To put the doors left out into new turfs, cut turfs from the same list again.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'When refresh is unavailable',
        text: 'Turfs created from **Everyone** check the entire workspace for changes. If you built a turf by hand, the refresh option is disabled because there’s no source list.',
      },
      { kind: 'h2', id: 'print-walk-map', text: 'Print a paper walk map' },
      {
        kind: 'p',
        text: '**Print walk map**, in a turf’s ⋯ menu on the list or on the turf page, opens a printable walk sheet for that turf. The page has a header with the turf’s facts, a street map with a numbered dot for each door and a dashed line through the suggested route (door positions are approximate; without a Google Maps key the sheet falls back to a plain schematic with street names), and the full door list in walking order with blank Result and Notes columns for recording in pencil. A QR code on the sheet lets a volunteer with a phone scan it and join the same turf in the app.',
      },
      {
        kind: 'p',
        text: 'To print several turfs together, open **Assign turfs** and choose **Print walk sheets**. The button shows how many it will print. Each turf starts on a new page.',
      },
      {
        kind: 'p',
        text: 'Printing partway through a campaign shows which doors are already done, so a paper round picks up where the app left off instead of retreading finished ground.',
      },
      { kind: 'h2', id: 'join-qr', text: 'Sign volunteers up on the spot with a QR code' },
      {
        kind: 'p',
        text: 'Everything above assumes the volunteer is already in your database. For the five people who turned up at the launch and aren’t, use a **join code**. On the [Approvals](/volunteer-access) page, **Join by QR** gives you a QR code and an eight-character code to go with it — show it on your phone, project it, or print it on the sign-in sheet. Someone scans it, types their name and one contact, gets a one-time code to prove that contact is theirs, and lands in your approval queue. If they are already in your rolodex we match them rather than making a second copy; if they aren’t, we create them with volunteer status **Prospective** so you can tidy them up later.',
      },
      {
        kind: 'p',
        text: 'Editors can create a join link for a turf too: open the turf and choose **Copy join link**, or **Show join QR** in its ⋯ menu. The Approvals page is for admins and owners. Only they can approve the people who sign up, change or turn off a link, or raise its limit.',
      },
      {
        kind: 'p',
        text: 'The eight-character code under the QR is not decoration — it is the way in for the phone whose camera won’t focus. Opening the companion app’s address on its own (**go.pplcrm.com** in production) asks for that code and then runs exactly the same sign-up. Read it out; the field ignores spaces, dashes, and case.',
      },
      {
        kind: 'p',
        text: 'A turf can have its own QR too — **Show join QR** in a turf’s ⋯ menu. Everyone who scans that one lands on that turf, which is how you get a group walking together off one poster. The campaign-wide code on Approvals drops people on the turf picker instead. Either way nobody sees a single door until you approve them: **Rotate code** replaces the code with a new one that accepts 200 volunteers. The old code stops working immediately, including on anything already printed.',
      },
      {
        kind: 'p',
        text: 'To prevent misuse, one phone number or email address can be sent at most five sign-up codes an hour and ten a day through join links. Someone who reaches that limit can try again later or sign up with their other contact. If codes can’t go by text because your workspace has used its text messages, the app asks people to use their email address instead. In a workspace that is in demo mode without a paid plan, no code is sent: volunteers enter the demo code **123456**.',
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
        text: 'You can have several links at the same time, for example one named “Saturday launch” and one named “Campus table”. Each has its own code, QR and count. Only your team sees the names. **Turn off** stops one link for good and leaves the others working. A link of an archived campaign takes no new volunteers. The printed walk map and **Copy join link** use the newest link that still has room.',
      },
      { kind: 'h2', id: 'approve-by-text', text: 'Approve from your phone' },
      {
        kind: 'p',
        text: 'If you are the one running the launch, **Send to my phone** on the Join by QR panel texts you the whole thing on one page: the QR blown up to hold across a room, the eight-character code under it, and everyone who has scanned it waiting, with **Approve** next to each name. The list refreshes itself while you stand there. That link only ever goes to the mobile on your own profile (set it under **Mobile number** on [your profile](/profile) — the panel offers you the link if there is none on file), it only reaches the people who scanned that one code, and it stops working after twelve hours or the moment you rotate the code — whichever comes first.',
      },
      {
        kind: 'p',
        text: 'You can approve volunteers on the Approvals page. If you assigned the turf or created the join link, you can also receive an approval link by text. Check the volunteer’s name and assignment before approving. The link expires in three days. It also stops working if your account is deactivated or you are no longer an administrator. Text alerts are on by default if you’ve entered a **Mobile number** on [your profile](/profile). Turn off **Volunteer waiting for approval** in notification settings to stop texts. You’ll still get email and in-app alerts. If a volunteer or approval page says it couldn’t load, the link is still good: select **Try again**. A link that has expired or been cancelled says so instead.',
      },
      { kind: 'h2', id: 'companion', text: 'The Canvass Companion' },
      {
        kind: 'p',
        text: 'The Companion opens in your phone’s browser. After verification, open the assignment and tap **Start walking**, or **Start delivering** on a delivery outing. That screen says that your campaign sees where you are until you end your shift; the phone asks for your location only after you tap the button. You can follow the suggested route or visit homes in another order.',
      },
      {
        kind: 'list',
        items: [
          '**Find the address.** Each row shows the residents and a headcount. People who share a surname are grouped, for example “Heather & Ross Gagnon”.',
          '**Record the visit.** Tap a row and choose **Supporter**, **Undecided**, **Non-supporter** or **Nobody home**. If you tapped the wrong one, press **Undo** in the confirmation. A support answer is sent a few seconds after you tap it, and has no **Undo** after that. To record more details, tap **Open this door**. You can add a note, issue, phone number, follow-up or yard sign request without choosing a support level. Use **+ Add someone at this door** for a new resident.',
          '**Close the door.** If nobody is home, the address is inaccessible, the household refuses or everyone has moved out, tap the outcome. You can clear it if needed. Recording one person’s result is enough to move on. Other residents remain available for a later visit.',
        ],
      },
      {
        kind: 'p',
        text: 'A conversation marks the door **Canvassed**. A result such as “nobody home”, “moved out” or “refused” for one person marks it **Visited**. Both count as attempts and remove the address from **Remaining**.',
      },
      {
        kind: 'p',
        text: 'Each answer saves as you tap. When you move on, the visit syncs as one record. Offline, the Companion shows how many results are waiting and keeps them on your phone until they sync. Check for blocked results before clearing browser data.',
      },
      {
        kind: 'p',
        text: 'The list opens on the street with your next unvisited door. Tap the street name to switch streets and see progress on each one. Streets appear in walking order or, if you share your location, nearest first. Addresses without a street name are grouped separately. You can view one street at a time.',
      },
      {
        kind: 'p',
        text: 'If the street has odd and even house numbers, use **Odd / Even** to walk one side at a time. Addresses with unreadable numbers appear on both sides. When you finish one side, tap **Switch to the other side**. The progress bar counts the doors in view. The total below it covers the whole turf.',
      },
      {
        kind: 'p',
        text: 'Check the icon beside an address before you knock. A green thumb means supporter, a red thumb means opposed and an amber question mark means undecided. An amber group means residents have different views. These icons use existing contact records. If nobody has a recorded position, there’s no support icon. A yard sign means a delivery is due. A green check means someone at the address has already voted.',
      },
      {
        kind: 'p',
        text: 'Open **Map** to see the same addresses and filters as the list. Follow the numbered yellow pins up one side of the street and back down the other. The next door is highlighted. The dashed line connects the remaining stops.',
      },
      {
        kind: 'list',
        items: [
          '**Visit status**. Yellow with a number means unvisited, green with a check means completed, blue with an N means nobody was home and red with a cross means do not contact.',
          '**Results** changes the colours to show support. Green with a plus means supporter, red with a cross means opposed, refused or do not contact, and amber with a question mark means undecided. The key under the map shows every sign.',
          '**Find me on the map** asks for your location and shows it as a blue dot. Use **Center on me** to return to that position.',
        ],
      },
      {
        kind: 'p',
        text: 'After the last stop in view, switch to the other side if doors remain, or press **Go to** with the name of the next street that has doors left. When every door in the turf has been tried, the card at the top says **Turf finished** and thanks you with the number of doors you did.',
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
        text: 'Because several people can walk one turf at once, the door list re-checks itself about once a minute and says how fresh it is (“Updated just now”). Tap that line to update immediately. It means a door someone else just knocked shows up as knocked instead of being knocked twice — and anything the volunteer recorded but hasn’t synced yet is kept, not overwritten. If someone else recorded a later result at the same door, the list shows the later one.',
      },
      {
        kind: 'p',
        text: 'Open your turf while you’re online. You can reopen it offline for up to 24 hours after the last sync, even if you reload the page. If the page reloads during a survey, open the same survey again within 10 minutes to continue it. After that, it is sent with the answers you had given. The map needs a connection. Use one browser tab at a time because opening a second tab takes over the session.',
      },
      {
        kind: 'p',
        text: 'Each sync replaces the copy of the turf on your phone, including residents’ names and addresses. The Companion removes that copy when you end your shift or lose access. After 24 hours without a sync, it deletes the expired copy immediately or the next time you open the app. Unsent results stay on your phone separately.',
      },
      {
        kind: 'p',
        text: '**End shift on this device**, on the volunteer’s **Me** tab, signs that phone out: the device session is revoked, so the phone has to verify a fresh one-time code before it can see the turf again. Worth doing on a shared or borrowed phone, and worth knowing before doing it on a personal one. It syncs anything still waiting first and deletes the turf from the phone. If something cannot be sent, it says how many results are left. They stay on the phone and are sent after the same volunteer signs in there again and opens the turf. A volunteer who joined with a QR code signs in by scanning it again or entering its code. A volunteer who ends a shift by mistake is not locked out — their turf assignment is untouched, and they verify a code and carry on.',
      },
      {
        kind: 'p',
        text: 'A red bar shows how many results haven’t reached the CRM. Open **Me** to see the names and reasons. For example, an address may have been removed while you were offline, your assignment may have changed or the turf may have been retired. If pplCRM had a problem of its own while saving a result, your phone sends it again by itself and lists it here only after several failed attempts. Other turfs still sync. If your turf has closed, the names and reasons are on the screen that says so and on the screen for choosing another turf.',
      },
      {
        kind: 'p',
        text: 'After staff refresh the door list or restore your assignment, tap **Try again** to resend eligible results. Results recorded on a turf that was retired can’t be sent again, so **Try again** is not offered for them: tell your organizer what you recorded. If a person you added at a door was refused, their survey is sent together with them. **Discard this one** deletes the local copy. Only discard a result you no longer need.',
      },
      {
        kind: 'p',
        text: 'A support level applies to the turf’s [campaign](/workspace/campaigns). **Wants a yard sign** adds a request to the [Requests tab](/deliveries). **Wants to volunteer** sets the person’s volunteer status to Prospective. **65 or older** records an age band you can use in lists; it is saved only when you change it, so leave it alone if you didn’t ask. New contact details fill blank fields.',
      },
      {
        kind: 'p',
        text: '**Subscribe to updates** needs an email address, because updates go out by email. Type one, or use the one on file. The subscription is dated to the moment you recorded it. If the person had unsubscribed before, pplCRM sends them an email with a link, and they are subscribed once they open it. If they unsubscribed after you recorded it, they stay unsubscribed. A new subscription starts the automations that wait for one.',
      },
      {
        kind: 'p',
        text: '**Do not contact** takes effect across all campaigns as soon as the result reaches the CRM. On a person’s survey it covers that person. On **This household** it covers the address and everyone who lives there: new turfs and delivery outings leave the address out, and it turns red on your phone. Staff see the mark, your name and the date on the [household page](/help/households), where they can remove it.',
      },
      {
        kind: 'p',
        text: 'When you open a survey again, it shows the earlier answers. Saving it with only a new note does not apply the other answers a second time, so a change that staff made since then stays. To record an answer again, untick it, press **Done**, then open the survey and tick it once more.',
      },
      {
        kind: 'p',
        text: 'A canvasser carrying signs can also **deliver one at the door**. When a household has asked for a sign, the door screen says so and offers **I delivered the sign**; tapping it records the same “delivered” status a delivery outing would record, so the request stops showing as owed everywhere — including on a delivery outing that was carrying it, where the door shows as already served. **Undo** on the same card puts the sign back on the list. **Undo** is only for a sign you delivered yourself: one that staff or another volunteer recorded stays delivered, and staff can change it under **Requests**.',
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
        text: 'Both facts are visible and editable on the person record, under **Campaign standing**: the senior band as a three-way choice (65 or older / under 65 / not recorded — “not recorded” is a real answer, because nobody has asked), and the deceased mark with the date it was recorded. Undoing a deceased mark restores the record but deliberately leaves do-not-contact in place. Both are filters in the [smart-list](/lists) rule builder as **Senior (65+)** and **Deceased**.',
      },
      {
        kind: 'p',
        text: '**Survey settings** (top of the Canvassing page) controls what canvassers see: the top-issues chips they can tag and the door script that opens every survey, both scoped to the campaign the turf was cut for. The dialog shows the settings of the campaign you are working in. The same dialog holds **Live location detail** — whether the Live tab shows street-level dots and paths, or only who is on which turf. Only admins and owners see **Survey settings**.',
      },
      { kind: 'h2', id: 'live', text: 'Track active shifts on the Live tab' },
      {
        kind: 'p',
        text: 'Only admins and owners can open **Live**. During a walk, the Companion shares a volunteer’s location with the campaign once a minute. A coloured pin shows each turf’s status. Violet dots show active canvassers.',
      },
      {
        kind: 'p',
        text: 'The **shift board** lists each canvasser’s turf, last update, door count and a timeline of knocks. Select a row to highlight the volunteer and compare today’s route with the addresses on the map. **Wrapped up today** lists completed shifts and end times.',
      },
      {
        kind: 'list',
        items: [
          '**Positions exist only during a shift.** A shift opens when the Companion starts reporting and closes when the volunteer taps End shift, after 30 minutes with no activity (shown ending at their last activity, not the timeout), or at midnight. Results recorded without signal are credited to the shift once the phone sends them. A closed shift shows an end time and totals, never a position.',
          '**Coordinates are deleted every night.** Only the day’s totals survive: when the shift ran, doors knocked, distance walked.',
          '**The volunteer always knows.** The first screen says that the campaign sees where they are, before the phone asks for the location. The Companion shows a “Sharing your location with the campaign” banner for the whole shift, and confirms when sharing stops. A volunteer who declines location still appears on the board — their row says “Location off” and their knocks and door counts work as usual.',
          '**Canvassers never see each other’s positions.** The Live tab, and the matching blocks on the person record and the turf page, are visible to admins and owners only.',
          '**Turf-level mode.** Set **Live location detail** to turf level in Survey settings and the CRM is only ever sent who is on which turf — no dots, no paths.',
        ],
      },
      {
        kind: 'p',
        text: 'The **Live** tab is read-only. The amber panel lists the turfs with nobody assigned and the nearest canvassers. **Not started today** lists turfs that have canvassers, but where nobody has knocked today. Use **Turfs & assignments** to assign someone. Open a volunteer’s record for **OUT NOW** and today’s route, or check **SOMEONE ON IT NOW** on a turf for the last update from each canvasser.',
      },
      { kind: 'h2', id: 'report', text: 'The field report' },
      {
        kind: 'p',
        text: 'Open **Field report** to review doors visited, conversations, contact rates, support levels and survey answers. Check daily visits, team and individual results, and when people answered most often. Choose a date range or select **Export CSV** for figures by team and day. Days and hours follow the time zone under **Workspace → Organization**. The report uses synced visits and leaves out results a volunteer undid. A door counts once, however many results were recorded there. A door visited on two days counts once in the total and once on each day. The contact rate is the share of results that are conversations. A sign or flyer delivery counts as a door and is listed under **Deliveries**. It is not counted as **No answer**, and the contact rate leaves it out. Deleting a household preserves past visit counts but erases the notes, phone number and email address recorded at that door.',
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
          '**Zoomed in past that** — the individual doors come back, one dot each: green where a volunteer had a conversation, blue where they visited without a conversation or made a delivery, amber where no one has been yet.',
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
      { kind: 'h2', id: 'requests', text: 'Review delivery requests' },
      {
        kind: 'p',
        text: 'The tab shows the requests of the campaign you are working in, and **Cut into outings** uses the same ones. Administrators and owners see another campaign’s requests by selecting that campaign under [Workspace → Campaigns](/workspace/campaigns).',
      },
      {
        kind: 'p',
        text: 'Every request is tied to a household, so its map location comes from the household’s address. The **Readiness** chip tells you the geocode state (**Located**, **Locating…**, **Waiting: lookup limit**, or **Address problem**), and a request must be approved and located before it can go out. A red **Do not contact** beside the status means that the household asked not to be contacted: the request waits until staff remove that mark on the household page. Select rows and use **Approve** or **Decline** in the selection bar; the count is repeated on every button. The **Kind** column says what the household is owed — a yard sign or a flyer.',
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
        text: 'A request that can’t be located shows **Try again** and an **Edit household** link right on the row. If the address is right, press **Try again** to look it up once more. If it is wrong, correct it on the household page, which looks it up automatically. Once the address is located and the request is approved, the request is ready.',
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
              'Each door offers **Delivered**, **Couldn’t deliver** (with a reason you see back on the request), and **Navigate**; the list is ordered for driving, with the next stop ringed and an “open the next stops in Google Maps” button for turn-by-turn. On the map, yellow pins are still to deliver, green with a check are delivered and blue with an exclamation mark couldn’t be delivered. After **Delivered**, open the door and press **Undo** to take it back. **Undo** is offered to the volunteer who made the delivery; what staff or another volunteer recorded stays delivered, and staff can change it on the **Requests** tab. Open the outing once with a signal. After that the app works with no signal and sends the results later. Navigation may need a connection.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'Requests approved after the cut? **Refresh doors from the request pool** (in the outing’s row menu) pulls in the ones near the outing’s doors, adds a second request to a door the outing is still delivering to, and drops doors whose requests were declined; doors already delivered stay put. Retiring an outing returns its undelivered requests to the pool for the next batch. Declining a request mid-outing takes its door off the volunteer’s list, unless the outing carries another request for the same house. Once a campaign is archived, its requests can still be declined, but not reopened, approved or marked as delivered. See [Canvassing](/help/canvassing) for everything outings share with turfs — assignment, join QR codes, progress, the field report.',
      },
      {
        kind: 'p',
        text: 'Delivery is also an [automation](/help/automations) trigger: the moment a request reaches **Delivered** — by a delivery volunteer, a canvasser at the door, or a staff flip — the person who asked for the sign can enter a sequence on the **Yard sign delivered** trigger, so the thank-you goes out while the sign is still news. A request with no named requester enrolls nobody.',
      },
      { kind: 'h2', id: 'standing', text: 'Check yard sign requests on a profile' },
      {
        kind: 'p',
        text: 'You don’t have to open the Requests tab to check a sign. Every household page and every person page shows it under **Campaign standing**. On a person page it is right next to support level and voting status. It reads straight from the request pool for the campaign you are working in: **None requested**, **Requested**, **Approved**, **Declined**, or **Delivered**, with who asked, where it came from, and a link to the outing carrying it.',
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
