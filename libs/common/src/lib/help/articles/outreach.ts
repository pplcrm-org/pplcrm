import type { HelpArticle } from '../help-types';

export const OUTREACH_ARTICLES: HelpArticle[] = [
  {
    id: 'newsletters',
    category: 'outreach',
    title: 'Create and send a newsletter',
    summary: 'Choose recipients, schedule a newsletter and follow up with people who haven’t opened it.',
    keywords: [
      'newsletter',
      'campaign',
      'email blast',
      'send',
      'schedule',
      'paused',
      'resume sending',
      'resend',
      'template',
      'saved templates',
      'save as template',
      'audience',
      'unsubscribe',
      'deliverability',
      'score',
      'image',
      'upload image',
      'photo',
      'picture',
    ],
    related: ['lists', 'tags-issues', 'settings', 'automations', 'sending-protections', 'deliverability'],
    blocks: [
      { kind: 'h2', id: 'compose', text: 'From template to draft' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Newsletters](/newsletters) and click New newsletter',
            detail:
              'Start from the empty canvas, or preview a template and choose one: weekly digest, fundraising appeal, event invitation, action alert, election day reminder, thank you or welcome email. Templates contain writing prompts that say what to put in each spot. Replace every prompt with your own text, and paste your own link into every button, before sending.',
          },
          {
            title: 'Design in the visual editor',
            detail:
              'Drag blocks from the Blocks panel onto the canvas, or click one to add it. Rearrange blocks by their drag handle, and use the plus button between blocks to insert one exactly where you want it. To change the words of a heading, paragraph or button, click them on the email and type. What you see is what subscribers get.',
          },
          {
            title: 'Name it clearly',
            detail:
              'The name is how you will find it on the Newsletters page and in its performance stats later. That page has a filter box for names and statuses, and you can click a column heading to sort.',
          },
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Personalize with merge fields',
        text: 'Drop a merge field like `{FirstName}` into your copy and each recipient sees their own value. The merge field buttons in the Customize panel insert one where your cursor is. A merge field is always formatted as one piece: making part of it bold makes all of it bold. Supported fields are `{FirstName}`, `{LastName}`, `{Name}`, `{Email}` and `{Phone}`. Add a fallback after a pipe for people missing that detail. `{FirstName|there}` becomes "there" when the first name is blank.',
      },
      { kind: 'h2', id: 'format-text', text: 'Type and format your text' },
      {
        kind: 'p',
        text: 'Click the words of a heading, paragraph or button on the email and type. The Customize panel keeps the size, color, alignment and spacing of the selected block. From the keyboard, press Tab until a block shows its **Edit** button, then press Enter to start typing at the end of its text. Press Escape when you are done.',
      },
      {
        kind: 'list',
        items: [
          '**Bold, italic and links work in paragraphs.** While you type in a paragraph, a small toolbar appears above it. Select words and click **B** or **I**, or press Ctrl+B or Ctrl+I (⌘B or ⌘I on a Mac). Headings and button labels are plain text.',
          '**Add a link.** Select the words, click the link button or press Ctrl+K (⌘K on a Mac), type the address and press Enter. You can leave out `https://`; it is added for you, and the line under the field shows the exact address. An email address such as `jo@example.org` becomes a link that writes an email to it. If no words are selected, the address itself is added as the linked text.',
          '**Links of buttons, images and social icons.** Type the address in the Customize panel. `https://` is added when the email is made, so `example.org/donate` works there too.',
          '**Change or remove a link.** Click inside the linked words and open the link field again. Change the address, or click **Remove link**.',
          '**Paste from Word or a web page.** Bold, italic, links and line breaks are kept. Fonts, colors, sizes and other formatting are removed, so the email keeps its own look.',
          '**Enter starts a new line** in a paragraph. In a heading or button label, Enter finishes editing.',
        ],
      },
      { kind: 'h2', id: 'undo', text: 'Undo a change' },
      {
        kind: 'p',
        text: 'Deleted a block by mistake? Click **Undo** in the bar above the email, or press Ctrl+Z (⌘Z on a Mac). **Redo** (Ctrl+Shift+Z, or ⌘Shift+Z on a Mac) puts the change back. Hover over either button to see which change it will undo or redo. The block that comes back is selected and flashes briefly.',
      },
      {
        kind: 'list',
        items: [
          '**Undo covers the design:** adding, deleting, duplicating and moving blocks, their text, and every setting in the Customize panel. It goes back up to 50 changes.',
          '**Typing in one field is one change.** Undo takes back everything you typed there at once, not one letter at a time.',
          '**In a text field, the keys undo your typing.** While your cursor is in a field or in the text on the email, Ctrl+Z undoes typing in that field only. Click outside the field, or press Escape, to undo whole changes again.',
          '**Undo is for this visit to the Content step.** It does not cover the HTML view, and it starts fresh when you go to another step or open the draft again.',
        ],
      },
      { kind: 'h2', id: 'autosave', text: 'Your draft saves itself' },
      {
        kind: 'p',
        text: 'Once you change something, the newsletter is saved as a draft a few seconds after you stop typing, and at least every 20 seconds while you keep going. The line next to **Save draft** says where things stand: **Unsaved changes**, **Saving…**, **Saved at** a time, or **Not saved** with the reason. A failed save is tried again after 30 seconds, and it does not interrupt you. If somebody schedules the newsletter while you still have it open, your changes are no longer saved automatically, so the schedule stays as it is. **Save draft** still saves them, but it also cancels the schedule: a message says so, and the newsletter is not sent until you schedule or send it again. If somebody else changes the draft while you have it open, your changes are not saved or sent, so their text is not replaced. The same applies if you send or schedule a newsletter that somebody else has scheduled in the meantime. A message says so, and your text stays on the page: copy what you want to keep, open the newsletter again and add it there. While you send or schedule, the fields are locked. A change that still arrives in that moment is not part of the email: it stays in the editor and is saved as a new draft. If you close the tab before your latest changes are saved, your browser asks before it closes. A newsletter you open and leave without changing is not saved, so it does not add an empty draft.',
      },
      {
        kind: 'p',
        text: 'Not ready to send? **Save draft** saves right away and closes the editor, and the newsletter waits on the [Newsletters](/newsletters) list as a **Draft**. Click its name to open it, or **Edit draft** (on the list row or on its page) to pick up where you left off in the editor. If you chose **Schedule for later** and picked a date and a time, the draft keeps them, but it is not sent at that time until you open it and schedule it. Creating and editing newsletters needs a desktop browser; on a phone you can still review drafts, view reports and send a finished draft.',
      },
      {
        kind: 'p',
        text: 'To delete a draft, open its row menu on the [Newsletters](/newsletters) list, or choose **Delete draft** on its page or in the editor’s **More actions** menu. The question names the draft. A deleted draft cannot be brought back, and the files attached to it are deleted with it. Keep your own copy of any file you still need. Only drafts can be deleted: for a scheduled newsletter, choose **Cancel schedule** first. A newsletter that was sent stays in the list with its report.',
      },
      { kind: 'h2', id: 'images', text: 'Add images' },
      {
        kind: 'p',
        text: 'Add an **Image** block, select it, and click **Upload image** in the Customize panel to pick a picture from your computer. You can also paste the address of an image that is already online into **Or paste an image address**. The same button works in automation emails. Wait until the upload has finished before you go to another step or save the draft. If you leave the editor during an upload, you are asked first, because the image would be lost.',
      },
      {
        kind: 'list',
        items: [
          '**JPEG, PNG or GIF only.** Many email programs do not show other formats such as WebP, HEIC or SVG, so those are refused. Save the picture as JPEG or PNG and try again.',
          '**Large photos are made smaller for you.** JPEG and PNG pictures wider than 1,200 pixels are resized, and every picture must end up at most 1 MB. A GIF is never changed, because that would stop its animation, so a GIF over 1 MB is refused.',
          '**Camera and location details are removed.** Photos from a phone often record where they were taken. The editor removes that information before the picture is uploaded.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'An uploaded image is public',
        text: 'Your subscribers’ email programs load the image without signing in, so anyone who has its address can open it. The address is long and random and is not listed anywhere. Once an image has gone out in an email, including a test email, it is kept for as long as your workspace exists and cannot be taken back, because the emails already sent still show it. An image that was never sent and that no newsletter, template or automation uses is deleted after 30 days. Deleting your workspace deletes every uploaded image.',
      },
      { kind: 'h2', id: 'templates', text: 'Save and reuse your own templates' },
      {
        kind: 'p',
        text: 'When a design is worth keeping, click **Save as template** on the Content step and give it a name. It joins the **Your templates** section of the Template step, live preview included, and is shared with everyone in your workspace; selecting it starts the next newsletter from that design. Choosing any template replaces the whole email design, so pplCRM asks first if you have already written something. Delete a template from its card when it has outlived its usefulness. Newsletters already created from it keep their content. A workspace can hold up to 50 saved templates.',
      },
      { kind: 'h2', id: 'audience', text: 'Choose the audience' },
      {
        kind: 'p',
        text: 'Audiences are built from your [lists](/help/lists) and refined with tags. Only lists of people are offered, because a newsletter cannot go to a list of households. Include the tags and issues you want, exclude the ones you do not (exclude always wins). When a tag and an issue have the same name, including it means the tag, and excluding it leaves out the people with either. If something you excluded no longer exists, for example a list that was deleted, the newsletter is not sent until you remove it from the audience. **People chosen** adds up the lists and tags as you adjust them. It is not the number of emails: only people who are subscribed in the newsletter’s campaign receive it. People without an email address, people marked do-not-contact and addresses that bounced are skipped, and somebody in more than one list or tag gets one email. The exact number is worked out when the newsletter sends.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Use a smart list to stay up to date',
        text: 'A smart list is checked again when the newsletter is sent. Everyone who matches on that day gets the email.',
      },
      { kind: 'h2', id: 'send', text: 'Send now or schedule for later' },
      {
        kind: 'p',
        text: 'Choose **Send now** or **Schedule for later**. The date and time you pick are in your workspace’s time zone, which is named below them. Scheduled newsletters usually go out within a few minutes of the time you choose. You can keep working and check progress in the top bar. While it is being sent, the newsletter’s own page shows how many emails have gone out.',
      },
      {
        kind: 'list',
        items: [
          '**Change a scheduled send**. Find the **Scheduled** newsletter in [Newsletters](/newsletters). Select **Cancel schedule** to return it to drafts, or open it and select **Send now**. Archiving its campaign also returns it to drafts, and it cannot be sent while the campaign is archived.',
          '**Send a draft from the list**. Click **Send…** and confirm. If the button is disabled, hover over it to see what’s missing. Check the audience, subject, content and your organization’s mailing address for the footer.',
          '**If a scheduled send is blocked**, the newsletter returns to drafts and you’ll get a notification explaining why. Check for a sending pause or failed deliverability check. At send time, pplCRM also checks that you’re using a verified domain or your workspace’s pplCRM address.',
          '**If pplCRM can’t start a scheduled send within 6 hours** of the time you chose, for example because of an outage, it doesn’t send the newsletter late. The newsletter returns to drafts and you’ll get a notification. Check that it is still up to date, then send it or schedule it again. This doesn’t affect a newsletter that is already being sent, or one you sent with **Send now**.',
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Newsletter or automation?',
        text: 'Newsletters are calendar-driven: you pick the time, and everyone in the audience gets the same issue. To email each supporter when *they* do something (join, donate, volunteer), use an [Automation](/help/automations) instead.',
      },
      { kind: 'h2', id: 'paused', text: 'If a newsletter is paused' },
      {
        kind: 'p',
        text: '**Paused** means sending stopped before it finished. This happens when the email provider keeps refusing part of the send after several automatic tries, when the send is interrupted repeatedly, or when your workspace is blocked from sending partway through, for example by a [sending pause](/help/sending-protections) or a failed subscription payment. The [Newsletters](/newsletters) list and the newsletter’s own page show about how many people are left. Nothing more goes out until you resume it.',
      },
      {
        kind: 'p',
        text: 'When a newsletter pauses this way, the person who created it and every workspace Owner and Admin get a notification and an email. They say which newsletter stopped, why, and what to do next.',
      },
      {
        kind: 'p',
        text: 'Choose **Resume sending** from the list or the newsletter report. The confirmation estimates how many people are left. To avoid sending duplicates, pplCRM skips anyone already emailed and anyone whose delivery it couldn’t confirm. If sending is still blocked, follow the instructions in the message before resuming.',
      },
      { kind: 'h2', id: 'resend', text: 'Resend to non-openers' },
      {
        kind: 'p',
        text: 'A sent newsletter’s page offers **Resend to non-openers**: one follow-up, only to the people who received it but never opened or clicked it, with a new subject line (required; a fresh angle beats a tweak). The text and the attached files stay the same; the resend’s own page lists the original’s files. Wait two to three days after the original so slow readers have had their chance, and know that each newsletter can be resent only once. Anyone who engages with the original before the resend goes out is dropped automatically. One caveat: Apple Mail marks many emails as opened on its own, so some quiet readers look like openers and will not receive the resend. For some older newsletters pplCRM no longer has the full list of who received them. A resend of those reaches fewer people, or is refused when nobody is left.',
      },
      {
        kind: 'p',
        text: 'After the send, the [Newsletters](/newsletters) page shows each campaign’s status, audience and open/click rates, with all-time totals (sent campaigns, deliveries, average engagement and bounces) summarized at the top. **View report** opens the full engagement report (it appears once a send is underway, since an unsent campaign has nothing to report), and each recipient’s profile lists the send under their **Newsletters** tab.',
      },
      { kind: 'h2', id: 'preflight', text: 'The deliverability check' },
      {
        kind: 'p',
        text: 'The **Review & send** step scores your email **0–100** for deliverability. **80 or higher** means you are good to go; **50–79** lists items worth fixing before you send; **below 50, sending is disabled** until the flagged items are fixed. Every finding shows the points it costs and how to fix it. A quick check runs as you edit; **Run full check** (also next to *Send test email* on the Content step) adds a spam-filter score and an AI review of the copy. See [Get your newsletters delivered](/help/deliverability) for what the checks look for and why. The check runs once more just before the first email goes out. If the newsletter fails it then, nobody is emailed, it returns to your drafts, and the person who sent it gets a notification and an email.',
      },
      { kind: 'h2', id: 'report', text: 'Read the engagement report' },
      {
        kind: 'p',
        text: 'The report opens with delivered, open rate, click rate and bounces, then breaks the send down: a delivery funnel (sent → delivered → opened → clicked), every bounced address with the provider’s reason and a hard/soft label plus a CSV export, an hour-by-hour chart of the first 48 hours, the top links clicked, and a comparison with the earlier sends in the campaign. Bounced addresses that belong to a person in your contacts link straight to their profile. The CSV export contains every bounced address, while the page lists up to 500. Before the send there is no report: the page lists what is left to do, such as choosing an audience or adding a subject, and shows the content. A rate shows “—” as long as no email has been delivered. During a send, or while it is paused, the numbers cover only the part sent so far.',
      },
      {
        kind: 'p',
        text: 'The **What to do next** panel turns the numbers into actions: **Create list of N clickers** snapshots everyone who clicked into a static list for the follow-up send, a link opens the [Inbox](/inbox), where you read the replies when your mailbox is connected, and the most engaged readers are listed by name. The side panels show the audience composition at send, unsubscribe and spam-report rates, and the email that went out; **View sent email** makes it larger. **Duplicate newsletter** starts the next send from a copy of this one.',
      },
      {
        kind: 'p',
        text: 'The copy is a new draft with the same content, sender and audience, including everyone you exclude. If this newsletter excludes a tag, an issue or a list that no longer exists, it cannot be duplicated, because the copy would go to people you left out. A resend cannot be duplicated either; duplicate the original instead.',
      },
      { kind: 'h2', id: 'compliance', text: 'The footer and opt-in rules' },
      {
        kind: 'list',
        items: [
          'Every newsletter goes out with a compliance footer — your organization’s name and mailing address, your footer disclaimer, an unsubscribe link and a small “powered by pplCRM” line — added automatically at send time. The design editor previews it beneath your blocks; it is not an editable block and cannot be removed. Anti-spam laws require the mailing address, so sending stays disabled until an administrator sets it under **Workspace → Organization**; the disclaimer text lives under **Workspace → Communications**.',
          'Set the default sender name and address here. The **From** address in the composer applies to both tests and the actual newsletter. Choose your workspace’s pplCRM address or an address on a verified domain. Clicking an email verification link alone won’t qualify a personal Gmail or Outlook address. If the **From** menu is missing, leave the fields unchanged to use the workspace default.',
          'With **double opt-in** enabled, people who subscribe through a web form must confirm by email before they receive newsletters. Someone who unsubscribed must always confirm by email, also with double opt-in off.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'An unsubscribe applies to your whole organization',
        text: 'A person who uses the unsubscribe link in any newsletter or automation email gets no more of either from you, from any campaign, including campaigns you create later. Their contact record stays, and shows **Unsubscribed from all email** with the date. You cannot subscribe them again, and importing, merging or copying subscriptions does not bring them back. They can do it themselves in three ways: with **Subscribe again** on the page the unsubscribe link opens, with one of your signup forms, or on their giving page. The first two send them an email with a link, and they are subscribed once they open it. Receipts, sign-in emails and form confirmations are still sent. When you unsubscribe a person yourself on their contact page, only that campaign stops.',
      },
      {
        kind: 'p',
        text: 'Before your first send you will also complete a couple of one-time verifications, and new Free workspaces ramp up gradually — see [Sending protections and verification](/help/sending-protections).',
      },
    ],
  },
  {
    id: 'sending-protections',
    category: 'outreach',
    title: 'Sending protections and verification',
    summary: 'Check what you need to verify before sending and why a newsletter might be paused.',
    keywords: [
      'verify domain',
      'verify phone',
      'sms code',
      'sending paused',
      'suspended',
      'bounce rate',
      'spam complaint',
      'warm-up',
      'daily limit',
      'deliverability',
      'anti-spam',
    ],
    related: ['newsletters', 'settings', 'forms', 'deliverability'],
    blocks: [
      {
        kind: 'p',
        text: 'Newsletters use shared sending infrastructure. Other senders can affect deliverability. Domain verification, sending limits and content checks reduce risk, but cannot guarantee inbox placement.',
      },
      { kind: 'h2', id: 'before-first-send', text: 'Before your first send' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Verify your sending domain',
            detail:
              'Add your sending domain in **Workspace → Domain verification**. If another workspace uses it, remove it there first. Copy the **4 required DNS records** to your DNS provider. If `email.yourdomain` is taken, select **use a different name** for **branded links** and try `links` or `go`. We recommend adding DMARC, but it’s optional. Select **Check DNS records**. Updates usually take minutes and can take up to 48 hours. Once verified, choose a **default From address** under **Workspace → Communications**. If you move from a paid plan to Free, pplCRM sets your verified domains up again for sending on Free. This normally takes a few minutes, and you can’t send from them until it is done. If it takes longer, select **Check DNS records** again.',
          },
          {
            title: 'Verify a mobile number',
            detail:
              'Under **Workspace → Communications → Sending phone verification**, enter a mobile number in Canada or the US and confirm the 6-digit SMS code. Numbers in other countries can’t receive it. One number per workspace, one time — required on every plan, because the sending reputation you share is shared by paying workspaces too.',
          },
        ],
      },
      { kind: 'h2', id: 'warmup', text: 'The Free-plan warm-up' },
      {
        kind: 'p',
        text: 'For the first **7 days**, a Free workspace can send up to **100 newsletter emails per day**. If a send is larger than the day’s remaining allowance, you’ll be told before anything goes out — narrow the audience or wait a day. After the first week the normal plan limits apply.',
      },
      { kind: 'h2', id: 'monthly-allowance', text: 'The monthly email allowance' },
      {
        kind: 'p',
        text: 'Every plan includes a monthly newsletter-email allowance tied to its subscriber bracket: **2×** your subscriber cap on Free, **6×** on Grassroots, and **8×** on Movement — enough for a weekly newsletter on the paid plans. The composer’s **Review & send** step shows exactly how much remains, and a send larger than the remainder is declined with the numbers and the reset date rather than partially sent. Emails sent by [automations](/help/automations) count toward the same allowance and limits. The allowance resets every billing month, and because growing your list moves you up a bracket automatically, it grows with your audience — see [Plans and billing](/help/settings).',
      },
      { kind: 'h2', id: 'subscriber-cap', text: 'The Free-plan subscriber limit' },
      {
        kind: 'p',
        text: 'The Free plan includes up to **1,000 email subscribers**, and the limit is enforced at send time: while your workspace has more than 1,000, newsletter sends are blocked — the composer says so on **Review & send** instead of surprising you with an error. Nothing is deleted: your contacts all stay, and the block lifts the moment you have 1,000 subscribers or fewer, or you upgrade. A person counts once if they are subscribed in at least one campaign that isn’t archived. Contacts who never subscribed, people who unsubscribed, do-not-contact records and suppressed addresses don’t count.',
      },
      { kind: 'h2', id: 'content-check', text: 'The content check before every send' },
      {
        kind: 'p',
        text: 'Every newsletter gets a **deliverability score** from 0 to 100. A score **below 50** blocks sending on all plans. From **50 to 79**, you can send with a warning. See [Get your newsletters delivered](/help/deliverability).',
      },
      {
        kind: 'p',
        text: 'The score reflects content checks, an optional spam filter score and an AI review for suspected scams and policy violations. Anthropic processes the newsletter content alone whenever you run a check and again at send time. See the privacy policy for provider details.',
      },
      {
        kind: 'p',
        text: 'You can send community, political and non-profit updates, including fundraising appeals, auctions and event promotions. Unrelated commercial advertising isn’t permitted.',
      },
      { kind: 'h2', id: 'pauses', text: 'Automatic pauses' },
      {
        kind: 'list',
        items: [
          'If more than **5%** of messages in a send **hard bounce**, sending pauses automatically, including any send in progress. Once the pause is lifted, [resume the newsletter](/help/newsletters) where it stopped.',
          'If a send’s **spam-complaint rate passes 1%**, the account is suspended pending a human review.',
          'A high proportion of **undeliverable addresses** in a contact import can pause sending pending review. During import, pplCRM checks each domain and suppresses addresses on invalid or disposable domains. See [Import from CSV](/help/import).',
        ],
      },
      {
        kind: 'p',
        text: 'When this happens, every workspace Owner and Admin gets a notification and an email that say what was paused, why, and what to do next. If one newsletter caused it, the person who created that newsletter is told too. Nobody can sign in to a suspended account, so the email is how you find out.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Reduce the risk of a sending pause',
        text: 'Only email people who opted in through your [forms](/help/forms), events, or sign-ups. Purchased or scraped lists bounce hard and get reported — the tripwires exist precisely to catch them. If your sending was paused and you believe it’s a mistake, contact support.',
      },
      { kind: 'h2', id: 'plan-features', text: 'Plan-gated features' },
      {
        kind: 'p',
        text: 'Some features are enforced by plan: forms, donations, automations, lists, volunteer management (teams and events) and API access (including Zapier) need **Grassroots** or higher; the shared inbox (mailbox sync) needs **Movement**; canvassing, deliveries and the volunteer app need the **Campaign add-on**. Moving to a smaller plan turns off what it doesn’t include. When that closes the shared inbox, synced email is scheduled for deletion 30 days after the downgrade (see [Plans and billing](/help/settings)). See your options under [Workspace → Billing](/workspace/billing).',
      },
    ],
  },
  {
    id: 'deliverability',
    category: 'outreach',
    title: 'Get your newsletters delivered',
    summary: 'Check your newsletter before sending and learn how your mailing list affects delivery.',
    keywords: [
      'spam',
      'junk',
      'inbox',
      'deliverability',
      'images',
      'subject line',
      'dmarc',
      'postmaster',
      'score',
      'preflight',
      'open rate',
    ],
    related: ['newsletters', 'sending-protections', 'forms', 'lists'],
    blocks: [
      {
        kind: 'p',
        text: 'Mail providers consider your sending reputation and how recipients respond to previous emails, including opens, clicks, replies, deletions and spam reports. Start with a verified sending domain and a list of people who asked to hear from you.',
      },
      { kind: 'h2', id: 'foundation', text: 'Sender verification and reputation' },
      {
        kind: 'list',
        items: [
          '**Verify your sending domain.** Authentication helps Gmail and Outlook check that you’re authorized to send from that domain.',
          '**Add a DMARC record.** It is optional for verification but Gmail, Yahoo and Microsoft require it of bulk senders; even a monitor-only policy (`p=none`) counts. Your DNS checklist under **Workspace → Domain verification** shows the record.',
          '**Keep your identity steady.** Same from-name and address every send, a regular cadence, and no sudden jumps in volume.',
          '**Monitor spam reports.** Add your domain to Google Postmaster Tools at `postmaster.google.com`. Aim for a spam rate below 0.1% and keep it under 0.3%.',
        ],
      },
      { kind: 'h2', id: 'list-quality', text: 'Keep your mailing list up to date' },
      {
        kind: 'list',
        items: [
          'Only email people who **opted in** through your [forms](/help/forms), events or sign-ups. Purchased and scraped lists bounce hard, get reported, and trip the automatic pauses.',
          'Unsubscribes and bounces are honored automatically, also after you import the person again.',
          'Consider **double opt-in** on public forms, and rest people who have not opened anything in months; mailing the unengaged drags down delivery for everyone else on your list.',
        ],
      },
      { kind: 'h2', id: 'content', text: 'Content habits the check scores' },
      {
        kind: 'list',
        items: [
          '**Subject:** sentence case, under ~70 characters, no stacked exclamation marks or currency symbols, and never a fake “Re:”.',
          '**Body:** keep the HTML under ~100KB (Gmail clips beyond that and hides your footer), and keep a healthy balance of real text to images. A plain-text version is generated automatically for every send.',
          '**Images:** upload JPEG, PNG or GIF files (see [Create and send a newsletter](/help/newsletters)) or use regular `https://` addresses, keep each comfortably under 200KB where you can, and give every image alt text — that is what people see while images load or stay blocked.',
          '**Links:** link real destinations on domains you control — no URL shorteners, no bare IP addresses, and make the visible text match where the link goes.',
          '**Finished content:** every button, linked image and social icon must go to a real page, not `#`, `example.com` or a social network’s home page, and every template writing prompt and placeholder (such as “Your name”) must be replaced. Either problem alone keeps the score below 50, so the newsletter cannot be sent until you fix it.',
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Test before the big send',
        text: 'Use **Check deliverability** and **Send test email** on the Content step, and read the test in Gmail and Outlook. Small copy fixes before a send are worth more than any amount of analysis after it.',
      },
      { kind: 'h2', id: 'the-check', text: 'How the deliverability check scores you' },
      {
        kind: 'p',
        text: 'The check starts at 100 and subtracts points per finding, each shown with its cost and fix. **80+** is ready to send, **50–79** is worth fixing first, and **below 50 sending is disabled**. The full check adds a spam-filter (SpamAssassin) score and an AI read of the copy that flags deceptive patterns — manufactured urgency, misleading claims, look-alike links — and content outside the acceptable-use policy. Fundraising appeals, donation asks, auctions and event promotion are all normal newsletter content here; unrelated commercial product blasts and anything phishing-shaped are not.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'A good score is not a delivery guarantee',
        text: 'The score covers what can be checked before sending. Reputation and engagement — built over many sends to a clean list — remain the larger factors, which is why the [sending protections](/help/sending-protections) watch bounces and complaints after every send.',
      },
    ],
  },
  {
    id: 'inbox',
    category: 'outreach',
    title: 'The shared inbox',
    summary: 'Read and reply to messages from your shared inbox and find conversations on a contact’s profile.',
    keywords: [
      'inbox',
      'email',
      'reply',
      'conversation',
      'response time',
      'sla email',
      'correspondence',
      'gmail keys',
      'sync',
      'attachments',
      'spam',
      'old emails',
      'history',
      'images blocked',
      'show images',
      'tracking',
      'compose',
      'formatting',
      'write email',
    ],
    related: ['dashboard', 'person-profile', 'shortcuts', 'settings'],
    blocks: [
      {
        kind: 'p',
        text: 'Open a conversation in the [Inbox](/inbox) to see the contact’s tags, issues and profile link on the right. You can also read the conversation on the **Emails** tab of their profile.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'The shared inbox is a Movement feature',
        text: 'Gmail and Microsoft mailbox connections require **Movement**. The demo includes a sample inbox. Moving to Grassroots or Free locks the inbox and stops sync. Synced copies are scheduled for deletion **30 days** after the downgrade. Upgrade before deletion to keep them. See [Plans and billing](/help/settings).',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'The Inbox belongs to your active campaign',
        text: 'Each campaign connects its own mailbox and has its own Inbox. Connect a Google (Gmail) or Microsoft (Outlook) account while a campaign is active and its mail syncs into that campaign; switch campaigns (from the avatar menu) and both the connected account and the visible mail switch with it. Connect a separate account under each campaign that needs one. Connecting under one campaign never touches another’s.',
      },
      { kind: 'h2', id: 'workflow', text: 'A healthy inbox rhythm' },
      {
        kind: 'list',
        items: [
          'Answer oldest first. Each open conversation in the Inbox that nobody has replied to shows a **response target** label with the time left to reply (it turns amber as the deadline nears, red once it’s overdue), and the [Dashboard](/dashboard) rolls breaches up into a status.',
          'Scan the list by status. Each row carries a chip: **Unassigned** (needs an owner), the assignee’s first name (**You** when it is yours; hover for the full name), or **Closed**. The **Mine** and **Unassigned** folders leave the chip off, since the folder already says who owns every row. Assigning a conversation to a teammate notifies them in-app and by email (each tunable in their personal notification settings); assigning to yourself stays silent. You can assign a conversation only to people who can open its campaign. A conversation you are reading stays open after you assign it, also when the open folder no longer lists it.',
          'Find a conversation. Type part of a sender’s name, their email address or the subject in the box above the list. It searches every email in the open folder, not only the ones on screen, and a `*` stands for any text. In **Sent**, **Outbox** and **Drafts** it also finds the address you wrote to. It does not search the text of the emails, and opening another folder ends the search.',
          'Watch your own queue. The **Inbox** entry in the sidebar carries a badge with the open conversations assigned to you — the same count as the **Mine** triage folder.',
          'Stars are shared. Starring a conversation (or pressing `s`) marks it for everyone who can open its campaign, and it appears in their **Starred** folder too. Unstarring it removes it for everyone.',
          'Deleting moves a conversation to **Trash**, where it can be restored. Deleting it again from Trash removes it from pplCRM for good, so pplCRM asks first. The copy in your connected mailbox is not affected, and a later sync does not bring the email back. Mail you deleted in Gmail or Outlook is listed in Trash too. **Restore** puts it back in the inbox here (or in Sent, if you sent it), but it stays deleted in your mailbox.',
          'Marking a conversation done or moving it to **Trash** shows a message with an **Undo** button for a few seconds. **Undo** puts the conversation back where it was. The message stays while your pointer is on it.',
          'Drafts are private. Your **Drafts** folder holds only the messages you started, and nobody else can open, change or delete them. Comments are shared with everyone who can open the conversation; a comment can be deleted by the person who wrote it, or by an administrator or owner. A comment you typed but did not post is kept with its email while pplCRM stays open in this tab, and the email shows **Not posted yet**.',
          'Handle several conversations together. Tick the circle beside each one, or the circle at the top of the list to tick all that are loaded. The bar above the list then offers **Assign**, **Done** and **Delete** for all of them. In **Trash** it offers **Restore** and **Delete forever**. Assigning a group sends your teammate one notification, not one for each email. Viewers do not have these circles.',
          'The folder list on the left is open on wide screens. The **«** button in its header closes it to a strip of icons, and your choice is remembered on this browser. Drag its right edge to make it wider or narrower; double-click the edge to go back to the normal width. On smaller screens it is always a strip; hold the pointer over it to read the folder names.',
          'The panel with the person’s details starts as a narrow strip on smaller screens. Open or close it with the arrows at its top. Your choice is remembered on this browser.',
          '**Sync now** pulls new mail. It says when the sync is finished, or which mailbox could not be synced; the line beneath it shows when you last synced the active campaign’s inbox.',
          'While replies are sending, the top bar shows a sending indicator with a count; you can open other pages meanwhile, but keep the browser tab open. If a send fails after you left the inbox, the text is saved in **Drafts**.',
          'Notifications alert you to activity that needs you. Tune them under **Settings** in the avatar menu.',
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Inbox keyboard shortcuts',
        text: 'Press `c` to compose, `r` to reply, `e` to mark done, `s` to star or `#` to delete. Use `j` and `k` to move between messages and `x` to select the open one. While emails are selected, `e` and `#` act on all of them. Press `?` in the inbox or see [Keyboard shortcuts](/help/shortcuts) for the full list.',
      },
      { kind: 'h2', id: 'write', text: 'Write a message' },
      {
        kind: 'p',
        text: 'Type a name or an email address in **To** and pplCRM suggests people from your records. Choose one with the arrow keys and `Enter`, or click it. **Cc** and **Bcc** appear when you press their buttons. When you reply, **Send and mark done** sends the answer and closes the conversation in one step.',
      },
      {
        kind: 'p',
        text: 'The composer has a formatting toolbar: undo and redo, font and size, bold, italic, underline, strikethrough, quote, text color, alignment, numbered and bulleted lists, attachments, links and images. Press `Ctrl+K` (`⌘K` on a Mac) to add a link to the selected text. Paste a PNG, JPEG or GIF image, or drop one on the message text, to put it in the message itself. To attach files, use the attachment button or drag the files onto the compose window: a dashed outline shows where they will go. Any file dropped outside the message text, and any file that is not an image, is attached. One email can carry up to 10 files, 25 MB together. Alignment, font, size and color are written into the message as inline styles, which most email programs show. On a phone the toolbar is hidden and you write plain text.',
      },
      {
        kind: 'list',
        items: [
          '**Reply** goes to the address in the sender’s Reply-To header when the email has one, otherwise to the sender. **Reply all** also includes everyone else on the email, minus you and the campaign’s connected mailbox. If pplCRM cannot load the other recipients, **Reply all** does not open and offers **Try again**. Both quote the original message beneath an “On <date>, <sender> wrote:” line, and both stay in the original conversation, in your mailbox and in the recipient’s. A reply saved as a draft remembers the email it answers, so it stays in that conversation when you send it later.',
          'A reply or forward is sent from the mailbox of the campaign that received the email, also when you have selected another campaign. The compose window shows the mailbox it sends from, and the campaign when there is more than one. If you save the answer as a draft, it is in the **Drafts** folder of that same campaign.',
          '**Answered emails are marked.** Once a reply or forward is sent, the original shows a reply or forward icon in the list (hover it for who and when) and a line in its header such as “Sam replied on Dec 21, 3:04 PM”. Replies written in Gmail or Outlook directly count too and read “Replied from the mailbox”; forwards are marked only when they are sent from pplCRM.',
          '**Forward** includes the original message with its sender, date, subject and recipients. Its attachments are not forwarded, and images in a quoted or forwarded message are left out.',
          'Saved drafts keep the text, and any unfinished address in To, Cc or Bcc, but not attached files. If you open another email or another page while you are writing, pplCRM saves your text in **Drafts** first. It asks before it closes the composer when files are attached.',
          'The **X** closes the compose window. If you have unsaved changes, pplCRM asks whether to save or discard them; discarding keeps the draft as it was last saved. To delete a saved draft, use the bin button in the compose window.',
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Where the response target comes from',
        text: 'Administrators set the response target for emails in working hours (plus the working days and business hours that count) under **Workspace → Service levels**. See [The dashboard and response targets](/help/dashboard).',
      },
      { kind: 'h2', id: 'remote-images', text: 'Remote images are blocked until you ask for them' },
      {
        kind: 'p',
        text: 'Many emails contain images stored on the sender’s server. Loading one can tell the sender that you opened the email. pplCRM blocks these images until you choose to load them. Images attached inside the email still appear. Remote fonts, stylesheets, video and audio never load.',
      },
      {
        kind: 'list',
        items: [
          '**Show images** loads the remote images in the open email. They are blocked again after you reload the page.',
          '**Always show from** a sender loads remote images in every email from that exact From address, on any device you sign in on. It applies only to you, not to the rest of your team.',
          '**Stop always showing** appears in emails with remote images from a sender you chose. It blocks that sender’s images again.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'A From address can be forged',
        text: 'pplCRM compares the From address only. If someone forges the address of a sender you always show, the images in the forged email load too.',
      },
      {
        kind: 'p',
        text: 'The email is shown in a separate frame on a white background, in the dark theme too. It cannot run scripts or change the rest of the page. Links open in a new tab. While the keyboard focus is inside the email, the inbox shortcuts do not work; click outside the email to use them again.',
      },
      { kind: 'h2', id: 'connect-mailbox', text: 'Choose which mailbox to connect' },
      {
        kind: 'p',
        text: 'An Admin or Owner connects the mailbox under **Workspace → Email sync**. Connect your team’s shared address, such as casework@. **Everyone with access to this inbox can read its mail**, including Viewers, so don’t connect your personal email unless it’s shared by the whole team. Your colleagues use their own pplCRM logins and don’t need the password of the mailbox.',
      },
      {
        kind: 'p',
        text: 'Sign in at Google or Microsoft **as the shared address**, not as yourself. pplCRM then shows the address you signed in to, and warns you if it is also your own pplCRM login. No mail is synced until you select **Connect this mailbox**. **Cancel** connects nothing. You have one hour to answer; after that, connect again. When you reconnect the mailbox the campaign already has, pplCRM doesn’t ask.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Microsoft 365 shared mailboxes',
        text: 'A shared mailbox in Microsoft 365 normally has no sign-in of its own, so you can’t choose it on the Microsoft sign-in page. Ask your Microsoft 365 administrator to let the address sign in, which may need a licence. Then connect it here as that address.',
      },
      { kind: 'h2', id: 'what-syncs', text: 'What syncs, and what doesn’t' },
      {
        kind: 'p',
        text: 'Connecting a mailbox pulls **the last 48 hours** of Inbox, Sent, Trash and Spam, and everything after that arrives as it lands. It deliberately does not import your archive: mail from months ago has already been dealt with, and importing it would drop thousands of already-handled messages into your open queue on day one. Connecting takes seconds rather than hours as a result. Your old mail stays where it is, in your mail client.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Attachments download when you open them',
        text: 'Small files come across during the sync so messages render complete. Anything larger is listed with its name, type and size, and is fetched the first time someone opens it — then kept, so the second open is instant and the file survives the original message being deleted. If the mailbox has since been disconnected, or the message deleted upstream, an unopened attachment can no longer be retrieved and the inbox says so. An attachment larger than 100 MB is not fetched: the inbox says so, and you get the file by opening the message in your mail program.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Spam is visible but never opened',
        text: 'Messages your mail provider flagged as spam still sync, so a wrongly-flagged supporter is not invisible to you — you see the sender, subject, body and what was attached. Their images are never shown and their attachments are never downloaded, because pulling junk-mail payloads onto our servers would mean storing and serving whatever is in them. If a spam message is genuine, move it out of spam in your mail client; it returns here on the next sync with everything available.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Archiving in your mail client tidies up here too',
        text: 'When you archive a message, move it to another folder, or let a rule file it, it leaves this inbox on the next sync — the same tidy-up, in both places. What you added here is not thrown away with it: comments, the person it was assigned to, its open or closed status and its star all stay on the message, and any link to it (an assignment email, a mention, an activity entry) still opens it. An assigned or starred message also stays on **Assigned to me** and **Favourites**, so archiving it upstream never quietly clears somebody’s list. Messages that left the mailbox and that nobody here ever commented on, assigned, closed or starred are cleaned up after 90 days.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Re-syncing',
        text: '**Re-sync recent mail**, under the mailbox settings, resets the sync position and pulls the last 48 hours again. It is for when a sync failed or looks incomplete. Older mail already in your inbox is untouched.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Disconnecting a mailbox',
        text: '**Disconnect**, under the mailbox settings, stops receiving and sending through that mailbox. The question that follows has one checkbox: tick it to also delete the emails that were synced from the mailbox. Without it they stay in pplCRM. **Cancel** changes nothing.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'When a mailbox must be reconnected',
        text: 'Google or Microsoft can stop giving pplCRM access to a mailbox, for example after a password change or when someone removes the access. Syncing then stops. Every Admin and Owner gets an email and an alert in the bell menu, the Inbox shows a notice to everyone who uses it, and the mailbox settings show **Reconnect this mailbox**. Only an Admin or Owner can reconnect it. Mail already in your inbox here is kept. The link in the alert opens the settings of the mailbox that needs it. If you have more than one campaign, the settings name the campaign of the mailbox. Press **Reconnect** and sign in to the same account. Syncing starts again with the last 48 hours of mail, so messages that arrived earlier while the mailbox was disconnected stay only in your mail client. A short outage at Google or Microsoft does not need this: pplCRM tries again by itself.',
      },
    ],
  },
  {
    id: 'automations',
    category: 'outreach',
    title: 'Automations',
    summary: 'Run a series of emails and actions automatically when somebody signs up, donates or takes a shift.',
    keywords: ['automation', 'workflow', 'trigger', 'steps', 'follow up', 'drip', 'automatic'],
    related: ['newsletters', 'events-shifts', 'tasks'],
    blocks: [
      {
        kind: 'p',
        text: 'Use [Automations](/automations) to send each volunteer a reminder before their shift or thank a donor after a gift. The list shows what starts each automation, the steps it runs, how often it ran in the last 30 days and the result of the last run. To send one update to a group at a scheduled time, use a [newsletter](/help/newsletters).',
      },
      { kind: 'h2', id: 'recipes', text: 'Start from a recipe' },
      {
        kind: 'p',
        text: 'Select **New automation** and start with a trigger or choose a template. Templates open as drafts. Review the emails and timing, then select **Save and activate**.',
      },
      {
        kind: 'list',
        items: [
          '**Welcome new supporters** sends three emails over two weeks and stops if the recipient donates.',
          '**Thank every donor** sends a thank-you the same day and creates a task to write a personal note.',
          '**Follow up after a shift** thanks volunteers and sends the next invitation.',
          '**Re-engage quiet supporters** sends a second email only if the recipient didn’t open the first. The sequence stops when they engage.',
        ],
      },
      { kind: 'h2', id: 'anatomy', text: 'Anatomy of an automation' },
      {
        kind: 'list',
        items: [
          '**Trigger** determines when a person enters the automation. Options include form submission, contact creation, a new tag or list membership, a donation, a billing event, a shift status change, an event registration, a newsletter sign-up or opt-out, or a campaign date. You can limit registrations to one event. **Invoice for your plan** is about your own pplCRM plan: it runs when an invoice is paid or its payment fails, and enrolls the contact who has the same email address as your workspace owner. **Person created** runs for every new contact: from a form, an event or volunteer sign-up, an import, a manual add, a volunteer who adds them at the door, or a volunteer link. Somebody who was already in your database does not count as new. A delivery enrols the person who requested the sign. **List joined** works with lists you add people to by hand; smart lists and lists of households are not offered. A shift can start an automation when it is marked attended, no-show or cancelled. **Supporter goes quiet** uses the number of days since the last open or click of a newsletter or an automation email, from 7 to 730. Opens and clicks of automation emails are kept for 90 days. For a task that passes its resolution target, the linked person can enter at most once a week. Tasks created by automations don’t count.',
          '**Campaign date arrives** enrolls everyone on a list of your choosing a set number of days before a campaign’s end date — countdown reminders, election-day sends. It needs all three parts (the campaign, the days-before number, the list) before it can be activated, and it reads the campaign’s end date again every hour, so moving the date moves the send with no edit here. Each person on the list is enrolled once, on that day, from 8:00 AM in your workspace’s time zone. If the automation could not run that day, or you activated it a day or two late, it still enrolls them up to two days later. It never enrolls anyone after the campaign’s end date has passed.',
          '**Steps**: what happens, in order. Add a **Wait**, **Send email**, **Add tag**, **Add to list** (a static list — smart lists compute their own members), **Create task**, or **Notify team** at any insertion point; waits and actions can be mixed in any order. A wait can be at most 365 days. **Notify team** alerts one person in your workspace: whoever you choose, or the automation’s owner (the person who created it). The notification names the contact and opens their page; you can add a message of your own. If that person’s account is deactivated, the step fails and **Recent runs** says so. **Create task** can assign the task to a colleague, who is notified, and set how many days later it is due. If that colleague’s account is deactivated, the task is created without an assignee and says so. A contact an automation adds to a static list also fires any **List joined** automations watching that list. A tag an automation adds also starts the **Tag added** automations for that tag, but only if the contact did not have the tag yet. An automation never starts itself again with a tag it adds.',
          '**Email conditions**: from the second email on, a Send email step can be gated on what the person did with the previous email in the sequence, for example **Only if they didn’t open the previous email**. Put a Wait before a conditioned email so people have time to engage; a skipped step shows as a neutral **Skipped** with the reason.',
          '**End early when** sets sequence goals on the right rail: end the sequence the moment they donate, open any email in it, or click any email in it. Someone who converts stops getting the rest of the asks. A gift counts from the moment it is entered in pplCRM, so a cheque dated last week and entered today also ends the sequence.',
          '**Only enroll if** sets optional conditions, on the right. Select **All of these** if a person must match every condition, or **Any of these** if one is enough. With no conditions, everyone the trigger applies to enters.',
          '**Status** is shown beside the name. **Draft, not running yet** means the automation has never been switched on. **Running** means it runs every time the trigger fires. **Paused** means it was switched off: nobody new enters. People who are part-way stay where they are and continue when you turn it on again. To pause a running automation, turn off its switch in the settings on the right and save, or use the switch in the list.',
        ],
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Clicks beat opens',
        text: 'Apple Mail opens many emails automatically for privacy, so "opened" counts too many and "didn’t open" reaches fewer people than truly went quiet. When a click is a realistic ask, prefer click-based conditions and goals; they are the reliable signal.',
      },
      { kind: 'h2', id: 'first', text: 'Example automation' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Open [Automations](/automations) and click New automation',
            detail:
              'Choose a recipe, or choose what starts the automation. The triggers are listed under three headings.',
          },
          {
            title: 'Build the sequence',
            detail:
              'Use the + between steps to add a wait, an email, a tag, a task, or a team notification. To reorder a step, drag it by its handle or use its **Move up** and **Move down** buttons. Steps run top to bottom. The first step runs within about 10 minutes of the trigger, and the same is true for the step after a wait.',
          },
          {
            title: 'Name it, then select Save and activate',
            detail:
              'The name is how the list and the Activity log refer to it. Once it is running, it watches for the trigger. To finish later, select **Save draft**: a draft does nothing until you open it and select **Save and activate**. An automation needs at least one step, and every step must be finished: an email needs a subject and a message, and a tag or list step needs its tag or list. A step that is not finished says what is missing. If something is missing when you activate, a message says what, and nothing is saved.',
          },
        ],
      },
      {
        kind: 'p',
        text: 'To use another trigger, select **Change** next to the current one. **Keep current trigger** closes the list without a change. If you remove a step by mistake, select **Undo** in the message that appears: the step comes back in its place with its content. To delete the automation, open the ⋯ menu beside the buttons and select **Delete automation**.',
      },
      {
        kind: 'p',
        text: '**Design email** on an email step opens the email over the whole page. **Done** closes it and keeps your changes; save the automation to store them. The Escape key also closes it. If you changed the email, you are asked first, and **Discard changes** puts the email back as it was. **Preview text** is the line many inboxes show after the subject.',
      },
      {
        kind: 'p',
        text: '**Send test email** on an email step, or in the email designer, sends the email to your own account address with your name filled in. It sends what is on the page, also when you have not saved it. Its unsubscribe link unsubscribes nobody. A workspace can send 20 test emails an hour, newsletters included.',
      },
      {
        kind: 'p',
        text: '**Recent runs** on the automation’s page shows each step that ran, for whom and when, and the full reason if it failed. Select a name to open that person.',
      },
      {
        kind: 'p',
        text: 'If the editor cannot load an automation’s steps, it says so where the steps would be and offers **Try again**. You can still save the name, trigger and settings while the steps are missing from the page; that save leaves the stored steps exactly as they are.',
      },
      {
        kind: 'p',
        text: 'The settings and the steps are saved together. If a save is refused, nothing changes: the automation keeps its earlier settings and steps, and your edits stay on the page so you can correct them and save again.',
      },
      { kind: 'h2', id: 'consent', text: 'Consent and sending limits' },
      {
        kind: 'p',
        text: 'Check **Email type** in the workflow settings. Most triggers set it automatically.',
      },
      {
        kind: 'list',
        items: [
          '**Relationship** emails respond to something a person did, such as submitting a form, registering for an event or shift, requesting a yard sign or making a donation. They can reach someone who never subscribed to your newsletter.',
          '**Marketing** emails go only to subscribers. Enter your mailing address under **Workspace → Organization** before sending. **Supporter goes quiet** always counts as marketing.',
        ],
      },
      {
        kind: 'p',
        text: 'Tag added, List joined, Person created, New subscriber and Campaign date arrives default to marketing. Switch to relationship only when the emails directly answer the person’s own request or action.',
      },
      {
        kind: 'p',
        text: 'For both types, pplCRM skips unsubscribed contacts, bounced addresses and anyone marked do-not-contact. It also skips an address that is the second email address of a contact marked do-not-contact, or of a contact who has unsubscribed, unless the person receiving the email has subscribed. Check **Skipped** in the run for the reason.',
      },
      {
        kind: 'p',
        text: '**New unsubscriber** can send one final email, also to a person who unsubscribed from all your emails. Unsubscribing again won’t trigger another. This exception never applies to hard bounces, spam reports or contacts marked do-not-contact.',
      },
      {
        kind: 'p',
        text: 'Every automation email includes an unsubscribe link and counts towards your monthly allowance and sending limits. If sending is paused when the step starts, the step waits and retries.',
      },
      {
        kind: 'p',
        text: 'Each **Send email** step is held to the same [deliverability score](/help/deliverability) as a newsletter. An email that scores **below 50** is not sent. A common cause is a button that goes nowhere or template text you have not replaced. You cannot save such an email in an automation that is on, or turn that automation back on from the list. The full check, including the AI review, runs when the step is first due. If the email is blocked then, **Recent runs** shows the reason and the people at that step wait. After you correct the email, they receive the corrected version, usually within an hour. **Notify team** steps are not checked.',
      },
      {
        kind: 'p',
        text: 'In **Recent runs**, the status stays **Queued** until handoff to the mail provider, then changes to **Success**, **Skipped** or **Failed**. If a recipient unsubscribes or sending stops while the email is queued, the message is dropped and marked **Skipped**.',
      },
      { kind: 'h2', id: 'enrolled', text: 'Who’s enrolled' },
      {
        kind: 'p',
        text: 'The Enrolled contacts tab shows who is moving through the sequence and where they are. It lists 50 contacts at a time, newest first; use **Previous** and **Next** to see the others. The totals count everyone. Enrollment is per contact. Someone already in the sequence isn’t enrolled twice by the same trigger.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Every run is logged',
        text: 'Each step an automation runs is written to the Activity log, and the last run shows on the list. A failure names the step that failed, so you can see exactly where to look.',
      },
    ],
  },
];
