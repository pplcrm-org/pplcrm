# 06 Email, SMS and mailbox synchronisation

Agent 06. Code examined: commit `6cc9539ea`. Paths starting with `BE/` mean `apps/backend/src/app/`; `FE/` means
`apps/frontend/src/app/experiences/`.

## 1. Scope and method

Newsletters (compose, preflight, audience, send, resend, scheduled send, webhook, statistics, unsubscribe, images,
attachments), automation and transactional email, sending guards, the shared inbox (list, drafts, replies, attachments,
body storage), Gmail and Outlook synchronisation, SMS, notifications.

Method: the invariants in section 2 were written first. The code was then read from the page or the provider event to the
stored row and back, for normal work, retry, duplicate delivery, two runs at once, a stop between two steps, and moved,
deleted or merged records. Every suspicion was checked against database constraints, triggers, callers, comments, tests,
the project skills and the earlier reviews (`REVIEW*.md` and the repair report). All providers were faked. No network was used.

Paths that the earlier reviews do not mention: more than one person matching a sender's address in the inbox list; what
happens after support lifts a pause; an attached newsletter file that cannot be read; the body of a message that leaves
Spam; picture parts without a file name; the format of pictures in outgoing inbox mail; the size of newsletter files.

## 2. Business invariants checked

| Invariant                                                                                                      | Where enforced                                                                                          | Result                                                             |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| A newsletter batch is not sent twice after a retry or a stopped worker                                         | `BE/lib/jobs/newsletter-send-state.ts` (claim on the job row, delivered position on the newsletter row) | Holds, apart from the accepted single repeat inside one HTTP retry |
| A refused batch is sent again, a batch with an unknown outcome is not                                          | `NewsletterSendError.deliveryUnknown`, `markClaimFailed`                                                | Holds                                                              |
| Each address receives a newsletter once                                                                        | `distinctOn('persons.email')`, paging by address                                                        | Holds                                                              |
| Only subscribed people who are not suppressed and not do-not-contact are included; excluded lists and tags win | `BE/lib/newsletter-audience.ts`                                                                         | Holds                                                              |
| What the author attached is in the email                                                                       | `buildNewsletterAttachments`                                                                            | Broken: A06-3, A06-7                                               |
| Personal values are escaped in HTML and not in plain text                                                      | `newsletter-render.ts`, `automation-render.ts`                                                          | Holds                                                              |
| A webhook event is applied once; a failed consent step is delivered again                                      | unique event id, one transaction, 503 answer                                                            | Holds                                                              |
| Totals of a newsletter agree with its events                                                                   | `newsletter-statistics.ts`                                                                              | Broken for late unsubscribes: A06-8                                |
| An unsubscribe has the scope the product promises                                                              | token scope, campaign subscription                                                                      | Holds inside pplCRM; see A06-9 for SendGrid's own list             |
| A pause that support has reviewed and lifted stays lifted until something new happens                          | `send-guards.ts`                                                                                        | Broken: A06-2                                                      |
| A sync position moves only after its messages are stored                                                       | checkpoint for each folder plus the retry list                                                          | Holds                                                              |
| An expired delta position leads to a bounded new read                                                          | 410 handling, page limit with a stored continuation                                                     | Holds                                                              |
| A mailbox that was disconnected or replaced during a sync receives nothing more                                | `MailboxSyncRun`                                                                                        | Holds                                                              |
| Each message is stored once, and the list shows each stored message once                                       | advisory lock for each message; list query                                                              | Storage holds. List broken: A06-1                                  |
| What a message contains can be opened after it left Spam                                                       | ingester, body reader                                                                                   | Broken: A06-4                                                      |
| Every part of a message is stored or at least listed                                                           | `parseGmailParts`                                                                                       | Broken: A06-5                                                      |
| The recipient of an inbox email sees what the sender sees                                                      | send route                                                                                              | Doubtful for pictures: A06-6                                       |

## 3. Findings

### A06-1 The inbox repeats emails, and older ones cannot be reached, when two people share a second address

- **Severity:** P2. **Status:** reproduced. Not known before.
- **Where:** `BE/modules/emails/repositories/email.repo.ts:161`; `FE/emails/services/store/email-folders.store.ts:147`.
- **What happens:** The folder list joins `persons` on `email2 = from_email` to show the sender's name. `email2` is not
  unique. With two matching people each email from that address is returned twice, and the page size counts these repeated
  rows. The page drops the repeats by id, and asks for the next page after the number of different emails it holds. The
  server counts rows, so it returns emails that are already there. In the test (80 emails from the shared address, two
  people) the list stops at 25 of 80. With mixed mail it depends on how much of the folder comes from shared addresses:
  pages overlap, and scrolling stops where one page holds nothing new.
- **Trigger:** Two people have the same second address (a couple, an office address), entered by hand or imported.
  Somebody opens the Inbox and scrolls.
- **Evidence:** `idx_persons_tenant_email2_lookup` is a plain index, and nothing in the person code or the import refuses
  a second use. `EmailStateStore.countStillListed` gives the offset. A page with 25 rows leaves `hasMore` true.
- **Attempts to disprove:** Looked for a unique index, a check on save or import, a `distinct` in the query, and an offset
  that counts raw rows. None exists. The first address is unique in a workspace, so that join is safe. Other sort orders use
  the same query; "oldest first" reaches the older mail, but has the same limit from the other end.
- **Reproduction:** `BE/modules/emails/repositories/inbox-list-shared-second-address.audit06.spec.ts`:
  `expected 13 to be 25` (different emails on a page of 25 rows) and `expected 25 to be 80` (emails reached). The control
  with one person passes. The test repeats the paging rule of the store; it does not run the store.
- **Regression test:** the same spec.
- **Repair direction:** Take the second-address name from a subquery that returns one row (`limit 1`, fixed order).

### A06-2 After support lifts a sending pause, the next event of the same newsletter pauses the workspace again

- **Severity:** P2. **Status:** reproduced. Not known before.
- **Where:** `BE/modules/newsletters/send-guards.ts:549` (newsletters) and `:604` (automations);
  `BE/modules/newsletters/routes/newsletters-webhook.route.ts:437`.
- **What happens:** The check compares all bounces ever recorded for the newsletter with its recipients, and runs for every
  newsletter named in a delivery, whatever the event type. Lifting the pause only clears the date on the workspace. The
  old bounces still count, so one later open, click or delivery sets the pause again and sends the notices again. The
  resumed newsletter then stops at its next batch. The same rule applies to a suspension for spam complaints, which also
  signs everybody out. For automations the old bounces count for seven days, when a new automation bounce or complaint arrives.
- **Trigger:** More than 5% of a newsletter bounces. Support reviews it and clears the pause as the project's procedure says.
  The user chooses "Resume sending", as the notice says. A recipient opens the email, or SendGrid reports a delivery.
- **Evidence:** `applyEngagementTripwires` has no time limit and does not look at an earlier review. `recordSendingPause`
  writes whenever the date is empty.
- **Attempts to disprove:** Looked for a stored review date, a limit on event types at the call, and a procedure that also
  removes the events or suppressions. There is none. As the resumed send reaches more people the rate does not fall,
  because the total already counts the whole audience.
- **Reproduction:** `BE/modules/newsletters/resume-after-pause.audit06.spec.ts`:
  `AssertionError: expected 2026-12-24T03:05:05.562Z to be null`. The control passes.
- **Regression test:** the same spec, and one for a suspension.
- **Repair direction:** Store when a pause was lifted, and count only bounces and complaints that arrived later.

### A06-3 A newsletter goes to everybody without its attached file when the file cannot be read for a moment

- **Severity:** P2. **Status:** reproduced. Not known before.
- **Where:** `BE/jobs/handlers/newsletter.handlers.ts:752-798` (the `catch` at 793).
- **What happens:** When the download from storage fails, the error is written to the server log and the send goes on.
  Everybody receives the email without the file, the newsletter ends as "sent", and nobody is told. The files are read again
  in each continuation of a long send, so part of the audience can also get the file and another part not.
- **Trigger:** A newsletter with a file under "Attachments" is sent while storage answers with an error or a timeout.
- **Evidence:** The job runs through the outbox and has three attempts, so failing before the first batch would cost nothing.
- **Attempts to disprove:** The Help Center states that files are left out when the storage quota is full; it says nothing
  about a failed read, and that case is therefore not reported. No notice, status or activity entry is written for it.
- **Reproduction:** `BE/jobs/handlers/newsletter-attachment-download.audit06.spec.ts`:
  `expected { status: 'sent', …(1) } to match object { batchesWithoutFile: +0 }`, received `batchesWithoutFile: 1`. The
  control passes.
- **Regression test:** the same spec.
- **Repair direction:** Let the error fail the job, so that it is retried and in the end paused with its notice.

### A06-4 Pictures inside an email stay missing after the email leaves Spam

- **Severity:** P3. **Status:** reproduced. Not known before.
- **Where:** `BE/modules/emails/services/email-ingester.service.ts:765` (address not rewritten in Spam) and `:604` (only the
  folder changes); `BE/modules/emails/services/inline-image-urls.ts`; `FE/emails/ui/email-body/email-body.ts:149`.
- **What happens:** For a message stored in Spam the picture addresses stay `cid:…`. When staff choose "Not spam", or a
  Gmail message lost its Spam label and is synced again, only the folder changes. The body keeps `cid:…`, which a browser
  cannot load. The file is not listed as an attachment either, because the page sees that the body refers to it. The page
  promises the opposite: "it will come back here on the next sync with everything available".
- **Trigger:** A real email with a poster or logo inside is stored in Spam, and staff mark it "Not spam".
- **Attempts to disprove:** Looked for a rewrite when the body is read (`signInlineImageUrls` only signs addresses that were
  already rewritten), on the move, and in the frame builder. There is none. Outlook issues a new id for a message moved
  there, so that path stores it again and is not affected; "Not spam" in pplCRM is affected for both providers.
- **Reproduction:** `BE/modules/emails/services/inline-images.audit06.spec.ts`, two tests named A06-4:
  `expected '<p>Poster</p><img src="cid:poster1">' to contain '/attachments/cid/poster1'`. The control for the Inbox passes.
- **Regression test:** the same spec.
- **Repair direction:** Rewrite known `cid:` addresses when the body is read, if the folder allows pictures.

### A06-5 A picture inside a Gmail message is lost when its part has no file name

- **Severity:** P3. **Status:** reproduced with a faked Gmail answer. Not known before.
- **Where:** `BE/modules/google-sync/google-sync.service.ts:496`.
- **What happens:** Only parts with a file name are kept. A picture that has a Content-ID but no name is not stored, not
  listed and not shown. The user cannot see that something is missing, apart from a broken picture.
- **Trigger:** An email arrives from a program that does not name its inline pictures. The name is optional in the MIME standard.
- **Attempts to disprove:** Looked for a second pass over parts with a Content-ID. There is none. How often senders leave the
  name out was not measured. The Outlook path takes its list from Graph and has no such condition.
- **Reproduction:** the same spec as A06-4, test "A06-5: a picture part without a file name is stored":
  `expected [] to deeply equal [ { cid: 'poster1' } ]`.
- **Regression test:** the same test.
- **Repair direction:** Keep every part with an `attachmentId`, and make a name from its type when it has none.

### A06-6 Pictures inserted into an inbox email are sent in a form that Gmail and Outlook do not show

- **Severity:** P2. **Status:** suspected. The outgoing message was reproduced; what the recipient's mail program shows was not
  tested. Not known before.
- **Where:** `libs/uxcommon/src/components/rich-text-editor/rich-text-editor.ts:489-493`;
  `BE/modules/emails/routes/emails-api.route.ts:344` (Gmail) and `:976` (Graph).
- **What happens:** "Insert image", paste and drop put the picture into the text as a `data:` address. The route sends that text
  unchanged. Email programs expect a picture as a part of the message. Gmail on the web and Outlook on Windows are known not to
  show `data:` pictures, so the recipient would see a gap. The copy in Sent looks right, because pplCRM shows `data:` pictures.
- **Trigger:** A user pastes a screenshot into a reply and sends it.
- **Attempts to disprove:** Looked for a conversion to a `cid:` part in the compose window, the route, the MIME builder and the
  Graph path. There is none. The route's own size message counts "the pictures inside it", so sending them this way is
  expected by the code. Whether Exchange converts such pictures by itself was not established.
- **Reproduction:** `BE/modules/emails/routes/inserted-picture.audit06.spec.ts`:
  `expected '<p>Hello</p><img src="data:image/png;…' not to contain 'data:image/png'`. The control passes.
- **Regression test:** the same spec. Before a repair, send one real test message to Gmail and Outlook.
- **Repair direction:** On sending, move each `data:` picture to an inline part with a Content-ID, for both providers.

### A06-7 A newsletter with a large file can never be sent, and nothing names the file as the reason

- **Severity:** P3. **Status:** suspected. Every step in pplCRM was read; SendGrid's limit (30 MB for a whole message,
  as I know it from its documentation) was not tested. Not known before.
- **Where:** `FE/newsletters/ui/newsletter-detail.ts:695` and `:150`; `BE/modules/files/controller.ts:105-133`;
  `BE/modules/newsletters/pause-notifications.ts:147`.
- **What happens:** A newsletter file may have any size within the storage quota. Base64 adds a third, so files of about 22 MB
  together pass SendGrid's limit. SendGrid refuses each attempt and the newsletter becomes "paused". The notice says that
  sending failed, that the user should resume, and to contact support if it pauses again. The file cannot be removed on the
  page then, because attachments can only be changed for a draft or a scheduled newsletter.
- **Trigger:** A user attaches a 30 MB PDF to a draft and sends it.
- **Attempts to disprove:** Looked for a size check at upload, in the preflight, in the send checks and before the request. None
  exists; the inbox send route does have one (25 MB). Nobody is emailed and nobody is skipped, because a refused batch keeps
  its place. Way out: duplicate the newsletter, or delete the file on the Files page.
- **Reproduction:** none.
- **Regression test:** a newsletter with files above the limit is refused with a sentence that names the limit.
- **Repair direction:** Check the total size when a file is attached and again when sending starts.

### A06-8 Unsubscribes that arrive after the retention period are not added to the newsletter's total

- **Severity:** P3. **Status:** reproduced. Not known before.
- **Where:** `BE/modules/newsletters/services/newsletter-statistics.ts:85` and `:109`.
- **What happens:** For a newsletter older than 15 days the total is the larger of the stored number and the events that are left.
  After the daily job has folded and deleted the first events, new unsubscribes only show once there are more of them than
  the stored total. Bounces and spam complaints follow the same rule. Opens and clicks are counted correctly, from the events
  and the folded rows together.
- **Trigger:** Somebody unsubscribes from a newsletter whose first events were already deleted.
- **Attempts to disprove:** The comment in the file explains the rule for deliveries, dropped mail and links, which the folded rows do
  not hold. The folded rows do hold unsubscribes and hard bounces, so the reason does not apply to these. The person's consent
  is applied correctly; only the figure in the report is too low.
- **Reproduction:** `BE/modules/newsletters/services/late-unsubscribe-count.audit06.spec.ts`: `expected 3 to be 4`. The control
  (a late click) passes.
- **Regression test:** the same spec.
- **Repair direction:** Count unsubscribes over the events and the folded rows, as for clicks. The folded mark is also set by
  spam complaints, so the two must be told apart.

### A06-9 The footer link may put an address on SendGrid's own unsubscribe list, which is wider than one campaign

> Repaired after this audit (2026-12-24, branch `feat/organization-wide-unsubscribe`). See `16-verified-findings.md`.

- **Severity:** P2. **Status:** suspected. Unproven link: how SendGrid applies its list; nothing was tested against it. Not known before.
- **Where:** `BE/lib/mail/newsletter-mail.service.ts:234-240`; `docs/deliverability-w1-list-unsubscribe.md`.
- **What happens:** Newsletters use SendGrid's subscription tracking for the footer link. As SendGrid documents it, a click there adds
  the address to the account's global unsubscribe list, and SendGrid then drops later mail to it from that (sub)account.
  pplCRM ends the subscription of one campaign only. A person who later subscribes again, or who is subscribed in another
  campaign, is shown as subscribed but would receive nothing. Free workspaces share one subuser, so there an unsubscribe in
  one workspace could also stop the mail of another.
- **Trigger:** A recipient uses the footer link, and later signs up again on a public form.
- **Attempts to disprove:** Searched the backend for a call that removes an address from SendGrid's lists, and for a setting that skips
  them. There is none. The document explains why tracking stays on, but does not mention this consequence. The one-click header
  link uses pplCRM's own address and has no such effect.
- **Reproduction:** none; it needs a SendGrid account.
- **Regression test:** the footer holds pplCRM's own link, and subscription tracking is off.
- **Repair direction:** Use the existing pplCRM unsubscribe address in the footer. The report must then count unsubscribes from the
  pplCRM route, as the document already notes.

## 4. Rejected suspicions

- Two sends started at once, or a continuation beside a late retry: the claim, the row lock and the comparison of positions stop the second one.
- People skipped after a stopped worker: owner decision (a batch with an unknown outcome is not repeated).
- An audience that changes during a send: paging is by address, not by row number.
- Webhook events delivered twice or in the wrong order: unique event id, first-time stamps, consent in the same transaction.
- Unsubscribe links after a merge: resolved by person and address.
- Two token refreshes at once: the update is conditional on the stored refresh token and the loser reads again.
- A position stored before the messages: each folder's position is written after storing, and failed messages go to the retry list.
- Endless restart after a Graph 410 answer, or a cut-off at the page limit: bounded, with a stored continuation.
- Disconnecting, or connecting another account, during a sync: each write checks the connection.
- Two syncs storing the same message: advisory lock for each message.
- Send to self stored once instead of twice in Outlook: the sent copy already has its provider id.
- Signed picture addresses in quoted replies: quoting removes pictures.
- Files left behind or shared after deleting mail: references are counted before removal.
- A failed automation email sent twice: an unknown outcome is recorded and not repeated.
- SMS to suspended or unpaid workspaces: withheld where intended.
- Newsletter sent without files because the storage quota is full: documented in the Help Center.
- Autosave creating the draft twice when only the answer was lost: possible, but harmless (a second draft) and not reproduced; not reported.
- Test email with an unverified reply address: goes only to the person who sends the test.

## 5. Coverage ledger

| Area                                                          | Depth     | Note                                                                             |
| ------------------------------------------------------------- | --------- | -------------------------------------------------------------------------------- |
| Newsletter controller, router, repositories, services, routes | full read |                                                                                  |
| Audience, scheduled sends, send state, send job, pruning      | full read |                                                                                  |
| Preflight, sending guards, pause notices                      | full read |                                                                                  |
| `BE/lib/mail`                                                 | full read | except the disposable-address list                                               |
| Automation email job, render, consent                         | full read |                                                                                  |
| Drip step scheduling in `workflows.handlers.ts`               | partial   | belongs to agent 05                                                              |
| SMS service, phone helpers, sending-phone check               | full read |                                                                                  |
| Volunteer SMS flows in companion access                       | skimmed   | belongs to agent 11                                                              |
| Notifications module and jobs                                 | full read |                                                                                  |
| Gmail and Outlook sync, OAuth, callbacks                      | full read |                                                                                  |
| Ingester, retry list, attachments, body storage               | full read |                                                                                  |
| Inbox controller, routes, repositories                        | full read |                                                                                  |
| Inbox stores, compose window, client, body view               | full read |                                                                                  |
| Inbox list, header, comments and person panel components      | skimmed   | only the calls and changed lines                                                 |
| Newsletter wizard save and send, autosave, service            | full read |                                                                                  |
| Newsletter design editor, templates, detail page              | partial   | attachments and resume read                                                      |
| Repair commit `0db6efbdb` for these areas                     | partial   | backend read line by line; parts of the inbox and newsletter page specs not read |

## 6. Not examined and limits

- No provider was contacted. Statements about SendGrid's lists and size limit, and about what Gmail and Outlook show, are knowledge about those products, not test results.
- Messages attached to messages in Gmail: the text of the inner message may be added to the outer one. The exact answer of Gmail for that case is not known here, so it is not reported.
- Large text parts that Gmail returns only by attachment id: not known whether this happens.
- Behaviour under load, and with mailboxes of more than some thousand messages, was not measured.
- The visual result of rendered emails was not checked.
- No full test suite was run, only the listed specs and `disconnect-during-sync.spec.ts` (10 passed).
