# Verified findings

Audit of commit `6cc9539ea`, 2026-12-23 and 2026-12-24. Every finding was judged by a reviewer who had not
written it; every first-round P2 was judged by two. Where two reviewers gave different severities, this file
uses the lower one and names both. "Repaired" means: changed on branch `fix/audit-2026-12-23`, and read or
tested again by a second agent.

Repaired after the audit, and not counted in the table: A06-9 (branch `feat/organization-wide-unsubscribe`,
2026-12-24).

The entries give the short form. The linked report holds the evidence and the attempts to disprove the finding.

| Severity | Repaired | Partly repaired | Open | No defect | Total |
| -------- | -------- | --------------- | ---- | --------- | ----- |
| P1       | 3        | 0               | 0    | 0         | 3     |
| P2       | 37       | 2               | 7    | 0         | 46    |
| P3       | 113      | 3               | 21   | 2         | 139   |
| Total    | 153      | 5               | 28   | 2         | 188   |

## P1: significant incorrect behaviour

### A04-1. An Admin's reply to an email of another campaign is sent from the selected campaign's mailbox

- **State:** repaired.
- **Review:** confirmed (ran finder test; own test).
- **What happens:** The inbox opens the email from a link but ignores its campaign_id. Reply, reply all, forward and saved drafts carry the selected campaign. The constituent gets the answer from the wrong organization address. The server accepts it: the reply is not threaded, the original is not marked replied, and the copy is filed in the other campaign's Sent folder. If the selected campaign has no mailbox, sending fails with 'No email dispatch method configured'.
- **When:** An Admin or Owner with campaign A selected opens /inbox?email=&lt;id> of campaign B (assignment or mention notice, person Emails tab, overdue page, activity feed, task link) and replies.
- **Correction by the reviewer:** None of substance. The wrong-sender result needs a connected mailbox in the selected campaign; otherwise it is a visible refusal, which alone would be P2.
- **Likelihood:** Occasional. Needs an Admin or Owner, two or more campaigns, and an email opened through a link (person Emails tab, assignment or mention notice, overdue page, activity feed, task). The normal inbox list shows only the selected campaign and is correct. Restricted Editors cannot reach it. Workspaces with one campaign are never affected.
- **Recovery:** None for the sent message. The Admin can switch campaign and send a second answer. Before sending, the only clue is the 'to' line of the opened email; the composer shows no From address or campaign, and I found no campaign name in the layout templates. Afterwards the copy is in the other campaign's Sent folder and the original is not marked replied, so a colleague may answer again. Where the selected campaign has no mailbox, sending is refused with an error and nothing goes out.
- **Cause:** The inbox opens an email by id without taking its campaign, and the send request always uses the globally selected campaign. The server does not compare it with the original email's campaign.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/emails/services/emails-service.ts:127`, `apps/frontend/src/app/experiences/emails/services/emails-service.ts:260`, `apps/frontend/src/app/experiences/emails/ui/email-client/email-client.ts:146` and 2 more
- **Repair:** A reply, reply all, forward and their drafts now use the campaign of the email they answer, also when another campaign is selected. The server decides this itself, for Gmail and Outlook. A user limited to another campaign gets a 403. A stored draft keeps its campaign. The compose window shows the mailbox it sends from, and a message says which campaign holds the draft. Help text updated.
- **Second check:** A reply, reply to all, forward and their new drafts use the campaign of the email they answer. The server decides this for Gmail and Outlook, also for older app versions. A user limited to another campaign gets a 403. I corrected one text: if that campaign has no connected mailbox, the refusal now says so. It used to ask for a mailbox although the selected campaign can have one.
- **Regression test:** emails-send-failure.spec.ts, emails-draft.route.spec.ts, email-client.campaign.spec.ts (new), email-compose.spec.ts, libs/common emails.spec.ts
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A13-1. One incoming email can stop the whole service for minutes, and again after each restart

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** Cleaning a body with deeply nested elements (Gmail and Microsoft) and splitting the To/Cc/Bcc headers (Gmail) need time that grows with the square of the input. They run on the one thread that serves the API, health checks and all jobs, so every workspace gets no answer meanwhile. The liveness check (30 s, three failures) can then restart the container. The mailbox position is stored only after the whole folder and a try is counted only when an error is caught, so the next sync reads the same message again.
- **When:** Anyone sends such an email to an address whose mailbox is connected. Spam is synced too. The nested body must be made on purpose; a very long recipient list can also occur without intent, but costs seconds, not minutes.
- **Correction by the reviewer:** 1) It repeats only if the block outlasts the liveness limit (three failures at 30 s, roughly 60-90 s). A shorter block ends, the message is saved, and it does not return. 2) It repeats about every 30-35 minutes, not at the next 10-minute sync, because the dead job blocks a new one. 3) Production has 0.5 CPU, so a smaller body than measured locally probably suffices (estimate). 4) Not verified: a real container restart, and whether Microsoft Graph returns such nesting unchanged, as it filters HTML itself.
- **Likelihood:** Ordinary mail: practically never for the nested body. Deliberate: easy, needs only one email to the public address of any connected mailbox; Spam and Trash are synced too. Very long recipient lists without intent cost seconds and alone would be P3.
- **Recovery:** Not by itself once the process is killed. The killed job stays 'processing' until its lock is 30 minutes old, is then run again, up to three times, and afterwards the 10-minute schedule queues a new one. The service returns between the outages. It ends when the message is deleted permanently at the provider (Trash is synced), the mailbox is disconnected, or 'Re-sync recent mail' is used after the message is over 48 hours old. Nobody is told which message is the cause.
- **Cause:** HTML cleaning and header splitting take quadratic time on the only thread, with no depth limit, and a try is counted only when an error is caught, not before the message is handled.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/mail/sanitize-util.ts:7`, `apps/backend/src/app/modules/emails/services/email-ingester.service.ts:703`, `apps/backend/src/app/modules/google-sync/google-sync.service.ts:432`
- **Repair:** HTML is measured before cleaning (depth, parts, attributes). Received mail above a limit is stored as text with a notice; mail a user writes is refused with a reason. Address headers are read in linear time and recipients are stored in portions. A message whose processing ended the process three times is left out and logged. A slow link pattern in newsletter text was also bounded.
- **Second check:** The repair was incomplete: small emails within all the new limits could still block the service. I added a hard stop: cleaning one email ends after 5 seconds. Received mail is then stored as text with the notice; mail a user writes is refused with a reason. Limits, address reading and the three-starts rule stay. Links containing ">" keep their address in the text version.
- **Regression test:** lib/mail/sanitize-util.spec.ts, address-list.spec.ts, newsletter-render.spec.ts, emails/services/sync-retry-list.spec.ts, google-sync.service.spec.ts, ms-sync.service.spec.ts (crash three times, then left out; 10,000 recipients stored). The time limits are far above the new times and far below the old ones.
- **Report:** [13-performance.md](13-performance.md)

### G6-1. After the demo data is removed, the tax receipts of a charity or church name the sample electoral district "Somerset"

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** Signup writes a sample office (Ottawa, Councillor, ward Somerset) on the workspace's own office campaign when no office was declared. Removing the demo data does not take it back. A receipt for one gift copies the seat name of the gift's campaign into its fixed issuer details, and the PDF code prints it as 'Electoral district: Somerset' under every regime, the CRA charity regime included.
- **When:** Sign up as a non-profit or church (they are never asked for an office) or skip step 2; remove the demo data; enter receipt settings; record a gift; issue its receipt.
- **Correction by the reviewer:** The claim that a charity cannot correct it is too strong. Under Workspace, Modules it can change the organization type to an electoral one, edit the campaign's office, then change back. Nothing points to this. The name is always Somerset for these workspaces, because an undeclared office uses the Canadian sample. Amounts and required receipt fields stay right; the false line is additional.
- **Likelihood:** Every non-profit or church that signs up and issues per-gift tax receipts from the default campaign. Year-end cumulative receipts are not affected.
- **Recovery:** Hidden workaround through the organization type. Receipts already issued keep the false line in their stored issuer details.
- **Cause:** The demo seeder changes the workspace's own campaign without recording it, so removal cannot undo it; and the per-gift receipt uses the seat of non-election campaigns.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/demo/demo-seed.ts:194`, `apps/backend/src/app/modules/demo/demo-seed.ts:1527`, `apps/backend/src/app/modules/demo/demo-data-places.ts:540` and 3 more
- **Repair:** Sample data now remembers the campaign office it wrote. Removing sample data clears that office if nobody changed it. If someone changed another part of the office, only the sample seat name is cleared. An office with its own seat name is kept whole. The other settings the sample data leaves behind, the receipt settings, were already cleaned. The help article says what is cleared.
- **Second check:** Removing the sample data now also clears the sample office that it wrote on the workspace's own campaign. A receipt issued afterwards no longer names the sample district. An office the user entered is kept. I found no mistake.
- **Regression test:** modules/demo/demo-removal-office.spec.ts (6 tests); all modules/demo specs pass
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

## P2: limited, with a reasonable recovery path

### A01-1. Removing a tag or an issue called "volunteer" removes the person from every team, without a notice

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** detachTag compares only the name with "volunteer". It then deletes all team memberships of the person and clears the captain of each team they lead. It ignores the type (an issue does the same) and whether anything was removed. The person keeps volunteer_status 'active', and the removals are not in the activity log.
- **When:** A public volunteer shift sign-up adds the tag "volunteer". Staff later remove that tag on the person's page, or a Zap removes it, also from people who do not have it.
- **Correction by the reviewer:** The tag and issue removal in the email header (email-header.ts:122, 152) is one more caller without a notice.
- **Likelihood:** Moderate: every public shift sign-up adds the tag "volunteer". The loss occurs only when staff or a Zap remove that tag (or a same-named issue) from a person who is in a team.
- **Recovery:** Staff must add the person to each team and set the captain again. Nothing records which teams they were in, and the activity log shows only the tag removal.
- **Cause:** detachTag still contains the old rule 'volunteer tag means volunteer', although volunteer status replaced the tag.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/persons/services/person-tags.service.ts:239`, `apps/frontend/src/app/experiences/persons/ui/person-form.ts:659`, `apps/frontend/src/app/experiences/persons/ui/person-form.ts:693` and 2 more
- **Repair:** Removing a tag or an issue called "volunteer" removes only that tag or issue. The person stays in every team and stays captain of the teams they lead. The table cell no longer shows the "removed from teams" message, because that removal does not happen any more.
- **Second check:** Removing a tag or an issue called "volunteer" removes only that tag or issue. The person stays in every team and stays captain. I found no other code, screen or help text that still uses the old team removal. An older browser version still works with the new answer.
- **Regression test:** modules/persons/services/person-tags.detach.spec.ts (3 tests added); frontend datagrid/tests/tag-cell.controller.spec.ts
- **Report:** [01-database-integrity.md](01-database-integrity.md)

### A03-1. "Cancel and replace" prints the old, wrong address again on a per-gift tax receipt

- **State:** repaired.
- **Review:** confirmed, with corrections (own test; ran finder test).
- **What happens:** The replacement of a per-gift receipt takes the donor's address from the gift row first and uses the household only when the gift has none. Online checkout and the Record donation dialog both store an address on the gift, so the replacement repeats the wrong address, uses a new number, and cancels the first receipt. Repeating it gives the same result.
- **When:** Staff correct a donor's household address, open the gift, and cancel and replace its tax receipt. The dialog's own example reason is "Wrong donor address".
- **Correction by the reviewer:** The example reason "Wrong donor address" is in the Cancel dialog (donation-view.ts:182). The Replace dialog's example is "Donor name was misspelled". A name correction works, because the name comes from the person. The way round is narrower than stated: issueCumulativeReceipt has no button in the app, so the only way is to cancel and run year-end for the whole workspace.
- **Likelihood:** Occasional: every workspace that issues tax receipts per gift and has a mistyped or changed donor address. Online and staff-recorded gifts both store an address.
- **Recovery:** Cancel the receipt without replacing it, correct the household, then run year-end for that year. No page or help article says this. Each attempt uses a receipt number.
- **Cause:** reissueReceipt calls resolveDonor with the gift, and resolveDonor prefers the address stored on the gift. Only receipts for several gifts read the household first.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/donations/receipts/services/receipt-cancellation.service.ts:107`, `apps/backend/src/app/modules/donations/receipts/services/receipt-lookups.service.ts:59`, `apps/frontend/src/app/experiences/donations/ui/donation-view.ts:182`
- **Repair:** "Cancel and replace", "Reissue receipt" and "Issue receipt" after a cancelled receipt of the same gift now take the donor's current name and the address on their household. The gift's own address is used only when the household has none. A first receipt still uses the gift's address first. The dialogs and the help article say this.
- **Second check:** Confirmed. A replacement receipt, a reissued receipt, and a receipt issued after a cancelled one print the address on the household. The gift's address is used only when the household has none. A first receipt still prints the gift's address. No correction needed.
- **Regression test:** apps/backend/src/app/modules/donations/receipts/receipt-corrections.spec.ts
- **Report:** [03-financial-correctness.md](03-financial-correctness.md)

### A05-1. Revoking an API key leaves the webhooks that were registered with it running

- **State:** open.
- **Review:** confirmed (ran finder test).
- **What happens:** POST /api/zapier/subscribe stores a webhook address for the workspace without recording which key made it. revokeApiKey deletes the key only. Every created, changed, deleted or tagged person is still posted to the address, with name, email and phone. No screen lists the webhooks, and removing one over REST needs a working key.
- **When:** A key leaks and somebody registers a webhook with it, or an administrator wants to cut off an old integration. The administrator chooses Revoke, as the Help Center advises.
- **Correction by the reviewer:** Recovery is worse than stated: a new key alone does not help, because DELETE /subscribe/:id needs the subscription id, no REST endpoint lists ids, and an unknown id also answers success. Only the unused admin tRPC endpoints (getSubscriptions, unsubscribe by event type) can remove it.
- **Likelihood:** Low: needs a leaked key or an integration retired by revoking the key instead of switching the Zap off. The recommended key rotation does not hit it harmfully.
- **Recovery:** None in the app. Support must delete the row, or the receiver must answer 410 or fail for several days.
- **Cause:** A webhook subscription is not tied to the API key, and no screen shows subscriptions.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/settings/services/api-keys.service.ts:84`, `apps/backend/src/app/modules/zapier/zapier.service.ts:66`, `apps/backend/src/app/modules/zapier/zapier.service.ts:130` and 3 more
- **Direction for a repair:** Store the key with the subscription and delete its subscriptions on revoke, or list the webhooks beside the keys with a way to remove them. The owner should decide what happens to the webhooks of the old key in a rotation.
- **Risk or dependency:** Needs a migration (key id on zapier_subscriptions) and an owner decision for key rotation: deleting webhooks with the old key would stop live Zaps. A list with remove buttons beside the keys is the lower-risk choice.
- **Reproduction:** apps/backend/src/app/modules/zapier/webhook-after-key-revoke.audit05.spec.ts, 'stops sending people to the webhook once the key is revoked'
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-2. Saving an automation form that was opened earlier switches a paused automation on again

- **State:** repaired.
- **Review:** confirmed (own test; ran finder test).
- **What happens:** The form loads the status once and sends it with every save, also when only a subject changed. updateWithSteps stores it. If the automation was paused after the form was opened, the save sets it back to active and the next run of the automation job sends the waiting emails.
- **When:** One user has the automation open. A colleague, or the same user in another tab, pauses it from the list. The first user saves a text change.
- **Correction by the reviewer:** The reverse also follows from the code: a form opened while the automation was paused switches it off again after a colleague resumed it. That direction was read, not run.
- **Likelihood:** Low to moderate: needs the form open in one session while the automation is paused from the list in another session or tab.
- **Recovery:** Pause again once noticed. Emails already sent cannot be recalled.
- **Cause:** The whole form, including the status as loaded, is written on every save (last write wins).
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/workflows/ui/workflow-form.ts:705`, `apps/frontend/src/app/experiences/workflows/ui/workflow-form.ts:742`, `apps/frontend/src/app/experiences/workflows/ui/workflows-grid.ts:112` and 1 more
- **Repair:** Saving an automation sends the status only when it was changed on that page. Otherwise the server keeps the status it holds. After such a save the page reads the status again. If somebody paused the automation or switched it on elsewhere, the page shows the new status and says so.
- **Second check:** The status is sent only when it was changed on this page, and the page then shows the status the server holds. I corrected one gap: if somebody switched the automation on elsewhere and the server refused a save because of an unfinished email, the page still showed Paused, so the user could not pause it. The page now also reads the status after a refused save.
- **Regression test:** workflow-form.editing.spec.ts, group 'when the status was changed elsewhere while the page is open' (4 tests). The form tests use a stand-in for the server; the existing trpc.router.spec.ts shows that an absent status is not passed on.
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-3. Changing the order of the steps repeats a step for people who already had it, or leaves one out

- **State:** open.
- **Review:** confirmed, with corrections (own test; ran finder test).
- **What happens:** An enrollment stores only the number of its next step. After a save the person is moved to the new number of that step, and everything below it runs. If email A was sent and is dragged below the next email B, the person gets A again. If a later step C is dragged above B, the person never gets C.
- **When:** A user drags steps in the automation form while people are inside the automation, and saves.
- **Correction by the reviewer:** The repeated step is the defect. The left-out step (C dragged above B) is weaker: a person already past that position in a linear sequence can reasonably be treated as past C. A warning is enough there. The step need not directly follow: any already-run step dragged below the person's current step repeats.
- **Likelihood:** Low: only when a live automation with people part-way through is reordered. Then it affects every person between the two positions, for example after swapping two adjacent emails.
- **Recovery:** None for emails sent twice. People can be cancelled one by one before the step runs.
- **Cause:** An enrollment stores only a step number. The save maps that number but does not compare which steps the enrollment already ran.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/workflows/controller.ts:247`, `apps/backend/src/app/modules/workflows/controller.ts:311`, `apps/frontend/src/app/experiences/workflows/ui/workflow-form.ts:538`
- **Direction for a repair:** Give steps a lasting identity and skip a step that this enrollment already ran. For the left-out step, a warning in the form may be enough.
- **Risk or dependency:** workflow_runs keeps the old step number, so skipping steps already run needs a lasting step id (migration, payload with step ids) or renumbering of recorded runs in the same save.
- **Reproduction:** apps/backend/src/app/jobs/handlers/workflows-steps.audit05.spec.ts, 'does not run A again when A is dragged below B' and 'still runs C when C is dragged above B'
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-4. "Campaign date arrives" can start on the evening before the chosen day

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The scan uses the UTC day. In Toronto that day begins at 19:00 or 20:00 of the evening before. If the daily scan runs between then and local midnight, the whole list is enrolled a day early and an email in the first step goes out that evening.
- **When:** An automation set to run on the campaign's end date, in a North American workspace, when the daily scan runs in the evening there. Each scan is planned 24 hours after the previous one ended, so the hour is not fixed. The present hour in production is not known to me.
- **Correction by the reviewer:** The skipped-day part is also recorded there and follows from the code: with 0 days before, todayUtcMs > endMs prevents any later start. I did not run that part.
- **Likelihood:** Depends on the hour of the daily scan: about 4 to 5 of 24 possible hours in Toronto, 7 to 8 in Pacific time. While the scan falls in those hours, every such automation there starts a day early.
- **Recovery:** None once the first email went out. If noticed before a later step, the automation can be paused.
- **Cause:** Day arithmetic uses UTC instead of the workspace time zone, and there is a single scan a day at an uncontrolled hour.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:686`, `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:730`, `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:793`
- **Repair:** 'Campaign date arrives' compares days in the workspace time zone. The scan runs every hour instead of once a day, so no day is missed. People are enrolled from 8:00 AM local time. A key made of end date, number of days and person stops a second enrollment, in addition to the seven-day check. The help article is updated.
- **Second check:** No correction needed. Days are compared in the workspace time zone, the scan runs every hour, and people are enrolled from 8:00 AM local time. The key and the seven-day check stop a second enrollment. The help article matches the code.
- **Regression test:** workflows.handlers.date-arrivals.spec.ts: six zone and hour cases, 72 hourly scans that enroll each person once, and the key without the seven-day check
- **Report:** [05-domain-events.md](05-domain-events.md)

### A06-1. The inbox repeats emails, and older ones cannot be reached, when two people share a second address

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** The folder list joins persons on email2 = from_email to show the sender's name. email2 is not unique, so each email from that address is returned once per matching person, and LIMIT/OFFSET count the repeated rows. The page drops repeats by id and uses the number of different emails it holds as the next offset, so pages overlap and scrolling stops where a page holds nothing new. With 80 emails all from one shared address and two people, only 25 are reachable.
- **When:** Two people have the same second address (a couple, an office address), entered by hand or imported. Somebody opens the Inbox and scrolls.
- **Correction by the reviewer:** The impact is wider than emails from the shared address. Once about 25 repeated rows lie above the reading position, every older email in the folder, from any sender, is unreachable. Also, each automatic refresh or reload drops loaded rows (125 became 105), because the store requests as many raw rows as it holds different emails.
- **Likelihood:** Low to moderate: needs two people with one second address that has sent about 25 emails or more; three or more such people reach it sooner.
- **Recovery:** Partial: sorting by oldest reaches the other end; removing the duplicate second address cures it. Nothing tells the user that emails are missing.
- **Cause:** Left join on persons.email2, which is not unique, inside a query paged with LIMIT/OFFSET.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/emails/repositories/email.repo.ts:161`, `apps/frontend/src/app/experiences/emails/services/store/email-folders.store.ts:147`, `apps/frontend/src/app/experiences/emails/services/store/email-state.store.ts:133`
- **Repair:** The inbox list shows each email once, also when two people share the sender's second address. Before, such an email appeared several times and pushed others off the page.
- **Second check:** Read and confirmed, no correction. The name for a shared second address comes from one person, the one added first, so each email is listed once. The lookup stays limited to the workspace and reads one row per email.
- **Regression test:** emails/repositories/inbox-list-shared-second-address.spec.ts
- **Report:** [06-communications.md](06-communications.md)

### A06-2. After support lifts a sending pause, the next event of the same newsletter pauses the workspace again

- **State:** repaired.
- **Review:** confirmed (own test; ran finder test).
- **What happens:** The check compares all bounces ever recorded for the newsletter with its recipients and runs for every newsletter named in a webhook delivery, whatever the event type. Lifting the pause only clears the date on the workspace, so one later open, click or delivery sets the pause and sends the notices again, and the resumed newsletter stops at its next batch. The same rule applies to a suspension for spam complaints, which also signs everybody out.
- **When:** More than 5% of a newsletter bounces. Support clears the pause as the project's procedure says, and the user chooses Resume sending. A recipient opens the email or SendGrid reports a delivery.
- **Correction by the reviewer:** The finding is right. It is not limited to resumed sends: any later event of the same newsletter does it while its bounce events are kept (15, 30 or 90 days by plan). The automation check has the same rule over 7 days, but runs only after a new bounce or complaint.
- **Likelihood:** Rare per workspace (over 5% hard bounces or over 1% complaints), but then almost certain after support lifts the block.
- **Recovery:** Support only: clear the block repeatedly or remove the bounce events. Newsletters and automation mail stay stopped meanwhile; a suspension also signs everybody out.
- **Cause:** The check compares all stored bounces and complaints with recipients and does not know when support lifted the block.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/newsletters/send-guards.ts:549`, `apps/backend/src/app/modules/newsletters/send-guards.ts:604`, `apps/backend/src/app/modules/newsletters/routes/newsletters-webhook.route.ts:437`
- **Repair:** New nullable column tenants.sending_resumed_at. After support lifts a pause or suspension, only bounces and spam complaints stored later count, for newsletters and automations. New bounces still pause the workspace. The support statement in the sending-guards skill now sets the column in the same UPDATE; without it the old behaviour returns.
- **Second check:** Read and confirmed, no correction. After support lifts a pause or suspension, only bounces and complaints stored later count, for newsletters and automations. I found no code that lifts a pause, so the statement in the sending-guards skill is the only place that must set the new column.
- **Regression test:** newsletters/resume-after-pause.spec.ts (5 cases: open after lift, new bounces, suspension, automation)
- **Report:** [06-communications.md](06-communications.md)

### A06-3. A newsletter goes to everybody without its attached file when the file cannot be read for a moment

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** A failed download of an attached file is only written to the server log. The send continues, everybody receives the email without the file, the newsletter ends as sent and nobody is told. Files are read again in each continuation, so part of the audience can get the file and another part not.
- **When:** A newsletter with a file under Attachments is sent while file storage answers with an error or a timeout.
- **Correction by the reviewer:** 'For a moment' is overstated. The Azure storage client retries 500 and 503 answers by default (4 tries, delays of several seconds) and resumes interrupted reads up to 5 times. The fault must outlast that, or be permanent, such as a missing stored file.
- **Likelihood:** Low: needs a storage fault longer than the client's retries, or a missing stored file.
- **Recovery:** The sent email cannot be corrected. The sender can mail the file again, but only after learning of it from recipients or the server log.
- **Cause:** A read error is swallowed per file instead of failing the job, which has its own retries.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:752`, `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:794`, `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:333`
- **Repair:** If an attached file cannot be read, the send stops before any further recipient is mailed and the job is tried again. After the last try the newsletter is paused, and the notice names the file and says what to do. A workspace at its storage quota still sends without files, as documented.
- **Second check:** Read and confirmed, no correction. Files are read before the first group of every run, so a failed read stops the job before anybody else is mailed. After the last try the newsletter is paused and the notice names the file. The storage total is counted as before.
- **Regression test:** jobs/handlers/newsletter.handlers.files.spec.ts
- **Report:** [06-communications.md](06-communications.md)

### A06-6. Pictures inserted into an inbox email are sent in a form that Gmail and Outlook do not show

- **State:** open.
- **Review:** plausible; the behaviour of the outside provider was not checked (ran finder test).
- **What happens:** Insert image, paste and drop put the picture into the text as a data: address, and the send route passes that text on unchanged. Gmail on the web and Outlook on Windows are known not to show data: pictures, so the recipient would see a gap, while the sender's copy in Sent looks right.
- **When:** A user pastes a screenshot into a reply in the inbox and sends it.
- **Correction by the reviewer:** The claims about Gmail and Outlook are general knowledge, not evidence from this audit. If one real message shows the picture is missing, P2 is right; if Exchange converts it, only the Gmail sending path is affected.
- **Likelihood:** If confirmed: common, because pasting a screenshot into a reply is ordinary use.
- **Recovery:** Send the picture as an attachment. The sender gets no sign that it was not shown.
- **Cause:** No conversion of data: pictures to inline message parts when sending.
- **Code (in `6cc9539ea`):** `libs/uxcommon/src/components/rich-text-editor/rich-text-editor.ts:489`, `apps/backend/src/app/modules/emails/routes/emails-api.route.ts:344`, `apps/backend/src/app/modules/emails/routes/emails-api.route.ts:976`
- **Direction for a repair:** Send one real test message first. Then, on sending, move each data: picture to an inline part with a Content-ID, for both providers.
- **Risk or dependency:** Send one test message through each provider first. Inline parts count toward the size limit, and the stored Sent copy must still show the picture.
- **Reproduction:** apps/backend/src/app/modules/emails/routes/inserted-picture.audit06.spec.ts: 'is sent as a part of the message, not as a data: address'
- **Report:** [06-communications.md](06-communications.md)

### A06-9. The newsletter footer link may put an address on SendGrid's own unsubscribe list, which is wider than one campaign

- **State:** repaired after the audit, on branch `feat/organization-wide-unsubscribe` (2026-12-24). Every email uses pplCRM's own link and SendGrid's subscription tracking is off. By decision of the owner an unsubscribe now applies to the whole organization, so the one-campaign scope described below is replaced. Not tested with a real email. Addresses that are already on SendGrid's lists stay blocked until somebody removes them there.
- **Review:** plausible; the behaviour of the outside provider was not checked (read code only).
- **What happens:** The footer link uses SendGrid's subscription tracking. As SendGrid documents it, a click adds the address to the account's global unsubscribe list and later mail to it from that (sub)account is dropped. pplCRM ends the subscription of one campaign only. A person who subscribes again, or is subscribed in another campaign, is shown as subscribed but would receive nothing. Free workspaces share one subuser, so an unsubscribe in one could stop the mail of another.
- **When:** A recipient uses the footer unsubscribe link and later signs up again on a public form.
- **Correction by the reviewer:** If SendGrid behaves as described, automation emails from the same (sub)account would also be dropped, although they turn tracking off. The person record would still say subscribed; the report would show the address as dropped.
- **Likelihood:** If confirmed: low per person (subscribing again, two campaigns, or two free workspaces sharing a subscriber), but permanent for that address.
- **Recovery:** Support must remove the address in SendGrid by hand; the workspace user cannot.
- **Cause:** The footer uses SendGrid's account-wide unsubscribe, while pplCRM's consent is per campaign.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/mail/newsletter-mail.service.ts:234`, `docs/deliverability-w1-list-unsubscribe.md:62`
- **Direction for a repair:** Use the existing pplCRM unsubscribe address in the footer, turn subscription tracking off, and count unsubscribes from the pplCRM route.
- **Risk or dependency:** Turning tracking off stops SendGrid unsubscribe events. The report count and the 'New unsubscriber' automation must then come from pplCRM's own unsubscribe route.
- **Report:** [06-communications.md](06-communications.md)

### A07-1. An Editor cannot save a smart list whose rule contains the word "campaign"

- **State:** repaired.
- **Review:** confirmed, with corrections (own test; ran finder test).
- **What happens:** For callers limited to one campaign, collectCampaignIds stops looking at keys below depth 4 and tests whether the remaining JSON text contains "ampaign". List rules are at that depth, so a rule value such as the tag "Campaign volunteer" is treated as a foreign campaign id. The save is refused with "You can only work in your assigned campaign." Admins and Owners are not affected.
- **When:** An Editor builds a smart list with the rule tag = "Campaign volunteer" and presses Save. The match count on the same page works.
- **Correction by the reviewer:** The defect is wider than the title. My spec apps/backend/src/app/lib/campaign-word-other-inputs.reviewV07.spec.ts shows that a static list built from rules is refused too, and that the People grid query (getAllWithAddress) is refused when the word is inside a nested filter group. One flat rule in the grid works. So the statement that searching with the word works holds only for rules without nested groups. Viewers are affected in the grid too, because the check covers every non-admin role.
- **Likelihood:** Moderate: tags with the word "campaign" are ordinary in this product, and Editors are the usual staff role.
- **Recovery:** An Admin or Owner can create the list, or the tag can be renamed. The message gives a wrong reason, so the user is not led to either.
- **Cause:** collectCampaignIds tests the text of a deep subtree instead of its key names.
- **Code (in `6cc9539ea`):** `apps/backend/src/trpc.ts:233`, `apps/backend/src/trpc.ts:383`, `apps/frontend/src/app/experiences/lists/ui/list-form.ts:730`
- **Repair:** The campaign check now looks only at key names, at every depth, and ignores the text of values. Editors and Viewers can use the word "campaign" in list rules and nested People filters. A different campaign id, or one that cannot be compared, is refused at any depth. Input that contains itself no longer causes an error.
- **Second check:** Reviewed, no correction needed. The campaign check looks only at key names, at every depth. Editors and Viewers can use the word "campaign" in list rules and nested People filters. A different campaign id, or one that cannot be compared, is still refused at any depth.
- **Regression test:** trpc.campaign-scope.spec.ts (own, foreign and uncomparable ids at 3 to 200 levels); lib/campaign-restriction.spec.ts (smart list, static list and nested People filter through the real routers)
- **Report:** [07-api-contracts.md](07-api-contracts.md)

### A07-2. A Viewer is refused changes to their own account that the app offers them

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** Own-account mutations missing from VIEWER_ALLOWED_MUTATIONS end with "Viewers are not allowed to make changes.": marking notifications read (the bell number never goes down), skipping the passkey question (the refusal is not shown, nothing is stored, and the question returns at every password sign-in; setup there is refused too), the notification switches (a Viewer cannot turn off mention emails), uploading or removing the picture, and tour progress.
- **When:** A Viewer opens a notification, or signs in with a password, or switches off an email notification.
- **Correction by the reviewer:** The tour part has almost no effect. The tour starts by itself only in demo mode, and demo mode refuses invitations, so an invited Viewer hardly meets it. Name the other refused calls too: getting and verifying passkey registration options, uploadAvatar and deleteAvatar. An owner who is confirming a new email address temporarily has the viewer role and meets the same refusals.
- **Likelihood:** Every Viewer who receives a notification or signs in with a password.
- **Recovery:** None for the Viewer. An Admin cannot mark another user's notifications read. No workspace data is affected.
- **Cause:** VIEWER_ALLOWED_MUTATIONS is an incomplete hand-kept list.
- **Code (in `6cc9539ea`):** `apps/backend/src/trpc.ts:269`, `apps/backend/src/trpc.ts:357`, `apps/frontend/src/app/layout/navbar/navbar.ts:334` and 5 more
- **Repair:** Viewers can now mark their notifications read, answer the passkey question, add, rename and delete their passkeys, change their photo, store tour progress and change their own notification switches. updateUserProfile refuses a Viewer every other field (name, email, mobile, role, two-factor, campaign) and every other person. The help article on roles says so.
- **Second check:** Reviewed, no correction needed. A Viewer can change their own notifications, notification switches, passkeys, photo and tour progress. Every other profile field and every other person stay refused. The notification switches in the app send only the field that the server accepts from a Viewer.
- **Regression test:** New modules/auth/viewer-own-account.spec.ts, including refusals; trpc.authz-matrix.spec.ts now lists exactly which procedures a Viewer may call
- **Report:** [07-api-contracts.md](07-api-contracts.md)

### A09-1. The edit page of a person hides a recorded death and can replace its date

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** The standing card on the edit page does not receive deceasedAt, senior and householdId and takes them as empty. A deceased person is shown without the mark, the age band reads 'Not recorded', the yard sign says an address is missing, and 'Mark as deceased' is offered. Confirming it stores today as the date of death, so the earlier date is lost.
- **When:** Open a person recorded as deceased, choose Edit, press 'Mark as deceased', confirm.
- **Correction by the reviewer:** The earlier date is not lost completely: updatePerson records changed fields with old and new value in the person's history. The app has no way to enter that date again, because the card only sets today or empty.
- **Likelihood:** The wrong display is certain on every edit page of such a person; also the age band and yard sign for ordinary people with an address. Replacing the date needs a click and a confirmation.
- **Recovery:** The person page shows the correct values. The old date can be read in the history but not restored through the app.
- **Cause:** The edit page does not pass three optional inputs of the shared card.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/persons/ui/person-form.html:277`, `apps/frontend/src/app/experiences/persons/ui/person-view.html:231`, `apps/frontend/src/app/experiences/persons/ui/person-campaign-facts.ts:60` and 1 more
- **Repair:** The edit page of a person now gives the standing card the date of death, the age band and the household, as the person page does. A deceased person is shown as deceased, 'Mark as deceased' is not offered, and the recorded date stays. The yard sign gets the address, or none for a person without one. The three inputs are now required, so the compiler reports a page that leaves them out.
- **Second check:** The edit page of a person now gives the standing card the date of death, the age band and the household, as the person page does. A deceased person is shown as deceased and cannot be marked a second time. The three inputs are required, so the compiler reports a page that omits them. I found no mistake and changed nothing.
- **Regression test:** apps/frontend/src/app/experiences/persons/ui/person-form.standing-card.spec.ts (6 tests)
- **Report:** [09-angular-state.md](09-angular-state.md)

### A09-2. The description of a task that is being edited is lost when the page is left

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Text typed in the description editor is dropped without a question when another page is opened. By reading, the same applies to the next/previous task keys, closing the tab, and text in the comment and subtask boxes.
- **When:** Open a task, edit the description, click a sidebar link before pressing Save.
- **Likelihood:** Moderate: tasks are used daily and the description editor is part of the page.
- **Recovery:** None for the typed text; the stored description is unchanged.
- **Cause:** The task page edits in place, and the unsaved-changes guard was added only to form pages.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/dashboard.routes.ts:333`, `apps/frontend/src/app/experiences/tasks/ui/task-view.ts:334`, `apps/frontend/src/app/experiences/tasks/ui/task-view.html:62`
- **Repair:** The task page now asks before text you typed is lost: a changed description, a comment, a subtask or an attachment. It asks before another page and before another task, and the browser warns when the tab closes. 'Keep editing' leaves the task and text unchanged. It does not ask when nothing was typed or after the task was deleted. The Help Center article on tasks says so.
- **Second check:** The task page asks before a typed description, comment, subtask or attachment is lost. It asks before another page and before another task, and the browser warns when the tab closes. It does not ask when nothing was typed or after the task was deleted. I found no mistake and changed nothing.
- **Regression test:** apps/frontend/src/app/experiences/tasks/ui/task-view.unsaved-text.spec.ts (18 tests, with the real route entry and the app's route reuse strategy)
- **Report:** [09-angular-state.md](09-angular-state.md)

### A09-3. One click on a template card replaces the written newsletter, and autosave stores that

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** In a stored draft every step can be opened from the step bar. A click on a preset or saved template card replaces the whole HTML and plain text without a question; about 3 seconds later autosave stores it. The undo history of the editor is lost.
- **When:** Open a draft with finished text, click 'Template' in the step bar, click a card.
- **Likelihood:** Low to moderate: the user goes back to look at templates and clicks a card. A click on the card already marked as selected also replaces the text.
- **Recovery:** None after autosave, unless a copy or a saved template exists. Leaving at once and choosing 'Discard changes' keeps the text only if autosave has not run.
- **Cause:** Choosing a template replaces the content without checking whether it was edited.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/newsletters/ui/parts/newsletter-add-template-step.ts:45`, `apps/frontend/src/app/experiences/newsletters/ui/parts/newsletter-add-template-step.ts:74`, `apps/frontend/src/app/experiences/newsletters/ui/parts/newsletter-add-template-step.html:10` and 2 more
- **Repair:** Choosing a built-in or saved template asks first when the newsletter holds content you wrote. 'Keep my content' changes nothing and nothing is autosaved. It does not ask when the content is empty or is still an unchanged template, also in a reopened draft. Clicking the card already selected also asks if the content was edited. The Help Center article on newsletters says so.
- **Second check:** Choosing a template asks first when the newsletter holds content you wrote. 'Keep my content' changes nothing. I corrected one gap: after you chose a saved template and then deleted that template, choosing another one still replaced the content without a question, although it could not be chosen again. The page now asks there too.
- **Regression test:** apps/frontend/src/app/experiences/newsletters/ui/newsletter-template-replace.spec.ts (8 tests)
- **Report:** [09-angular-state.md](09-angular-state.md)

### A10-1. People and Households: the Tags filter and the Issues filter together always return nothing

- **State:** partly repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Both conditions are put on the same joined tag row, whose type must then be 'tag' and also 'issue', so no row matches. The same happens with the Tags pill plus an Issues column filter, the Tags pill plus a Tags column filter for another tag, and on People the Tags pill plus a search text that matches only another tag. Count, select all, export and record order use the same condition.
- **When:** On People, choose a tag in the Tags filter and an issue in the Issues filter.
- **Correction by the reviewer:** The same spec also contains sort tests; those belong to A10-5.
- **Likelihood:** Moderate: any user who combines a tag and an issue.
- **Recovery:** Use two column filters or a smart list; nothing tells the user that the empty result is wrong.
- **Cause:** Conditions on a one-to-many join are applied to one joined row.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/persons/repositories/persons-grid-query.repo.ts:314`, `apps/backend/src/app/modules/persons/repositories/persons-grid-query.repo.ts:373`, `apps/backend/src/app/modules/households/repositories/households-grid-query.repo.ts:271` and 1 more
- **Repair:** On People and Households, two tag or issue conditions together (filter buttons, column filters, or one of each) now find the records that meet both. Rows, count, Select all, record order and export use one shared condition. One case stays on People: one tag filter plus a search text that matches only another tag still finds nothing, because the directions keep that expected-failure test as it is.
- **Second check:** On People and Households, two tag or issue conditions together now find the records that meet both. Rows, count, Select all, record order and export use one shared condition with the workspace filter in each lookup. One case remains on People: one tag filter plus a search text that matches only another tag finds nothing.
- **Regression test:** apps/backend/src/app/modules/persons/grid-filter-combinations.spec.ts (new); quick-search.spec.ts still has its 2 expected failures
- **Still open:** quick-search.spec.ts records the remaining People case as a known defect that was left on purpose, and agent H2 reports an instruction to leave it.
- **Reproduction:** apps/backend/src/app/modules/persons/grid-filter-combinations.audit10.spec.ts, 'the Tags pill and the Issues pill together find the row that has both' (and the other filter tests of the file)
- **Report:** [10-datagrid.md](10-datagrid.md)

### A10-2. Cancel in the advanced query builder does not cancel

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The builder edits the filter in force directly; Cancel and close only hide the window. A cancelled rule is shown as active and is used by the next page, export, Select all and record order while the rows on screen are the old ones. Removing an applied rule and pressing Cancel drops the filter, so Select all followed by a bulk action covers rows the user had filtered out.
- **When:** Open the query builder, change a rule, press Cancel, then go to the next page or press Select all.
- **Correction by the reviewer:** A user can notice it: the Advanced query chip appears or disappears at once, and the selected count is shown before a bulk delete.
- **Likelihood:** Moderate for users of the advanced builder: any change followed by Cancel.
- **Recovery:** Open the builder again and correct it, or press Clear filters. A bulk action on the wrong rows may not be reversible.
- **Cause:** The window edits the filter in force instead of a copy.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/shared/components/datagrid/datagrid.ts:893`, `apps/frontend/src/app/shared/components/datagrid/datagrid.html:782`, `apps/frontend/src/app/shared/components/datagrid/datagrid.html:814` and 1 more
- **Repair:** The advanced query builder now edits a copy of the rules. Only Apply puts the copy in force. Cancel, the X and Escape leave the active filter, the rows, the selection and exports as they were. Opening the builder again shows the rules in force. The help article says this.
- **Second check:** The query builder edits a copy of the rules, including nested groups. Only Apply puts the copy in force. Cancel, the X and Escape all close the window through the same path and change nothing. Every way of opening the builder starts from the rules in force. No correction was needed.
- **Regression test:** datagrid.filters-and-bulk-bar.spec.ts (new), grid-advanced-filter.service.spec.ts, datagrid.selection-filter.spec.ts
- **Report:** [10-datagrid.md](10-datagrid.md)

### A12-1. A form can add its responses to a smart list or a household list, and the people are then lost from it

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** "Add responses to a list" offers every list, including the built-in smart lists "All Subscribers" and "All Volunteers" and lists of households, and the server accepts any list of the workspace. On a smart list the visitor is added by hand and the "joined a list" automation starts; the next refresh deletes all members and writes only those who match the rules, so the visitor is gone. On a household list the row goes into the table for people and the list never shows it.
- **When:** Staff choose a smart list (for example All Volunteers) under Audience on a form or donation page, and visitors submit. The list is refreshed when it is read and over a day old, and always before a newsletter to it is sent.
- **Correction by the reviewer:** "All Subscribers" is mostly harmless, because a form response normally creates a subscription that matches its rule (except while double opt-in is pending or after an unsubscribe). "All Volunteers" is the realistic case: its rule needs a volunteer standing, which submitting a form does not give.
- **Likelihood:** Moderate: "All Volunteers" is offered in every workspace and is a natural choice for a volunteer sign-up form.
- **Recovery:** The people, their "source" tag and the Responses tab remain, so staff can filter by that tag and add them to a static list.
- **Cause:** The restriction to static lists of people was not applied to web forms, neither in the pickers nor on the server.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/forms/ui/forms-page.ts:453`, `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.ts:426`, `apps/backend/src/app/modules/web-forms/repositories/web-forms.repo.ts:132` and 1 more
- **Repair:** Forms and donation pages now offer only static lists of people, with a short note saying so. The server refuses to add a smart list or a household list and names the list. A form that already has such a list can still be saved, and the list can be removed from it.
- **Second check:** Confirmed. Both pages offer only static lists of people, and the server refuses to add any other list on all three save paths. A form that already has a smart or household list can still be saved, and that list can be removed. No correction needed.
- **Regression test:** form-target-list-kind.spec.ts; forms-page.spec.ts; fundraising-form.spec.ts
- **Report:** [12-public-forms.md](12-public-forms.md)

### A12-2. The donation page offers four countries, so a workspace that accepts donors only from another country can receive no online gift

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The required country field of the donation page and its embed code offers only Canada, United States, United Kingdom and Australia. Stripe onboarding accepts 19 countries and the residence settings offer 11 (among them New Zealand, France, Germany, India, Italy, Spain, Netherlands). With donors restricted to such a country, every choice is refused. Without the restriction, a donor there must choose a wrong country, which is stored with the gift.
- **When:** An administrator restricts donors to New Zealand; a donor in New Zealand opens the donation page and submits.
- **Correction by the reviewer:** The German, French and Indian region lists of the settings card also have no effect for online gifts, because no donor can choose those countries.
- **Likelihood:** Low for the mostly Canadian and American audience. Certain for any workspace that allows only a country outside the four, and for any donor who lives elsewhere.
- **Recovery:** Turn the restriction off, or write an own form that posts the country code. Staff can record the gift by hand. Without a restriction, the donor stores a wrong country, which a tax receipt can print.
- **Cause:** The country list is written separately in the settings card, the donation page, the embed code, the form preview and the event page.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/web-forms/routes/web-forms-public.route.ts:1108`, `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.ts:188`, `apps/frontend/src/app/experiences/settings/donations/parts/donations-residency-card.ts:48` and 1 more
- **Repair:** One shared list of 20 countries (all that sign-up accepts, plus India) is used on donation pages, the preview, the embed code, event pages, "Record donation" and the residency settings. A donation page of a workspace that restricts residency offers only its allowed countries.
- **Second check:** Confirmed. One shared list of 20 countries is used everywhere a donor's country is chosen. The public donation page of a workspace with a residence restriction offers only the allowed countries. No other separate country list was found. No correction needed.
- **Regression test:** donation-page-countries.spec.ts; donor-regions.spec.ts; fundraising-form.spec.ts; donations-cards.spec.ts; record-donation-dialog.spec.ts
- **Report:** [12-public-forms.md](12-public-forms.md)

### A12-3. A donor who writes the name of the province instead of its code is refused

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** "State / Province" is a free text field. With donors restricted to Ontario, a donor in Ontario who writes "Ontario" is told "Donor must reside in one of the allowed provinces/states: ON." and the gift is not started.
- **When:** The residence restriction is on with at least one province or state (the settings page proposes Ontario), and a donor writes the name.
- **Likelihood:** Common for a workspace that restricts by province: many donors, and some browser autofill entries, give the full name.
- **Recovery:** The donor can read the code in the refusal message ("ON") and in the field's hint and try again. Some donors will leave instead, and staff are not told.
- **Cause:** The country is changed to its code before the comparison; the province or state is not.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/donations/services/donations.service.ts:140`, `apps/backend/src/app/modules/web-forms/routes/web-forms-public.route.ts:1123`
- **Repair:** A province, state or region written as a name ("Ontario", "Bavaria") is now recognised, not only its code. Capital letters and extra spaces do not matter.
- **Second check:** Confirmed. The name of a province, state or region is accepted as well as its code, and only within the donor's own country. Stored codes such as DE-BY still match. No correction needed.
- **Regression test:** donor-region-name.spec.ts; libs/common/src/lib/donor-regions.spec.ts
- **Report:** [12-public-forms.md](12-public-forms.md)

### A13-2. Event reports of one large newsletter can take every database connection

- **State:** repaired.
- **Review:** plausible; the behaviour of the outside provider was not checked (own test).
- **What happens:** After each report the route counts all events of the newsletter again, since the repair behind a lock on the newsletter row, one report after another. Each waiting report keeps a connection with an open transaction. When as many wait as there are connections, no other request or job gets one, and requests give up after 5 seconds.
- **When:** A newsletter to many recipients is delivered and SendGrid sends its reports faster than they are counted.
- **Correction by the reviewer:** Not introduced by the recent repair. With the row-lock clause removed from the query, 24 reports still delayed another workspace 3.2 s and 48 made its query fail after 5 s. The lock adds queueing, but the full recount per report is the cause. The finder's spec holds the lock from outside; real reports alone reproduce it.
- **Likelihood:** Unknown. It needs about 24 or more reports of one large newsletter in process at once. The number of simultaneous requests SendGrid opens is not known here. Only workspaces with very large lists.
- **Recovery:** Automatic: refused reports get 503 and SendGrid sends them again. Other workspaces see failed or slow requests for some seconds, possibly repeated by the retries.
- **Cause:** Every report recounts all events of the newsletter inside the request, one pool connection each, with no limit on simultaneous recounts.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/newsletters/routes/newsletters-webhook.route.ts:427`, `apps/backend/src/app/modules/newsletters/services/newsletter-statistics.ts:33`
- **Repair:** Event reports of one newsletter that arrive together share one recount. Waiting reports hold no database connection, and there is at most one running and one waiting recount per newsletter in a process. The row lock stays for several processes, so each extra process can still wait with one connection.
- **Second check:** Read and confirmed, no correction. Reports of one newsletter that arrive together share a recount that started after they were stored. Waiting reports hold no database connection, and the bounce and complaint checks still run after each recount. With several server processes, each process can still wait with one connection.
- **Regression test:** newsletters/routes/newsletters-webhook.route.simultaneous.spec.ts, lib/one-at-a-time.spec.ts
- **Report:** [13-performance.md](13-performance.md)

### A13-3. The nightly removal of old newsletter events can use up the memory of the process

- **State:** repaired.
- **Review:** confirmed, with corrections (executed snippet).
- **What happens:** The job reads all expired events of a workspace into memory at once and writes one statement per recipient in one transaction. Normally that is one day of events. When a workspace moves from 90 days of history to 30 or 15, up to 75 days expire on the same night. The process then ends, the API with it, and nothing is removed. The job is taken up again after 30 minutes, up to three times, and again the next day.
- **When:** The daily job after a workspace that sends often to many people has moved to a smaller plan or ended its subscription.
- **Correction by the reviewer:** The spec limit of 10,000 rows is the finder's choice, not a product rule, and the spec does not show a crash. I did not find the reported crash figures in the saved log; my measurement supports them.
- **Likelihood:** Very low: a workspace with about 1.8 million or more events expiring in one night, after a move from 90 days of history to 30 or 15.
- **Recovery:** The container restarts by itself, but the job fails again until an operator removes the rows by hand.
- **Cause:** Totals are added up in process memory instead of in SQL.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:598`, `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:614`, `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:683`
- **Repair:** The nightly removal adds up and deletes old newsletter events inside the database, 20,000 at a time, in one statement per portion. The events are no longer read into the API's memory, and each portion is counted exactly once even if the job stops halfway.
- **Second check:** Read and confirmed, no correction. Old events are added up and deleted in one database statement per 20,000 events. The rules for soft and hard bounces, complaints, and first and last times match the old code. An index on workspace and creation time supports the selection.
- **Regression test:** jobs/handlers/newsletter.handlers.prune-events-memory.spec.ts (30,000 events, two portions), existing prune-events.spec.ts
- **Report:** [13-performance.md](13-performance.md)

### A14-1. Newsletter send time is read and shown in the browser's zone, with no zone named

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** 9:00 typed on the review step means 9:00 on that computer's clock. The confirmation, list and report use the clock of whichever computer shows them, and none names a zone. The newsletter is sent at a different hour than the workspace clock says, and colleagues see different times. This is against the owner decision that all pages use the workspace zone with a label.
- **When:** A staff member whose computer is in another zone than the workspace schedules a newsletter.
- **Correction by the reviewer:** Not an oversight in one line: the recent repair of item 63 deliberately chose the user's own zone, and newsletter-add-steps.spec.ts:201 asserts it. The later owner decision replaces that.
- **Likelihood:** Only when the computer's zone differs from the workspace zone: travelling or remote staff, or a workspace whose zone setting was left at the default Toronto. Most one-office campaigns never meet it.
- **Recovery:** Before the send: cancel the schedule and set it again. After the send: none, the mail went out hours early or late.
- **Cause:** Newsletter pages convert and format times with the browser's zone instead of the shared workspace-zone helpers (zoned-time.ts, DateFormatService).
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.helpers.ts:144`, `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.helpers.ts:156`, `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.helpers.ts:220` and 5 more
- **Repair:** The send time of a newsletter is now typed, stored and shown in the workspace's time zone, in the review step, confirmation, list, detail, report and notices. The review step names the zone. If the zone cannot be loaded, a draft does not open and nothing is saved or sent with a wrong time. The help article says which zone applies.
- **Second check:** Newsletter send times are typed, stored and shown in the workspace's time zone, and the zone is named. I corrected one message: when the zone could not be loaded, the editor told the writer to refresh the page, which would lose an unsaved new newsletter. It now says only that the time zone is needed. Autosave tries again.
- **Regression test:** newsletter-time-zone.spec.ts (new), newsletters-page.spec.ts, newsletter-add-steps.spec.ts
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-2. The same address with or without accents, or with or without the postal-code space, creates two households

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** The address key replaces every character outside a-z and 0-9 with a space, so 'Montréal' becomes 'montr al' while 'Montreal' stays 'montreal'. 'H2X 1Y4' and 'H2X1Y4' also differ. The second spelling creates a second household, and the duplicate search uses the same key, so it does not list the pair.
- **When:** A file is imported, or a new visitor sends a web form, with the other spelling of an address that is already stored. Both spellings are common in Quebec.
- **Correction by the reviewer:** The cause is wider: my own spec shows that 'Ontario' versus 'ON', and a file without a country column versus stored 'CA', also give different keys. Repair these together.
- **Likelihood:** Common in Canadian files: postal codes without a space, province names, and Quebec city names without accents.
- **Recovery:** Select the two households in the grid and merge by hand, but the user must notice them first.
- **Cause:** address-normalize.ts norm() replaces non a-z/0-9 characters with spaces and applies no rule per field for postal code, province or country.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/address-normalize.ts:5`, `apps/backend/src/app/modules/households/submitted-address.ts:57`, `apps/backend/src/app/modules/households/services/households.service.ts:135` and 2 more
- **Repair:** Address matching now ignores accents and keeps letters of every alphabet, so two different streets in Greek, for example, no longer count as one address. Forms, imports, edits and the nightly recalculation use the same function. The key for stored map positions keeps its old spelling rule for Latin text, so those addresses are not sent to Google again.
- **Second check:** Address matching ignores accents and the space in the postal code. Forms, imports, edits, merges and the nightly recalculation use the same function. I corrected German 'ß': 'Hauptstraße' became 'hauptstraßeast' and did not match 'Hauptstrasse'. Now both give one key.
- **Regression test:** address-normalize.spec.ts (new), submitted-address.spec.ts (new), geocoding.cache-key.spec.ts
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-3. Tax year, receipt date and limit period of a gift use Toronto time in every workspace

- **State:** open.
- **Review:** confirmed (ran finder test).
- **What happens:** In Vancouver, a gift between 21:00 and midnight on 31 December gets a receipt dated 1 January and counts in the next tax year and limit. In St. John's, a gift in the first 90 minutes of 1 January counts in the old year.
- **When:** An online gift in those hours, in a workspace outside Toronto time.
- **Correction by the reviewer:** The code comment records Toronto as a deliberate rule, so the owner should confirm the change. REVIEW9 PAY-3 already noted the western-workspace gap.
- **Likelihood:** Low by hours (three hours a year in Vancouver, 90 minutes in St. John's, plus the ends of limit periods), but 31 December evening is a busy time for gifts.
- **Recovery:** Weak: I found no way for staff to change the date of an online gift; the donor's receipt has the wrong year.
- **Cause:** One fixed zone constant for all donation dates.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/donations/donation-time.ts:13`, `apps/backend/src/app/lib/pdf/pdf-common.ts:143`, `apps/backend/src/app/modules/donations/repositories/periods.repo.ts:55`
- **Direction for a repair:** Owner confirms the rule first. Then give the donation-time functions the workspace zone, and store the zone with each issued receipt so later setting changes do not alter old documents.
- **Risk or dependency:** Gifts recorded by hand are stored at 12:00 UTC, which is the next day in New Zealand; switching to the workspace zone without changing parseGiftDate would move those receipts by a day. Store the zone or date with issued receipts. donation-time.spec.ts must change.
- **Reproduction:** apps/backend/src/app/modules/donations/workspace-zone.audit14.spec.ts - '22:30 on 31 December 2026 in Vancouver is a 2026 gift'; '00:30 on 1 January 2027 in St. John's is not a 2026 gift'
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### G1-1. An Admin can delete or deactivate an Owner whose email change is not confirmed yet, and can become Owner as a result

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** The checks refuse an Admin only if the target's role is 'owner'. While an Owner confirms a new address, role is 'viewer' and previous_role is 'owner', so the checks pass and the page offers the buttons. If this was the only Owner, ensureAtLeastOneOwner makes another account Owner; in the test it is the Admin who did it. Deletion removes the Owner's name, address, password and passkeys and cannot be undone.
- **When:** An Owner changes their own email address. Before they confirm it, an Admin opens that user (shown as an invited Viewer) and picks Delete or Deactivate.
- **Correction by the reviewer:** The Admin becomes Owner only when no other active Owner exists and the Admin is the oldest confirmed Admin (otherwise another Admin). The page shows 'Invite sent. Hasn't signed in yet', so this can also happen in good faith. The reactivate check (line 111) was read, not run.
- **Likelihood:** Low: needs an Owner with an unconfirmed email change and an Admin who acts during that time.
- **Recovery:** Deactivation: another Owner can reactivate. Deletion: the account cannot be restored; the new Owner must invite the person again.
- **Cause:** The checks compare authusers.role, which is temporarily 'viewer' during an own email change; the real role is in previous_role.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/auth/services/user-admin.service.ts:49`, `apps/backend/src/app/modules/auth/services/user-admin.service.ts:287`, `apps/backend/src/app/modules/auth/services/user-admin.service.ts:111` and 4 more
- **Repair:** While a user confirms a new email address, the server now uses their real role, not the temporary Viewer role. An Admin can no longer delete, deactivate, reactivate, reset the password of, or re-invite an Owner who is waiting for confirmation. Role changes compare with the real role too. The Users pages show the real role and the status "Confirming new email".
- **Second check:** Confirmed. All five Admin actions on another account (delete, deactivate, reactivate, password reset, resend invite) and role changes use the Owner's real role while a new email address waits for confirmation. Both Users pages show the real role. Every place that writes the parked role and address clears them together, so no stale value can make a real Owner look like a lower role.
- **Regression test:** apps/backend/src/app/modules/auth/pending-email-change.spec.ts (new); libs/common/src/lib/auth.spec.ts; frontend users-page.spec.ts (new) and user-view.spec.ts. All pass.
- **Report:** [additional/G1-accounts-and-sessions.md](additional/G1-accounts-and-sessions.md)

### G1-2. After changing their own email address, a user is locked out by a page reload until the new address is confirmed

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** After the change the user can go on in the open tab as a Viewer, and the profile page offers 'Undo change'. The guard sends every user with email_verified=false to sign-in when the application shell is opened, so a reload or new tab ends access. That page only offers to resend to the new address. With a mistyped address there is no way back: the old address finds no account, the new one is refused as not verified, a reset for the old address sends nothing, and an Admin may not correct a verified account's address.
- **When:** Change your own email address, with or without a typing mistake, and reload the page before confirming.
- **Correction by the reviewer:** The test passes previous_email to the guard, but currentUser does not return it, so a change to the guard alone cannot work. With a correctly typed address, recovery is simply to press the emailed link. Without a reload, the open tab still offers undo.
- **Likelihood:** Low to moderate: every own email change followed by a reload before confirming; the serious case also needs a typing mistake.
- **Recovery:** Correct address: press the link and sign in. Mistyped address after a reload: none inside the product except deletion and a new invitation by an Admin; a sole Owner needs support.
- **Cause:** authGuard treats a pending email change like an account that was never confirmed.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/auth/auth-guard.ts:20`, `apps/frontend/src/app/auth/signin-page/signin-page.html:118`, `apps/frontend/src/app/experiences/profile/profile-page.html:82` and 2 more
- **Repair:** After changing their own email address, a user can reload the page and keep using the app with view-only rights, so they can reach Undo change on their Profile page. An account that was never confirmed still cannot open the app. The Help Center text describes this.
- **Second check:** Confirmed. The route guard, the sign-in guard and the sign-in page use the same rule, so no redirect loop is possible between them. Undo change also reloads the signed-in user, so the real role returns at once. Remaining limit: after the session itself ends, a person who mistyped the new address still cannot sign in with the old one.
- **Regression test:** auth-guard.spec.ts, login-guard.spec.ts, signin-page.spec.ts, and the currentUser case in pending-email-change.spec.ts. All pass.
- **Report:** [additional/G1-accounts-and-sessions.md](additional/G1-accounts-and-sessions.md)

### G1-3. The Users list and the inbox owner menu always treat a member as assigned to the Office

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** The query selects campaign_id, but the code that builds each row leaves it out. The Users list shows Office for every Editor and Viewer after each load, and choosing Office for a member of an election campaign does nothing without a message. In an election campaign the inbox owner menu leaves out that campaign's own Editors, including the person using it. In the Office it offers election Editors, whom the server then refuses.
- **When:** Assign an Editor to an election campaign, then load the Users list or open an email in that campaign.
- **Correction by the reviewer:** The owner-menu part is recent: commit 6133629f1 (2026-12-19) added the filter and the selected column but not the mapping. Not from repair 0db6efbdb. This menu is the only assignment control, so Editors of an election campaign cannot be given or take any email there.
- **Likelihood:** High for workspaces with an election campaign and Editors assigned to it.
- **Recovery:** Users list: use the user's own page. Inbox: only Admins and Owners can be made owner of an email.
- **Cause:** Untyped (any) row mapping in getAllWithCounts omits a selected column.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/auth/repositories/authusers.repo.ts:185`, `apps/backend/src/app/modules/auth/repositories/authusers.repo.ts:138`, `apps/frontend/src/app/experiences/users/ui/users-page.ts:260` and 4 more
- **Repair:** The user list from the server now includes each member's campaign. The Users list and the inbox owner menu therefore receive the real assignment instead of nothing, which they showed as Office. The row now has a strict type, so leaving out one of these fields is a compile error.
- **Second check:** The campaign now reaches the Users list and the inbox owner menu. I corrected a side effect: the general user list, which all staff can read, had also started to return a colleague's previous email address and role. Nothing on screen used them there, so that list returns them empty again. The Admin-only Users list keeps them.
- **Regression test:** Backend pending-email-change.spec.ts and controller.spec.ts; frontend users-page.spec.ts; the existing email-assign spec. All pass.
- **Report:** [additional/G1-accounts-and-sessions.md](additional/G1-accounts-and-sessions.md)

### G1-4. "Resend invite" replaces the password of an existing user who is only confirming a new email address

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** The server treats every unverified account as never activated. For a user with a pending email change the page says 'Invite sent. Hasn't signed in yet' and offers 'Resend invite'. The action replaces the user's password with a temporary one and sends it with an activation link to the new, unconfirmed address. If the address was mistyped, a stranger receives both and can take over the account.
- **When:** A member changes their own email address. An Admin sees the status 'Invited' and presses 'Resend invite'.
- **Correction by the reviewer:** The takeover risk is not created only by this action. My test shows that whoever holds the mistyped address can request a normal password reset there and get a confirmed account with the original role. The effects specific to this action are the replaced password and the unrequested activation email.
- **Likelihood:** Low: an Admin must press 'Resend invite' while the change is unconfirmed.
- **Recovery:** With a correct address the member uses the emailed link and sets a new password. With a mistyped one, an open session can still undo the change, but the old password stays invalid and needs a reset.
- **Cause:** verified=false is used for two different states: never activated, and email change pending.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/auth/services/user-admin.service.ts:174`, `apps/frontend/src/app/experiences/users/ui/user-view.ts:131`, `apps/frontend/src/app/experiences/users/ui/user-view.ts:265` and 1 more
- **Repair:** "Resend invite" is refused for a user who already has an account and is only confirming a new email address, so their password is not replaced. The message says what the user should do. The user page no longer offers the button in this case and shows which address is waiting. Real invitations can still be sent again.
- **Second check:** Confirmed. Resend invite is refused for an existing user who is confirming a new address; the password stays and nothing is sent. The user page shows which address is waiting and does not offer the button. Real invitations can still be sent again.
- **Regression test:** pending-email-change.spec.ts and user-view.spec.ts. All pass.
- **Report:** [additional/G1-accounts-and-sessions.md](additional/G1-accounts-and-sessions.md)

### G1-5. Correct sign-ins of colleagues behind one office address use up a shared limit

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The limits count every attempt per network address, also the successful ones. With 'Require MFA for all users', the sixth person who enters a correct code in the same 15 minutes is refused, and the code (valid for five minutes) can expire before the limit ends. The eleventh person with a correct password is refused in the same way.
- **When:** Six people behind one internet connection sign in from new devices within one 15-minute window, for example at the start of a canvass or on a training day.
- **Correction by the reviewer:** Six codes matter only with MFA required or two-factor switched on, and only from a device and address without an active session. verifyPasskeyAuthentication has the same limit of ten.
- **Likelihood:** Moderate: a shared office or training session where many people sign in within one 15-minute window. The proxy setting TRUST_PROXY=1 is still unmeasured in the go-live checklist; if it is wrong, more users share one count.
- **Recovery:** Wait at most 15 minutes (the page shows a countdown), then sign in again for a new code.
- **Cause:** The per-address limit counts successful attempts.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/auth/trpc.router.ts:138`, `apps/backend/src/app/modules/auth/trpc.router.ts:123`, `apps/backend/src/app/modules/auth/trpc.router.ts:410`
- **Repair:** Successful sign-ins, sign-in codes and passkey sign-ins no longer use up the limit shared by one office address. Failed attempts still count: 10 sign-ins and 5 codes per 15 minutes. Each attempt is counted before it runs, so simultaneous guesses cannot pass together. A new limit of 10 sign-ins per account and address, successes included, prevents floods.
- **Second check:** The repair works, but I corrected a mistake in it. The new limit per account was counted before the limit per address, so each refused guess at another account stored one more database row. The address is now counted first. An attempt refused by the account limit is taken off the address count, so one person who keeps trying does not block colleagues.
- **Regression test:** sign-in-limits.spec.ts (new) and durable-rate-limiter.spec.ts. All pass.
- **Report:** [additional/G1-accounts-and-sessions.md](additional/G1-accounts-and-sessions.md)

### G2-1. On the national US maps, every state's district with the same number counts as 'in your district'

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The published US maps are one file for the whole country, with area names such as 'Congressional District 12' and the state only in the code. A campaign's area is stored and compared by name, and the form offers each name once. An Ohio campaign for District 12 therefore reads 'In your congressional district' on households in District 12 of Texas.
- **When:** A US workspace adds a published congressional, state senate or state house map, chooses its district in the campaign form, and holds households in more than one state, for example donors.
- **Likelihood:** Any US district campaign using a published map, for households located in another state that has a district of the same number. The campaign's own state is answered correctly.
- **Recovery:** None in the product. The user can filter by state as well, or upload a map of the own state.
- **Cause:** A campaign's area is identified by name, although codes exist on the map and on household_districts.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/households/electoral-areas.ts:193`, `apps/backend/src/app/modules/households/electoral-areas.ts:248`, `apps/backend/src/app/modules/households/electoral-areas.ts:299` and 2 more
- **Repair:** A picked suggestion now carries the area's code, which is saved with the campaign and used in every 'in your district' comparison. Suggestions from the national US maps show only the campaign's state. Same-named areas of one map are offered separately, with the code in brackets. Areas typed by hand are still compared by name.
- **Second check:** Checked, no correction needed. A chosen area is saved with its code, and the household page, both lists and sorting by territory all compare that code. The published US maps offer only the campaign's own state. Areas typed by hand are still compared by name. The published US map files use codes that start with the state's two digits, as the code expects.
- **Regression test:** modules/households/seat-status.spec.ts; modules/campaigns/area-suggestions.spec.ts (written after the repair, so not seen failing); campaign-form.spec.ts; jurisdictions.spec.ts
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-2. An address the provider could not find is stored as 'Located' in the centre of the town

- **State:** open.
- **Review:** plausible; the behaviour of the outside provider was not checked (ran finder test).
- **What happens:** For a street it does not know, the provider usually answers with the town, marked partial_match and APPROXIMATE. The code takes the first result and ignores both marks. The household becomes 'Located', gets the ward and riding of the town centre, and can be cut into a turf there. The answer is remembered for that address.
- **When:** A misspelled street, a rural route or a post office box with a town, on a plan with address lookups.
- **Correction by the reviewer:** The test proves the handling of such a reply, not that Google sends it. Post office boxes and rural routes were not tried.
- **Likelihood:** Probably regular in imports with misspelled streets, on the plan with lookups. Frequency not measured.
- **Recovery:** Staff must notice the wrong pin, then correct the address. Nothing marks these households.
- **Cause:** The precision marks of the provider's answer are ignored, and only an empty answer counts as not found.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/gis/geocode-address.ts:112`, `apps/backend/src/app/lib/gis/geocode-address.ts:120`, `apps/backend/src/app/lib/gis/geocoding.ts`
- **Direction for a repair:** Treat a town-level answer as not found, or keep it with a separate status that is left out of matching and turf cutting. Decide separately about postal-code level answers.
- **Risk or dependency:** Check real replies first. partial_match alone is too strict: it is also set for small spelling corrections with an exact house. geocode_cache keeps old answers.
- **Reproduction:** apps/backend/src/app/lib/gis/inexact-answer.auditG2.spec.ts - 'does not put a street that was not found into the ward of the town centre'
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-3. A voter file with several district columns makes the wrong column the campaign's own map

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** State house, state senate, congressional and ward columns all become seat-area sets of the campaign's jurisdiction with no chamber. The choice falls to the highest id, the last column in the fixed list, normally Ward. A state senate campaign then sees ward names in its own district column, and households inside its district read as outside it.
- **When:** A US campaign imports a voter file with, for example, state house, state senate and ward columns, and has no map with outlines for that office.
- **Correction by the reviewer:** Adding a published map does not always correct it. In my test, with no household located, the answer became 'unknown', because the map with outlines is preferred over the imported names. A column added by a later import also wins, since created_at is compared first. By reading, a Canadian file with riding and ward columns has the same problem.
- **Likelihood:** Common for US campaigns that rely on voter-file columns, which the code describes as the way to get areas without paid lookups.
- **Recovery:** Delete the unwanted imported maps, or import only the column of the office. The user is not told.
- **Cause:** The meaning of each imported column (level of government, chamber) is known but not stored.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/households/electoral-areas.ts:609`, `apps/backend/src/app/modules/households/electoral-areas.ts:684`, `apps/backend/src/app/modules/households/electoral-areas.ts:69`
- **Repair:** Each imported district column now stores its own level of government and chamber. A state senate campaign therefore uses the senate column, not the ward column. Columns that can mean any level are used last. Turf cutting follows the same rule and can still use an imported ward column of another office. Files imported before this change keep their old settings until they are imported again.
- **Second check:** Checked, no correction in the code. Each imported column keeps its own level of government and chamber, and the campaign's own column is chosen. One statement of the repair agent is wrong: importing a file again does not change the settings of an imported map that already exists. Only deleting that map and importing again does. This affects old test data only.
- **Regression test:** modules/households/seat-status.spec.ts; modules/canvassing/turf-areas.spec.ts; electoral-import-schema.spec.ts
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-4. Renaming an area on the map takes it away from the campaigns that represent it

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** The rename updates the area and the turfs cut from it, but not campaign_areas, which also stores the name. After the next match every household in the campaign's own area changes from 'in' to 'other'.
- **When:** An Admin corrects the name of an area on a drawn or uploaded map that a campaign represents.
- **Correction by the reviewer:** Saving the campaign unchanged does not help, but removing the old area and choosing the new name does.
- **Likelihood:** Low to moderate: an Admin corrects a name on a drawn or uploaded map after the campaign was set up. Published maps cannot be edited.
- **Recovery:** Remove and add the area in the campaign form. No message tells the user to do this.
- **Cause:** campaign_areas stores a copy of the area name, and the rename does not update it.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/boundaries/controller.ts:566`, `apps/backend/src/app/modules/boundaries/repositories/boundary-features.repo.ts:63`, `apps/backend/src/app/modules/households/electoral-areas.ts:299`
- **Repair:** Renaming an area, or changing its code, also updates the campaigns that represent it, in the same transaction. If the campaign already holds the new name, that case is handled. Households read 'other' until the match job has run, about a minute later. The Help Center text now says this.
- **Second check:** Checked, no correction needed. A rename or a new code updates the campaigns that chose that area from that map, in the same transaction. Typed areas, and areas with the same name but another code, are left alone. Households show the old answer until the match job has run; the Help Center text says so.
- **Regression test:** modules/households/seat-status.spec.ts; modules/boundaries/map-files-and-edits.spec.ts
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-6. Creating an empty precinct map stops turfs from following the ward map

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** A voting subdivision map is always preferred to a seat map, even with no areas in it. All doors then have no area and turfs cross ward lines, while the preview still says 'a turf never crosses a boundary line'. By reading, the same false statement appears for a new map whose first matching pass has not finished.
- **When:** Somebody presses 'Create map and start drawing' for a voting subdivision map and leaves it unfinished; then turfs are cut.
- **Likelihood:** Low: needs an unfinished voting subdivision map for the same office next to a seat map. The false statement also appears if turfs are cut before a new map's first matching pass.
- **Recovery:** Delete the empty map, retire the turfs and cut again.
- **Cause:** The choice of map for turfs does not check that the map has areas, and 'bounded' means only that a map was chosen.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/lib/turf-boundary.ts:160`, `apps/backend/src/app/modules/canvassing/lib/turf-boundary.ts:185`, `apps/backend/src/app/modules/canvassing/services/turf-cutting.service.ts:123`
- **Repair:** Turf cutting never chooses a map with no areas in it. The preview says that turfs follow the map only when at least one of the doors has an area on it. See the notes: the dialog's text for the other case belongs to agent H4 and needs new wording.
- **Second check:** The choice of map is right. I corrected the text of the cut dialog: it said that the map does not apply to the campaign's office, which was no longer always true. It now gives the three possible reasons: another office, no area at these doors, or a new map that is not matched yet.
- **Regression test:** modules/canvassing/turf-areas.spec.ts
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-7. Two areas with the same name on one map are cut as one area

- **State:** repaired.
- **Review:** confirmed, with corrections (executed snippet).
- **What happens:** Doors are grouped by area name. 'Precinct 1' of two counties, or the same district number of two states, becomes one group, and one turf can hold doors far apart.
- **When:** An uploaded map of several counties, or a national US map, with doors in two areas of the same name.
- **Correction by the reviewer:** The stated limit is wrong. The sweep crosses the full width in each latitude band. With the real engine, two equally named areas about 42 km apart at the same latitude, 400 doors each and 40 per turf, gave 20 mixed turfs of 20. Only areas that lie north and south of each other mix at the border alone (2 of 20). Raised from P3.
- **Likelihood:** Low: a map of several counties or states with repeated names, and doors in both areas.
- **Recovery:** Upload the map again with a name property that is unique, then cut again.
- **Cause:** Areas are identified by name, not by map and code.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/lib/cutting-engine.ts:138`, `apps/backend/src/app/modules/canvassing/repositories/turfs.repo.ts:301`
- **Repair:** Doors are grouped by area name and code, so two areas with the same name are cut separately. Refreshing a turf adds only doors of its own area. Renaming one of two same-named areas renames only its own turfs. The way the engine sweeps is unchanged.
- **Second check:** Cutting was right, but I found and corrected a mistake in refreshing. A delivery outing is given only the requests still waiting. When all of those lay in the other area of the same name, the outing took them, whatever the distance. A refresh now always compares with the code of the doors the turf already has.
- **Regression test:** modules/canvassing/turf-areas.spec.ts
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G7-1. Merging a do-not-contact household with its duplicate leaves the duplicate's residents open to email, letters and calls

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The merge keeps the household's do-not-contact mark, but the people who were stored at the unmarked record keep do_not_contact = false. Newsletters and automations decide by person, so these people are still emailed. This happens whichever record is kept.
- **When:** One address is stored twice, with some residents on each record. A canvasser records 'Do not contact' for the household on one record. Staff then merge the two records.
- **Correction by the reviewer:** None of substance. The Help Center sentence 'Everyone who lived there at that time is marked' is the weaker support; engagement.ts ('the address and everyone who lives there') is the stronger one.
- **Likelihood:** Low to medium: needs a duplicate address with residents on both records, a household-level do-not-contact answer on one, and then a merge. The Duplicates page exists for such pairs.
- **Recovery:** Staff can mark each person by hand. The merged household page shows the household mark, but nothing says that some residents are not marked. Emails already sent cannot be taken back.
- **Cause:** The mark is stored on the household and on each person. The merge carries over only the household's copy.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/households/repositories/households-merge.repo.ts:160-170`, `apps/backend/src/app/modules/households/repositories/households-merge.repo.ts:297-305`
- **Repair:** When exactly one of the two merged households is marked do not contact, the people who come from the unmarked record are now marked too, on every channel, in the same transaction. People from the marked record keep what they have, so a mark that staff removed stays removed. When both or neither are marked, nobody changes. The help article on duplicates says so.
- **Second check:** No correction was needed. When only one of two merged households is marked do not contact, everyone from the other household is now marked on every channel, in the same transaction and whichever record is kept. People whose own mark staff removed stay unmarked. Merging with the household for people without an address is still refused, so unrelated people cannot be marked.
- **Regression test:** apps/backend/src/app/modules/households/repositories/merge-do-not-contact-residents.spec.ts (new): both directions, a cleared person stays unmarked, an email-only refusal becomes every channel, controls.
- **Report:** [additional/G7-interactions-between-repairs.md](additional/G7-interactions-between-repairs.md)

### G7-2. Deleting a tag that an excluded smart list looks for sends the newsletter to the excluded people

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** Deleting a tag or issue is refused while an unfinished newsletter excludes it by name, and deleting a list is refused while a newsletter excludes the list. When the newsletter excludes a smart list whose rule names the tag, the deletion is accepted. The send job works out the smart list again, finds nobody with the tag, and mails the people who were to be left out.
- **When:** A smart list 'Press' has the rule 'tag is journalist'. A scheduled newsletter includes everybody and excludes 'Press'. Someone deletes the tag 'journalist' on the Tags page. The newsletter is then sent.
- **Correction by the reviewer:** Not introduced by the recent repair: before it, deleteMany had no refusal at all, so the deletion was accepted then too. It is an incomplete repair (repair report: deletion of an excluded tag). The refresh call is at newsletter.handlers.ts:165, not 162.
- **Likelihood:** Low: needs an unfinished newsletter that excludes a smart list, and the deletion of the exact tag its rule names before the send.
- **Recovery:** Before the send: correct the list or the audience, if somebody notices the higher recipient number. After the send: none, the mail is out.
- **Cause:** The check for uses of a tag before deletion covers names stored in the newsletter, not names in the rules of lists the newsletter excludes.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/newsletter-audience.ts:115-170`, `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:143-160`, `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:162`
- **Repair:** Deleting a tag or issue is refused while an unsent newsletter excludes a smart list whose rule looks for that name, at any depth, compared trimmed and in lower case. The message names the newsletter and says what to do. Rules with 'not equal' or 'does not contain' do not block a deletion. The help article on tags says so.
- **Second check:** I corrected an incomplete repair. Deleting a tag or issue was still accepted when the excluded smart list named only part of it ('contains', 'starts with', 'ends with', or a name with *), so excluded people would have been mailed. These deletions are now refused too, compared the same way the list itself compares. Rules that ask for any tag, or a different tag, do not block a deletion.
- **Regression test:** apps/backend/src/app/modules/newsletters/newsletter-audience.spec.ts, group 'that a smart list looks for': refusals for tag and issue, a newsletter without own tags, allowed cases, and unchanged audiences for the two negative operators.
- **Report:** [additional/G7-interactions-between-repairs.md](additional/G7-interactions-between-repairs.md)

### G7-3. The first use of a tag with an issue's name sends a scheduled newsletter to other people

- **State:** open.
- **Review:** confirmed (ran finder test).
- **What happens:** A newsletter stores the name of an issue without its type. As soon as a tag with the same name exists, the stored name means the tag. The newsletter then goes to the people with the tag, and the people with the issue get nothing.
- **When:** A newsletter that includes the issue 'housing' is scheduled. Before the send, a person gets the tag 'housing' from a Zap, from staff on the person page or from a bulk tag. By reading, the first submission of a form whose target tag does not exist yet does the same.
- **Correction by the reviewer:** Already recorded as open in the repair report ('Creating a tag, or renaming one, to the name of an issue that a newsletter includes'). The new parts are the reproduction and the triggers without staff action on the Tags page. Before the repair both groups were mailed; now the people with the issue are left out completely.
- **Likelihood:** Low: a tag must get exactly the name of an issue that an unfinished newsletter includes.
- **Recovery:** Before the send: the recipient number may change, and the name can be corrected. After the send: the people with the issue can get a second newsletter; the mail to the others cannot be taken back.
- **Cause:** newsletters.segments stores names without the type (tag or issue).
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/newsletters/repositories/newsletters.repo.ts:455-485`, `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:84-107`, `apps/backend/src/app/modules/zapier/zapier-inbound.route.ts:216` and 1 more
- **Direction for a repair:** Store the type with each name in the newsletter's audience.
- **Risk or dependency:** Changes the stored audience format: composer, send, duplicate, resend, rename, merge and deletion checks all read it. Old rows without a type must stay readable.
- **Reproduction:** apps/backend/src/app/modules/newsletters/issue-becomes-tag.auditG7.spec.ts
- **Report:** [additional/G7-interactions-between-repairs.md](additional/G7-interactions-between-repairs.md)

### G6-2. A file that Excel saved as "CSV (Comma delimited)" loses its accented letters without a warning

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** On Windows this Excel format is written in Windows-1252. The wizard and the server both read it as UTF-8, so each accented letter is stored as the replacement character and cannot be recovered from the stored value.
- **When:** Import a French or Spanish name list saved with Excel's plain CSV choice.
- **Likelihood:** Regular for Canadian French or Spanish name lists saved from Excel on Windows.
- **Recovery:** Delete the import with its people and import a CSV UTF-8 file. Merging a corrected file does not repair names, because filled fields are not replaced.
- **Cause:** Both parsers assume UTF-8 without checking the bytes.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/csv-import/csv-stream.ts:114`, `apps/backend/src/app/lib/csv-import/csv-stream.ts:126`, `apps/frontend/src/app/experiences/imports/ui/import-wizard.ts:411` and 2 more
- **Repair:** A CSV saved by Excel as plain "CSV" (Windows-1252) is now read correctly by the import job and by the import page. Text that is not valid UTF-8 is read as Windows-1252; UTF-8 files read as before. The first part of a large file, which the page uses for its preview, is read the same way. Help text adjusted.
- **Second check:** A CSV saved by Excel on Windows as plain "CSV" keeps its accented letters, in the import and on the import page. I also tried UTF-8 with and without the byte mark at the start, UTF-16, quoted cells, tabs, semicolons and bytes arriving in small pieces: all read correctly. The new reading method does not slow imports noticeably.
- **Regression test:** persons-import-file-contents.spec.ts, csv-stream.spec.ts, libs/common csv.spec.ts, import-wizard.spec.ts (encoding of the file)
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

### G6-3. Two people in one file with the same email: the second is dropped or kept depending on how far apart the rows are

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** Rows are handled 100 at a time. Within one group the later row with the same email is always dropped, also with 'Merge' and 'Import as new anyway'. In a later group the user's choice is followed. Before that, the Review step says 'No duplicate emails and no email problems found in this file', because it compares only with people already in the workspace.
- **When:** Import a list with a couple who share one email address, with 'Import as new anyway' or 'Merge'.
- **Correction by the reviewer:** For a small file with no match in the workspace the three choices are not shown, so the default Merge applies. 'Import as new anyway' can be chosen only when another row matches a stored person, or for a large file. Under Merge, 100 rows apart, my test shows the second person of a couple is merged into the first (merged 1, skipped 0) without any reason. In both cases that person is not added.
- **Likelihood:** Moderate: household and church lists often repeat one address for a couple.
- **Recovery:** When dropped, the row is named in the downloadable reasons. When merged from a later group, only the merged count shows it.
- **Cause:** Repeats inside a group of 100 are handled by a separate rule that ignores the user's choice.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/persons/services/persons-import.stages.ts:202`, `apps/backend/src/app/modules/persons/services/persons-import.writes.ts:344`, `apps/frontend/src/app/experiences/imports/ui/import-wizard.ts:257` and 1 more
- **Repair:** The Review step now counts rows that repeat an email of an earlier row, no longer says "No duplicate emails" for them, and offers merge, skip or import as new. Merge fills blanks of the earlier row and lists by name anyone who was not added separately. Import as new adds the second person without the email. The choice now also appears when the duplicate check failed.
- **Second check:** Rows of one file with the same email now follow the choice of merge, skip or import as new, however far apart they are. The Review step counts them. A person who was merged and not added separately is named in the reasons. Tags, lists, addresses, districts and counts of merged rows are handled correctly.
- **Regression test:** persons-import-file-contents.spec.ts; import-wizard.spec.ts (a file that holds one email address twice)
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

### G6-4. A People export imported again puts the full name in First name and the whole address in Street

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** With the default columns the People grid exports 'name' and 'address'; first name, last name and the address parts are hidden columns and are left out. The importer preselects First name and Street line 1 for them, so last name and city stay empty. Any other file with a single 'Name' heading gets the same choice.
- **When:** Export People with the default columns and import the file into a workspace that does not hold these people.
- **Correction by the reviewer:** Confirmed up to the database, not only up to the mapped row. A default export also holds the support column, which does not change the result. The wizard shows the choice with sample values, so the user can see it but cannot split it there. Mapping a lone 'Name' heading from other products to First name is a design limit; the broken promise concerns pplCRM's own export.
- **Likelihood:** Low for moving an own export to another workspace; common for other lists with one Name column.
- **Recovery:** Show the hidden columns, export again, delete the wrong import and repeat it.
- **Cause:** The export writes computed display columns, and the importer maps them to partial fields.
- **Code (in `6cc9539ea`):** `libs/uxcommon/src/components/csv-import/persons-field-mapping.ts:135`, `apps/backend/src/app/modules/exports/export-tables.ts:354`, `apps/frontend/src/app/experiences/persons/ui/persons-grid.ts:102` and 1 more
- **Repair:** People and Households exports now also write first name, last name and each address part in separate columns, both in direct downloads and in background exports. When a file has those columns, the import skips the combined Name and Address columns. Older exports without the parts still map Name to First name and Address to Street 1, because files from other products use those headings.
- **Second check:** People and Households exports also hold the name and address parts in separate columns. The import page uses those and leaves out the combined Name and Address columns. This works for direct downloads and for background exports. I found no mistake.
- **Regression test:** datagrid.export.spec.ts, export.handlers.spec.ts, import-wizard.spec.ts (the columns of an exported file)
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

### G4-1. The task page joins the lines of a description typed on the New task page, and removes text between angle brackets

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The New task page has a plain text box and stores the text as typed. The task page shows the stored text as HTML, so several lines become one line and text such as &lt;ann@example.org> disappears. The stored text is complete until somebody opens and saves the description in the editor, which then replaces it.
- **When:** Tasks, New task, type a description with more than one line or with an address in angle brackets, create it, open the task.
- **Correction by the reviewer:** The assignment email has the same fault: taskEmailDetails() (modules/tasks/task-email-details.ts) also cleans the stored plain text as HTML, so bracketed text is removed there too.
- **Likelihood:** High: any task created on the New task page with a description of more than one line. Text in angle brackets is less common.
- **Recovery:** The stored text stays complete until somebody saves the description in the editor; after that the removed text must be typed again.
- **Cause:** The description is written as plain text on one page and by the import, but read as HTML everywhere.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/tasks/ui/task-add.html:52`, `apps/frontend/src/app/experiences/tasks/ui/task-add.ts:210`, `apps/frontend/src/app/experiences/tasks/ui/task-view.html:104`
- **Repair:** A task description stored as plain text now keeps its lines and the text between angle brackets on the task page, in its editor, in the one-line text of the task list and board, and in the assignment email. The conversion happens when the text is shown, so it covers every source: New task page, inbox dialog, import, automation and door reports. Stored data is not changed.
- **Second check:** Checked, no correction. Plain text is converted to HTML when it is shown: on the task page, in its editor, in the list and board line, and in both assignment emails. The result is still cleaned before it is shown.
- **Regression test:** libs/common/src/lib/task-details.spec.ts, task-view.plain-description.spec.ts (both new); additions to task-details-line.spec.ts and task-email-details.spec.ts
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G3-2. An import loses up to 100 rows when one batch collides with other work

- **State:** repaired.
- **Review:** confirmed, with corrections (ran the test of the finder and an own test).
- **What happens:** - Severity P2. Status: reproduced. New. - Where: `BE/modules/persons/services/persons-import.service.ts:415-450`, and the order of the writes in `persons-import.writes.ts:78` (households read without a lock), `:401` and `:461` (people written in file order). The importers of households (`households-import.service.ts:327`), companies (`companies/controller.ts:385`) and tasks treat a failed batch in the same way. - What happens: 100 rows are one transaction. When the database cancels it for a deadlock, or because a household or person was merged away or deleted a moment earlier, all rows of the batch are counted as errors and the import goes on. Nothing is tried again, although a second try would succeed. - Trigger: (a) two files that contain some of the same people in a different order, or the same new tags, are imported at once; the wizard allows this and the worker runs up to three jobs of one workspace; (b) staff merge or delete a household or person that the current batch names. An import of a large file runs for minutes. - Evidence: two updating imports in opposite order: one of the two lost its batch in 12 of 12 rounds. Two imports of the same new people: 10 of 12. With new tags in opposite order: 11 of 12. Import and household merge: 2 and 5 of 12 in two runs. Import and person merge: 1 and 3 of 12. - Attempts to disprove: the History page shows the error count, names the lost rows (at most 500) and says "Import only those rows again", so recovery is possible by hand. This is why it is not P1. Repair 247 covers a record that was removed between two batches, not during one. - Reproduction: `import-collisions.auditG3.spec.ts`, "two files that update the same people in a different order lose no rows": `expected 400 to be +0`; "a file with one person at an address that staff are merging away loses no rows": `expected { inserted: +0, merged: +0, …(1) } to match object { inserted: 100, errors: +0 }`. - Regression test: the same file. - Repair: run the batch again a few times after 40P01, 23503 and 40001, in all four importers. Writing people and tags in id or name order would avoid most deadlocks.
- **When:**
- **Correction by the reviewer:** The title is too low: "up to 100 rows" is per collision, and the loss repeats; up to half of a file was lost. The History page itself shows only "N errors"; the sentence "Import only those rows again" is in the downloaded reasons file. That file has row number, email and reason, not the data of the row, and names at most 500 rows. With "skip" and 3,000 new people in both shuffled files, no row was lost in two runs. For households, companies and tasks only the missing retry was read, no collision was shown.
- **Likelihood:** Low to moderate: needs two overlapping imports with "merge" at once, or a merge/delete of a record during the fraction of a second in which its batch is saved.
- **Recovery:** Import the same file again. Rows without an email would be added twice, so those must be picked out by row number.
- **Cause:** A database cancellation that would succeed on a second try is handled like bad data; people are also locked in file order.
- **Code (in `6cc9539ea`):** ``BE/modules/persons/services/persons-import.service.ts:415-450`, and the order of the writes in `persons-import.writes.ts:78`(households read without a lock),`:401`and`:461` (people written in file order). The importers of households (`households-import.service.ts:327`), companies (`companies/controller.ts:385`) and tasks treat a failed batch in the same way.`
- **Repair:** All four importers run a cancelled batch again: up to four runs after a deadlock or serialization failure, two after a lock timeout. The people and household importers also do so after a missing record, and first forget remembered ids. Counters are added only after the save. Matched people are updated in id order, tags in name order. Batches still failing after that are reported as before.
- **Second check:** Two mistakes corrected. (1) Before a second run the import forgot its remembered ids, so a renamed tag came back under its old name, and lists and companies were looked up by old name. The ids now stay; each run already checks that they exist. (2) With Merge, a row about a person merged away or deleted at that moment was counted as merged but its data was lost. The batch now runs again.
- **Regression test:** modules/persons/services/imports-at-the-same-time.spec.ts (new; all four importers, counters on data_imports checked); lib/run-again.spec.ts (new)
- **Report:** [additional/G3-simultaneous-operations.md](additional/G3-simultaneous-operations.md)

### G3-3. Saving the person or household form puts back old values over what others changed meanwhile

- **State:** partly repaired.
- **Review:** confirmed, with corrections (ran the test of the finder and an own test).
- **What happens:** - Severity P2. Status: reproduced. New. - Where: `FE/experiences/persons/ui/person-form.ts:463-469` and `:894-916`; `FE/experiences/households/ui/household-form.ts:398`; the server stores whatever it is sent (`BE/modules/persons/services/persons.service.ts:274-312`). The newsletter composer (`newsletter-add.ts:732`) and the event form (`event-form.ts:385-405`) also send every field. - What happens: the form sends all of its 15 fields, also those nobody touched, with the values from the moment the page was opened. A phone number, email, note or owner that was stored in the meantime is replaced by the old value or by nothing. The message names only the field the user changed, and nobody is told that something was erased. - Trigger: staff have a person open. A volunteer at the door saves the person's phone and email (`companion-side-effects.service.ts:323-341`), a colleague edits the person, or an import fills in blank fields. Staff then correct the spelling of the name and save. - Evidence: after a save with an old form, the stored person had the new first name, an empty phone and email, and no owner. - Attempts to disprove: neither the page nor the server compares a version or a time of change, and the page does not load the person again before saving. The page already knows which fields changed (`changedFieldLabels`), but uses this only for the message. Editing one field on the person page sends only that field and is safe. The activity log keeps the old and new values, so staff who notice it can restore them. Repair-report line 2378 records the same problem for settings only; A05-2 for the status of an automation only. - Reproduction: `person-form-overwrite.auditG3.spec.ts`: `expected [ 'email', 'mobile', 'notes', …(1) ] to deeply equal []`. - Not proven by a test: household form, event form and composer (read in the code). - Regression test: the same file, with a case for the household form. - Repair: send only the fields that differ from the loaded values. For the newsletter text, refuse a save when the stored newsletter changed after it was loaded.
- **When:**
- **Correction by the reviewer:** The composer, household form and event form are now proven by tests, not only read. For events the old start time, capacity and published state go back too; for a newsletter "Send" also saves the old text first and then sends it. Automatic saves of the composer do the same, but only after the user changed something and only while it is a draft. The person page has no single-field editing of name, phone, email or notes, against what the author wrote: only its do-not-contact and standing switches send one field (person-campaign-facts.ts). Those texts are changed through the edit form, or one cell at a time in the People grid.
- **Likelihood:** Moderate in a team: two staff on one record, or a volunteer or import that fills a phone or email while the edit page is open.
- **Recovery:** Old values can be typed again from the activity log, if somebody notices. Nothing tells them to look.
- **Cause:** Edit forms send a full copy of the record as it was at loading, and updates have no version check.
- **Code (in `6cc9539ea`):** ``FE/experiences/persons/ui/person-form.ts:463-469`and`:894-916`; `FE/experiences/households/ui/household-form.ts:398`; the server stores whatever it is sent (`BE/modules/persons/services/persons.service.ts:274-312`). The newsletter composer (`newsletter-add.ts:732`) and the event form (`event-form.ts:385-405`) also send every field.`
- **Repair:** Person, household, event, shift, company, team, campaign, list, donation page and user forms now send only fields changed since loading or the last save. A household address with its coordinates, an event's times and a campaign's office fields each stay one group. The server refuses a newsletter save, automatic save, Send or Schedule when somebody else changed the draft meanwhile. The text stays on the page.
- **Second check:** Edit forms send only the fields changed since loading or the last save. The server refuses a newsletter save, Send or Schedule when somebody else changed the draft meanwhile. I added: Send and Schedule from an outdated page are now also refused when a colleague changed and scheduled the newsletter. Before, Send mailed the old text, and Schedule replaced the colleague's text without a message.
- **Regression test:** New: changed-values.spec.ts. Extended: saving-an-edit-form.spec.ts (8 forms, second save, nothing changed), the person, household, event, fundraising and user specs, newsletter-saving.spec.ts (real database), newsletters trpc.router.spec.ts, newsletters-service.spec.ts, newsletter-add.spec.ts, optional-ids.schema.spec.ts.
- **Still open:** Two newsletter cases still replace newer text. (1) Save draft in an older page is accepted after a colleague changed and scheduled the newsletter; the message mentions only the cancelled schedule. This follows the settled decision that saving a scheduled newsletter returns it to draft. (2) The check is skipped when the last change was made by the same person, for example in a second tab, because the answer to their own last save may have been lost.
- **Report:** [additional/G3-simultaneous-operations.md](additional/G3-simultaneous-operations.md)

## P3: minor

### A01-2. Saving a record that was merged or deleted meanwhile is reported as saved

- **State:** repaired.
- **Review:** confirmed (own test; ran finder test). The reviewers rated it P2 / P3.
- **What happens:** The UPDATE matches no row and the repository returns undefined. No caller checks this, so the request succeeds. The person page shows "Saved ..." with the changed fields, but nothing was stored. For a person, an 'update' entry is also written to the activity log for the id that no longer exists.
- **When:** One user has a person (or company, task, household) open. A colleague merges or deletes it. The first user saves.
- **Correction by the reviewer:** Households and tasks, which the finder named without a test, behave the same (my spec). Line 966 is the showSuccess call; it does not read the result.
- **Likelihood:** Low: needs a colleague to merge or delete exactly the record that is open in another window before it is saved. Bulk deletes and duplicate merges make it possible in normal use.
- **Recovery:** The user must type the values again on the kept record, but is told that the save worked, so they may never notice.
- **Cause:** PersonsService.updatePerson and BaseController.update ignore an UPDATE that matched no row.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/persons/services/persons.service.ts:304`, `apps/backend/src/app/lib/base.controller.ts:235`, `apps/frontend/src/app/experiences/persons/ui/person-form.ts:966`
- **Repair:** Saving a record that was deleted or merged now fails with "Your changes were not saved. This record was deleted or merged into another record." No activity entry is written. This covers people, households, companies, tasks and every other record saved through BaseController.update. The background list refresh still ignores a deleted list, and newsletters keep their own conflict messages.
- **Second check:** Saving a record that was deleted or merged is refused with a plain message, and no update entry is written. I read the callers of the shared update method that my search found. The person, household and task pages show the server's message.
- **Regression test:** lib/save-missing-record.spec.ts (new); person-updated-event.spec.ts and userprofiles/controller.spec.ts changed
- **Report:** [01-database-integrity.md](01-database-integrity.md)

### A01-3. The automatic Google lookup overwrites what a user typed in the company during the lookup

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The job reads the company, sends two requests to Google, and then writes the website, phone, description and industry that were blank in the first read. The write has no "still blank" condition. If Google found nothing, it puts NULL over the user's text.
- **When:** Opening a company page queues the job when there is no Google answer yet. The user enters a website and saves while the job waits for Google.
- **Likelihood:** Very low: the save must fall between the job's first read and its write, a few seconds, on the first view of a company without an answer, in a workspace whose plan includes lookups.
- **Recovery:** Type the value again. The lookup is then settled, so it does not happen twice.
- **Cause:** The blank check uses a row read before two web requests, and the UPDATE does not repeat it.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/companies/services/companies-enrichment.service.ts:357`, `apps/backend/src/app/modules/companies/services/companies-enrichment.service.ts:459`, `apps/backend/src/app/modules/companies/controller.ts:104`
- **Repair:** The Google lookup fills website, phone, description and industry only if each field is still blank when the result is saved. Text that a user typed during the lookup stays, also when Google finds nothing.
- **Second check:** The Google lookup fills website, phone, description and industry only when the field is still blank at the moment of saving. Text typed during the lookup stays, also when Google finds nothing.
- **Regression test:** modules/companies/services/companies-enrichment.service.spec.ts (2 tests added)
- **Report:** [01-database-integrity.md](01-database-integrity.md)

### A01-4. A household address edit is stored in separate steps, and a failure of the second step is hidden

- **State:** open.
- **Review:** confirmed (ran finder test).
- **What happens:** The first UPDATE stores the new address and clears the coordinates. A second UPDATE stores slug, address fingerprint and geocoding_status, and then the map lookup is queued. There is no transaction, and an error in the second step is only logged. The household keeps the old fingerprint and status 'success' without coordinates, no lookup is queued, and the user sees a successful save.
- **When:** Two staff members give two apartments the same street number and street at the same moment, so both choose the same slug and households_tenant_slug_unique refuses one. A server stop between the steps has the same result.
- **Correction by the reviewer:** The electoral areas of the old address are cleared before the failing step, so the household also has no riding or ward until it is located again.
- **Likelihood:** Very low: two edits to the same street number and street name must overlap within milliseconds, or the process must stop between the two statements.
- **Recovery:** The fingerprint is corrected by the nightly job. The map position stays missing until the address is edited again, because 'Try again' accepts only status 'failed'.
- **Cause:** One logical change is written in two statements outside a transaction, and the catch block only logs.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/households/services/households.service.ts:260`, `apps/backend/src/app/modules/households/services/households.service.ts:343`, `apps/backend/src/app/modules/households/services/households.service.ts:352`
- **Direction for a repair:** Calculate slug, fingerprint and status first, then do one UPDATE and the queueing in one transaction, with a retry on a slug conflict.
- **Risk or dependency:** The boundary match and the geocode queue call sit between the two writes and must move into or after the transaction.
- **Reproduction:** apps/backend/src/app/modules/persons/services/save-after-merge.audit01.spec.ts, 'A01-4: two households given the same street address at the same moment both get their new fingerprint'
- **Report:** [01-database-integrity.md](01-database-integrity.md)

### A01-5. A bulk tag fails completely when the same tag is being added to one of the people

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** The INSERT leaves out people who already have the tag but has no ON CONFLICT. A row another transaction is saving is not visible, so the insert waits and then fails on the unique index. Nobody in the selection gets the tag.
- **When:** Two users add the same tag to overlapping selections together, or one does it while an import or automation adds the tag.
- **Correction by the reviewer:** The household statement is now reproduced too, not only read.
- **Likelihood:** Low: two writers must add the same tag to an overlapping person or household at the same moment.
- **Recovery:** Run the bulk action again. Nothing is half saved.
- **Cause:** INSERT ... SELECT with NOT EXISTS but without ON CONFLICT DO NOTHING.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/persons/services/person-tags.service.ts:47`, `apps/backend/src/app/modules/households/repositories/map-households-tags.repo.ts:42`
- **Repair:** Adding a tag to many people or households no longer fails when someone else is adding the same tag to one of them. That record is skipped because it already has the tag, and all others get it.
- **Second check:** Adding a tag to many people or households no longer fails when another request is adding the same tag to one of them. That record is skipped and not counted; the others get the tag.
- **Regression test:** modules/tags/tagging-at-the-same-time.spec.ts (new, people and households)
- **Report:** [01-database-integrity.md](01-database-integrity.md)

### A01-6. A tag merge loses the tag of people who are being tagged at that moment

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The merge copies the assignments it can see, deletes them, and deletes the source tag last. An assignment that another transaction wrote but did not commit is not seen. The final delete waits for that transaction, then ON DELETE CASCADE removes the new row. The person ends with neither tag, although the other user was told the tag was added.
- **When:** A tag is merged while an import chunk or a bulk tag with the source tag is being saved.
- **Likelihood:** Very low: a tag must be merged in the short time in which another transaction with that tag is uncommitted.
- **Recovery:** Tag the people again, but nobody is told which people lost the tag.
- **Cause:** mergeTags reads both tag rows without a lock before it copies the assignments.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:518`, `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:591`, `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:642`
- **Repair:** A tag merge now locks both tags before it copies the assignments. It waits for tagging that is still being saved, so those people and households end with the kept tag. If one of the tags was deleted meanwhile, the merge stops with a not-found message.
- **Second check:** Corrected by me. The first repair locked both tags at the start of a merge. Merging a tag while an import was adding it then made the database stop one of the two; a stopped import loses that batch of rows. The merge now locks the removed tag last and moves any assignments saved meanwhile. A row saved between copying and deleting is no longer lost.
- **Regression test:** modules/tags/tagging-at-the-same-time.spec.ts (new)
- **Report:** [01-database-integrity.md](01-database-integrity.md)

### A01-7. Bulk deletes and the merges of households and companies are missing from the activity log

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** Deleting one household is logged, deleting several selected ones is not. The same holds for companies, tasks, tags and lists. Deleting a team is never logged. The merge of two people is logged, the merge of two households or companies is not.
- **When:** Select rows in a list and delete them, or merge two households or companies. Nobody can see later who did it.
- **Correction by the reviewer:** Team delete and bulk task delete are now reproduced too. Bulk delete of companies, tags and lists was read only (crud-router.ts:68 passes no user).
- **Likelihood:** High: every bulk delete of households, companies, tasks, tags or lists, every team delete and every household or company merge.
- **Recovery:** None for past actions; who did it is not stored in the activity log. The data itself is not affected.
- **Cause:** BaseController.deleteMany and deleteTeam do not pass the acting user, so no entry is written; the two merge services never write one.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/base.controller.ts:180`, `apps/backend/src/app/modules/households/controller.ts:113`, `apps/backend/src/app/modules/households/services/household-duplicates.service.ts:23` and 3 more
- **Repair:** Deleting several selected records writes one activity entry with the number of records. This covers people, households, companies, tasks, tags and lists. Deleting a team is logged. Merging two households or two companies is logged on the record that is kept.
- **Second check:** Deleting several households, companies, tasks, tags or lists writes one activity entry with the number of records. The same shared code now also logs bulk deletes of newsletters and automations. Deleting a team is logged. Merging two households or companies is logged on the kept record. Bulk deletes of people were already logged and are not logged twice.
- **Regression test:** lib/delete-and-merge-activity.spec.ts (new)
- **Report:** [01-database-integrity.md](01-database-integrity.md)

### A02-1. One import can get two jobs, and the import can then stop before the last rows

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** At the end of a part of an import, enqueueImportContinuation looks for another job of the same import but leaves its own row out. If its own row was put back in the queue while the part was still running, a second job is queued. Both jobs then work on the same rows. The compare-and-set prevents double rows but makes one job fail. On that job's last attempt the failure hook marks the import failed without looking at the other job. The other job sees the losing one as a rival and does not queue the next part, so the remaining rows have no job. 'Try again' starts the whole file again, and companies, households and tasks are not deduplicated.
- **When:** A deploy or restart during an import of more than 20,000 rows, when the running part ends after its row is put back (15 s after the stop signal) and before the forced exit (25 s). Also a part that runs longer than 15 minutes. Rare: one part of 20,000 people took 28 s locally, and the final loss also needs the losing job to use up its attempts.
- **Correction by the reviewer:** P2 lowered to P3. A second job alone does no harm: the first run to end sees the rival and leaves the rest to it. Loss needs one job to lose the row check on three attempts, 30 and 60 seconds apart, while the other still runs one part and then ends before the last attempt fails. If the loser fails earlier, the other finds no rival and continues the import. The household import does deduplicate.
- **Likelihood:** Second job: rare, a deploy must meet an import over 20,000 rows and the part must end in a 10 second window. Stopped import: extremely rare.
- **Recovery:** 'Try again' imports the whole file again. People and households are deduplicated; companies and tasks get double rows. Deleting the import first avoids that.
- **Cause:** The rival check leaves out the job's own row without checking that this worker still holds it, and importFailureHook ignores other jobs of the import.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/import.handlers.ts:654`, `apps/backend/src/app/jobs/handlers/import.handlers.ts:916`, `apps/backend/src/app/lib/jobs/worker.ts:668` and 1 more
- **Repair:** An import part no longer queues a second job when its own job is already back in the queue. If two jobs still meet, the one that finds its rows saved waits 60 seconds and continues, without using up an attempt. A job that fails for good does not mark the import failed while another job works on it.
- **Second check:** An import part does not queue a second job when its own job is back in the queue. A job that finds its rows already saved waits 60 seconds without using an attempt, and only if the import moved forward. A job that gives up does not mark the import failed while another job works on it.
- **Regression test:** jobs/handlers/import.two-jobs.spec.ts (new); jobs/job-handlers.spec.ts now also checks the worker id
- **Report:** [02-background-jobs.md](02-background-jobs.md)

### A02-2. An export reads "Failed" while the worker is still going to try again

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The handler marks the export failed on every failed attempt, also when two attempts are left. The next attempt sets it back to processing and can complete. The Exports tab reads its list only when it is opened, so it keeps showing 'Failed', and later the user gets an 'Export ready' message for the same export.
- **When:** A short storage or database error during a background export while the user looks at the Exports tab.
- **Likelihood:** Low: a short storage or database error must hit a background export while the user looks at the Exports tab.
- **Recovery:** Open the tab again; the retry normally completes within 30 to 90 seconds and an 'Export Ready' notice is sent.
- **Cause:** The catch block of handleExportCsv writes the final status although the worker decides whether another attempt follows.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/export.handlers.ts:663`, `apps/backend/src/app/jobs/handlers/export.handlers.ts:492`, `apps/backend/src/app/modules/exports/repositories/exports.repo.ts:62`
- **Repair:** An export stays "processing" after a failed attempt while the worker will still try again. It is marked "Failed" only after the last attempt.
- **Second check:** An export stays "processing" while another attempt will follow, and is marked "Failed" only after the last attempt. The hourly check for exports without a job still ends exports whose job was lost.
- **Regression test:** jobs/handlers/export.handlers.failures.spec.ts and export.handlers.filters.spec.ts
- **Report:** [02-background-jobs.md](02-background-jobs.md)

### A02-3. Address lookups that wait on purpose are reported as a stuck queue, and hide a real one for six hours

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The watchdog reports a backlog when the oldest due job of any type has waited over 15 minutes. Address lookups are all due at once and since the recent repair run only while nothing else is due. The operator gets a 'Queue backlog' email although the queue works as intended. The same alert is then held back for six hours, so ordinary work that gets stuck in that time causes no backlog email.
- **When:** An import that adds more than about 6,000 new addresses in a workspace whose plan includes geocoding, or a change to that plan with as many addresses not yet looked up.
- **Correction by the reviewer:** The false alarm partly existed before: a long lookup queue also passed 15 minutes when the queue was first in, first out. What the repair changed is that the wait is now intended and harmless.
- **Likelihood:** Low to moderate: each import that leaves more than about 6,000 new addresses to look up on the plan with geocoding. Affects only the operator, not workspace users.
- **Recovery:** The operator can read the queue directly. Failed jobs are still reported at once, and a stopped worker is found by /healthz/worker.
- **Cause:** The backlog check takes min(run_at) over all due jobs and does not know that lookups now have a lower priority; one suppression key covers both cases.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/ops.handlers.ts:101`, `apps/backend/src/app/jobs/handlers/ops.handlers.ts:149`, `apps/backend/src/app/lib/jobs/job-claim.ts:36` and 1 more
- **Repair:** The queue backlog check no longer counts address lookups, which wait on purpose while other work is due. They no longer cause a backlog email, so they no longer hold back an alert about ordinary work for six hours.
- **Second check:** The queue backlog check no longer counts address lookups, which wait on purpose. Ordinary work that is stuck is still reported, also after lookups were waiting. Only address lookups have this low priority, so no other job type is hidden.
- **Regression test:** jobs/handlers/ops.handlers.backlog.spec.ts (new)
- **Report:** [02-background-jobs.md](02-background-jobs.md)

### A03-2. A cancelled receipt downloads as a valid receipt

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The PDF is drawn once after issue and is not drawn again on cancellation. Staff who download the cancelled receipt get the original PDF without the CANCELLED mark and without the reason. The mark appears only when the receipt was cancelled before its first PDF.
- **When:** Staff or a refund cancel a receipt that already has a PDF, and somebody downloads it from the gift page or the Receipts & statements page.
- **Likelihood:** Every cancelled receipt whose PDF was already drawn, which is nearly all of them. It matters only when somebody downloads or files that PDF.
- **Recovery:** The receipt row shows the correct status and reason. Staff can write the mark on the PDF by hand; the app cannot redraw it.
- **Cause:** The PDF is drawn once and stored. Cancellation changes only the row.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/receipts.handlers.ts:211`, `apps/backend/src/app/jobs/handlers/receipts.handlers.ts:266`, `apps/backend/src/app/lib/pdf/receipt-pdf.ts:57`
- **Repair:** When a receipt is cancelled, replaced or reversed, its PDF is drawn again with the CANCELLED mark as a new file. The donor gets no email about this. The old file stays in storage. A PDF is not stored if the receipt changed while it was being drawn.
- **Second check:** Cancelled receipts get a new PDF with the CANCELLED mark, and nobody is emailed. I corrected a mistake in this repair: the old PDF no longer belonged to a receipt, so the Editor who recorded the gift could list, download and delete it. Receipt PDFs are now closed to everyone except Admins and Owners, whether or not a receipt still points at them.
- **Regression test:** apps/backend/src/app/modules/donations/receipts/receipt-corrections.spec.ts
- **Report:** [03-financial-correctness.md](03-financial-correctness.md)

### A03-3. The year-end run gives no document to a donor without a name

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** Without official receipts, the run skips the donor and counts nothing, so it reads as completed with no failure. With official receipts, it counts one failure ("Person not found") in every run and does not fall back to a giving summary.
- **When:** Staff record a gift for a contact who has only an email address or phone number, then run year-end.
- **Correction by the reviewer:** "Counts nothing" is not complete: the run row shows Donors 1 and Generated 0, so the numbers differ, but no failure and no name is shown. The missing name is a legitimate reason to refuse an official tax receipt; the defect is the missing summary and the missing report.
- **Likelihood:** Low: a contact with no first, middle or last name who has a gift recorded by staff.
- **Recovery:** Add a name to the person and run the year again. The difficulty is finding the donor, because nothing lists them.
- **Cause:** resolveDonor returns no donor when the name is empty, and callers treat that as "nothing to send" or "Person not found".
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/donations/receipts/services/year-end-statements.service.ts:98`, `apps/backend/src/app/modules/donations/receipts/services/receipt-issuance.service.ts:290`, `apps/frontend/src/app/experiences/donations/ui/donation-receipts-page.ts:205`
- **Repair:** A giving summary and an acknowledgement show the email address when the donor has no name. An official receipt without a name is still refused, and that donor gets a summary from the year-end run. Donors with neither name nor email get no document, and the finished run lists them by phone number or gift date.
- **Second check:** Confirmed. I corrected one mistake: the finished run also named donors who already have a document for that year but whose name and email were removed later, and said that no document was made. Those donors are now left out of the message.
- **Regression test:** apps/backend/src/app/modules/donations/receipts/receipt-corrections.spec.ts
- **Report:** [03-financial-correctness.md](03-financial-correctness.md)

### A03-4. A donor with an unpaid monthly gift is told that a new card fixes it, but nothing is charged again

- **State:** repaired.
- **Review:** plausible; the behaviour of the outside provider was not checked (ran finder test).
- **What happens:** For a gift in the state unpaid, the giving page says updating the card usually fixes it. The server only sets the new default card and emails "Your next payment will use the new card." No invoice is reopened or paid, so the monthly gift stays stopped.
- **When:** All Stripe retries fail while the failed-payment setting is "mark as unpaid", and the donor then updates the card on the giving page.
- **Correction by the reviewer:** The same wrong statement is also in persons.repo.ts:524 ("unpaid resumes once the card is updated"), besides stripe-connect.ts:284. pledges.repo.ts:6 says the opposite.
- **Likelihood:** Low. The state exists only when the failed-payment setting is "mark as unpaid". REVIEW4 records "cancel subscription" as Stripe's default, and the repository does not state which setting is used, nor which account's setting applies to connected accounts.
- **Recovery:** The donor cancels the monthly gift and starts a new one, or the organization pays the invoice in the Stripe dashboard. Nobody is told that this is needed.
- **Cause:** The states past_due and unpaid are treated alike in the page text, the email and the card confirmation.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/donor-portal/controller.ts:534`, `apps/backend/src/app/modules/donor-portal/pledge-change-mail.ts:26`, `apps/frontend/src/app/experiences/donations/portal/donor-pledge-card.ts:55` and 1 more
- **Repair:** For a gift with status "unpaid", the giving page and the email after a card change now say that payments have stopped, that a new card does not start them again, and that the donor must cancel and start a new gift. Two wrong code comments are corrected. No payment logic changed.
- **Second check:** Confirmed for the page text and the email. I corrected one contradiction: the giving page said that payments have stopped and still showed a date for the next payment. The date is no longer shown for an unpaid gift.
- **Regression test:** donor-portal/controller.spec.ts ("that a new card does not start the payments of a stopped gift again"); donor-portal-page.spec.ts ("explains a gift that is ...")
- **Report:** [03-financial-correctness.md](03-financial-correctness.md)

### A03-5. The billing page can say "Renews automatically" for a plan that will end

- **State:** repaired.
- **Review:** plausible; the behaviour of the outside provider was not checked (ran finder test).
- **What happens:** The page reads a planned cancellation from cancel_at_period_end only. When Stripe stores it in cancel_at, the page says the plan renews and shows no Resume button, although the workspace moves to Free on that date. Resume and plan change clear only cancel_at_period_end, so the plan can still end after a change.
- **When:** The owner cancels in the Stripe portal opened from "Invoices & payment method", or an operator sets a cancellation date in the Stripe dashboard.
- **Correction by the reviewer:** The project notes say the Stripe portal is to be limited to invoices and payment methods at launch, and the in-app cancellation sets cancel_at_period_end. If the live portal does not allow cancelling, only a date set by an operator in the Stripe dashboard is left.
- **Likelihood:** Low to medium, depending on whether the live portal allows cancellation and on how Stripe stores it for this kind of subscription.
- **Recovery:** The workspace can choose the plan again after it moves to Free. The end-of-subscription event is handled correctly. The portal itself shows the cancellation.
- **Cause:** A planned cancellation is read from one of the two Stripe fields that can hold it.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/billing/controller.ts:101`, `apps/backend/src/app/modules/billing/controller.ts:169`, `apps/backend/src/app/modules/billing/controller.ts:380` and 1 more
- **Repair:** Billing now also shows a planned end that Stripe stores as a date (cancel_at), with that date. "Resume subscription" and a plan change remove whichever of the two kinds of planned end is set.
- **Second check:** Confirmed by reading the code and running the tests, not against real Stripe. Billing shows a planned end stored in either of the two Stripe fields. Resume and a plan change remove the one that is set. No correction needed.
- **Regression test:** apps/backend/src/app/modules/billing/controller.cancel-resume.spec.ts (two new tests)
- **Report:** [03-financial-correctness.md](03-financial-correctness.md)

### A03-6. Tax credit tiers have no effect, although the page says that credits are computed automatically

- **State:** repaired.
- **Review:** confirmed (read code only).
- **What happens:** Administrators can add and save tax credit brackets on the donations settings page, which says "Tax credits are computed automatically based on cumulative donations inside a calendar year." No page, receipt, statement, email or export shows a credit.
- **When:** An administrator enters the tiers and expects the credit on a gift, a receipt or the giving page.
- **Correction by the reviewer:** The text "Donations will not receive any tax credit" in donations-tiers-card.ts:52 makes the same false claim. settings.config.ts:382 also advertises the tiers.
- **Likelihood:** Any administrator who fills in the card. No wrong amount is ever shown or charged.
- **Recovery:** None needed for data. The administrator loses the time spent and may tell donors that a credit is shown.
- **Cause:** The settings card and the calculation were written, but no page or document uses the result.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/settings/donations/parts/donations-tiers-card.html:7`, `apps/backend/src/app/modules/donations/controller.ts:370`, `apps/frontend/src/app/experiences/settings/donations/donations-settings.state.ts:112`
- **Repair:** Removed the sentences in the tax credit tiers card that said credits are calculated automatically, that adding a tier sets up calculations, and that donations will get no credit without tiers. The card and the saved tiers are unchanged.
- **Second check:** Confirmed. The card no longer says that tax credits are calculated. The saved tiers are unchanged. No correction needed.
- **Regression test:** donations-cards.spec.ts ("does not say that tax credits are calculated, because nothing calculates them")
- **Report:** [03-financial-correctness.md](03-financial-correctness.md)

### A04-2. The newsletter editor shows and offers the lists of the wrong campaign

- **State:** repaired.
- **Review:** confirmed, with corrections (own test; ran finder test). The reviewers rated it P2 / P3.
- **What happens:** The editor loads the lists of the selected campaign, not of the newsletter's campaign. Chosen lists show as 'List' and the audience as 0. The picker offers the other campaign's lists and the server accepts them. Only subscribers of the newsletter's campaign are ever emailed, but the audience can be much smaller than intended. The donation page editor loads its lists in the same way (read only).
- **When:** An Admin with campaign A selected opens the notice 'Scheduled newsletter not sent' or an activity entry for a newsletter of campaign B.
- **Correction by the reviewer:** The activity feed links to /newsletters/:id, the detail page, not directly to the editor; one more click is needed. Additional effect: buildPayload stores total_recipients 0 and an audience description that says 'List', and the confirm button uses the same 0 estimate. If the Admin leaves the audience alone, the stored lists are kept and the send reaches the right people.
- **Likelihood:** Low to moderate: needs an Admin, two campaigns, and opening a newsletter of the campaign that is not selected.
- **Recovery:** Select the other campaign, reload the editor and choose the lists again before sending. A send to too few people cannot be taken back, but a second newsletter can follow.
- **Cause:** Pickers in an editor of one record use the selected campaign instead of the record's campaign.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.state.ts:159`, `apps/frontend/src/app/experiences/lists/services/lists-service.ts:59`, `apps/backend/src/app/modules/newsletters/controller.ts:352` and 2 more
- **Repair:** The newsletter editor and the donation page editor now offer the lists of the record's own campaign, not of the selected one. The server refuses to add a list of another campaign to a newsletter, form or donation page. Lists that a record already stores are kept, so old drafts can still be saved.
- **Second check:** The newsletter editor and the donation page editor offer the lists of the record's own campaign. The server refuses to add a list of another campaign to a newsletter, form or donation page. Lists that the record already has are kept. I found nothing to correct.
- **Regression test:** newsletter-other-campaign-lists.spec.ts (new), form-target-list-campaign.spec.ts (new), newsletter-saving.spec.ts (3 tests), fundraising-form.spec.ts (1 test)
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-3. The automation editor says 'Saved choice not found' for valid choices of another campaign

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test). The reviewers rated it P2 / P3.
- **What happens:** Automations are workspace-wide, but the list, form and event pickers load only the selected campaign's records. A valid trigger or step that uses another campaign shows 'Saved choice not found. Choose again.' The automation still runs; a person who follows the message changes a working automation to another campaign's list or form.
- **When:** An Admin opens an automation made while another campaign was selected, or a restricted Editor opens one.
- **Correction by the reviewer:** The event picker is not limited to the selected campaign for an Admin today, because events.getAll ignores the requested campaign (A04-4). For an Admin the false message concerns lists and forms (trigger, 'Campaign date arrives' list, 'Add to list' step). Restricted Editors meet it for events too.
- **Likelihood:** Moderate: any workspace with two campaigns and automations that use lists or forms.
- **Recovery:** The saved automation keeps running unless the person changes the choice. After a wrong change, select the other campaign and choose again; people enrolled meanwhile stay enrolled.
- **Cause:** Workspace-wide records are edited with pickers limited to one campaign, and the page cannot tell 'deleted' from 'not loaded'.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/workflows/ui/workflow-form.ts:215`, `apps/frontend/src/app/experiences/workflows/ui/workflow-form.ts:858`, `apps/frontend/src/app/experiences/workflows/ui/workflow-form.html:178`
- **Repair:** The automation editor loads lists, forms and events of every campaign the user may see. Admins see another campaign's record as "Name — Campaign". Editors read "Not available in your campaign. Ask an administrator.", without names. A chosen event that ended shows "(ended)". A failed request says the choices could not be loaded. "Saved choice not found" remains for deleted records.
- **Second check:** The automation editor loads lists, forms and events of every campaign the user may see. Admins see a record of another campaign with that campaign's name. Editors read that the choice is not available in their campaign, without names. Ended events and failed requests have their own texts. 'Saved choice not found' remains for deleted records.
- **Regression test:** apps/frontend/src/app/experiences/workflows/ui/workflow-form.other-campaign.spec.ts; new cases in forms-service.spec.ts, lists-service.spec.ts and events-frontend-service.spec.ts
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-4. The Events page of an Admin shows the events of every campaign

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The page sends the selected campaign, but the query uses campaignPin(), which ignores the requested campaign. An Admin sees the events of all campaigns together, and the rows do not name a campaign.
- **When:** An Admin in a workspace with two campaigns opens Events.
- **Correction by the reviewer:** Severity lowered to P3: the same defect on the Forms page was rated low in the repair report (item 159), and nothing is lost or sent wrongly.
- **Likelihood:** High for Admins of workspaces with events in two campaigns: every visit to the page.
- **Recovery:** Open an event to work on it; the extra rows are correct records of another campaign.
- **Cause:** The repository uses the by-id limit (campaignPin) where a list needs campaignScope(options).
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/events/repositories/events.repo.ts:39`, `apps/backend/src/app/modules/events/repositories/events.repo.ts:53`, `apps/frontend/src/app/experiences/events/services/events-frontend-service.ts:50`
- **Repair:** The Events page of an Admin now shows only the selected campaign's events. A request that names no campaign still returns every campaign the user may see, and each event now carries its campaign. The automation editor uses that. Editors still get their own campaign only.
- **Second check:** The Events page of an Admin shows only the selected campaign's events, and the total agrees. A request that names no campaign returns every campaign the user may see, each event with its campaign. Editors still get only their own campaign. I found no other page that relied on the old result.
- **Regression test:** apps/backend/src/app/modules/events/selected-campaign.spec.ts; events-frontend-service.spec.ts (two new cases)
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-5. Dashboard counts of an Admin include every campaign, but the pages that they open show one

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test). The reviewers rated it P2 / P3.
- **What happens:** For an Admin the dashboard counts open and unassigned emails, overdue emails, the draft newsletter and turf coverage over all campaigns. Its links open the inbox and the Newsletters page, which show only the selected campaign: '3 unassigned' opens an inbox with one. The unassigned count is reproduced; the other counts were confirmed by reading.
- **When:** An Admin of a workspace with two connected mailboxes opens the dashboard and clicks a count.
- **Correction by the reviewer:** Doors knocked, turfs being knocked and coverage are not mismatches: they link to Canvassing, where an Admin also sees turfs of every campaign (repair report, lines 2358 and 2664). Not named by the finder: 'Signs delivered' counts every campaign but opens the Requests tab, which shows one, beside 'Sign requests ready', which counts one.
- **Likelihood:** Moderate: the draft newsletter clause needs only two campaigns; the email counts need mail in two campaigns.
- **Recovery:** Select the other campaign under Workspace, Campaigns. The dashboard does not say that this is needed.
- **Cause:** Dashboard reads apply only the restriction of the user and not the selected campaign.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/dashboard/controller.ts:198`, `apps/backend/src/app/modules/dashboard/repositories/dashboard.repo.ts:148`, `apps/frontend/src/app/experiences/summary/summary.html:11`
- **Repair:** Open, unassigned and overdue emails, the draft newsletter and delivered signs now count the selected campaign, like the pages they open. Averages, closed counts, resolution rate, donations and canvassing counts still cover all campaigns. An Editor who asks for another campaign is refused. The dashboard help article states this.
- **Second check:** Open, unassigned and overdue emails, the draft newsletter and delivered signs count the selected campaign, like the pages they open. Averages, closed counts, resolution rate, donations and canvassing counts still cover all campaigns. An Editor who names another campaign is refused. Browser tabs of the previous build still work. The help article states the rule.
- **Regression test:** apps/backend/src/app/modules/dashboard/selected-campaign.spec.ts; dashboard/trpc.router.spec.ts; apps/frontend/src/app/experiences/summary/services/dashboard.service.spec.ts; summary.spec.ts
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-7. After an archive, a volunteer of that campaign can take turfs of every other campaign

- **State:** repaired.
- **Review:** confirmed, with corrections (own test; ran finder test). The reviewers rated it P2 / P3.
- **What happens:** When the campaign of the volunteer's join link is archived, the code falls back to all active campaigns. The volunteer is offered the other campaigns' turfs and can claim one, which shows voter names and addresses. By reading, the same applies to a volunteer placed only on turfs of the archived campaign.
- **When:** An Admin archives a campaign while its volunteers may choose their own turfs (setting on for the workspace or the volunteer); a volunteer opens the companion app again.
- **Correction by the reviewer:** Missed contrary evidence: administration.ts:346 says a volunteer without an assignment sees all active campaigns 'unless their join code identifies an active campaign', which literally describes the join-code variant. The owner should decide that variant. The variant of the placed volunteer contradicts the documentation. Letting volunteers choose turfs is the default, not an opt-in setting. Only campaigns that are active and not past their last day are opened.
- **Likelihood:** Low to moderate: needs an archive while another campaign has unretired turfs and the volunteer still has a valid device session.
- **Recovery:** Revoke the volunteer or set 'Only assigned turfs'. Names and addresses already seen cannot be taken back.
- **Cause:** activeTurfsForVolunteer leaves out turfs of archived campaigns, so a placed volunteer is treated as never placed, and the fallback is every active campaign.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/services/companion-turf.service.ts:394`, `apps/backend/src/app/modules/canvassing/services/companion-turf.service.ts:406`
- **Repair:** A volunteer whose only turfs are in an archived campaign is no longer offered turfs of other campaigns and cannot claim one, until staff assign them to a turf in an active campaign. This also covers delivery outings that the archive retired. A volunteer who was never on a turf still sees all active campaigns. The help article says so.
- **Second check:** A volunteer whose only turfs are in archived campaigns is no longer offered, and cannot claim, turfs of other campaigns. I corrected a gap: opening the join link of an active campaign did nothing on a phone already signed in, so the volunteer still saw no turfs. That link now gives them that campaign's turfs only. Help article updated.
- **Regression test:** apps/backend/src/app/modules/canvassing/archived-campaign-volunteers.spec.ts (5 cases)
- **Owner decision, 2026-12-24:** after an archive the volunteers of that campaign lose access. Built that way.
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-9. Mailbox settings do not say which campaign they change

- **State:** repaired.
- **Review:** confirmed (ran finder test). The reviewers rated it P2 / P3.
- **What happens:** The notice 'Reconnect a mailbox' names campaign B and links to settings that act on the selected campaign A without naming it. If A has a mailbox, the page says connected and offers no repair of B. If A has none, it offers to connect one; the Admin then stores B's mailbox under A and imports B's mail into A's inbox. The missing campaign name is reproduced; the wrong connection that follows was confirmed by reading.
- **When:** A mailbox permission of campaign B ends and an Admin with campaign A selected follows the notice.
- **Correction by the reviewer:** The later wrong connection was read in code, not executed. When campaign A has a mailbox, the page shows its address, which is a small hint. The Help Center advises checking the active context first.
- **Likelihood:** Low to moderate: needs two campaigns with mailboxes, an ended permission, and the other campaign selected.
- **Recovery:** Select the right campaign and reconnect; after a wrong connection, disconnect and choose to delete its emails. Until then staff of campaign A can read the last 48 hours of campaign B's mail.
- **Cause:** Links and pages for records of one campaign do not carry or show that campaign.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/settings/google-sync/google-sync-settings.ts:27`, `apps/frontend/src/app/experiences/settings/ms-sync/ms-sync-settings.ts:27`, `apps/backend/src/app/modules/emails/services/mailbox-reconnect.ts:41`
- **Repair:** The reconnect alert and email now link to the mailbox settings of the campaign whose mailbox stopped. Those settings show "Mailbox of the campaign X" when there is more than one campaign. Connect, reconnect, sync and disconnect act on that mailbox, not on that of the selected campaign. Help text updated.
- **Second check:** The reconnect alert and email link to the settings of the campaign whose mailbox stopped. The settings name that campaign when there is more than one, and connect, sync and disconnect act on it. I read the sign-in return code of both providers: the campaign stays in the address after sign-in. I found nothing to correct.
- **Regression test:** mailbox-campaign.spec.ts (new), settings-page.spec.ts, google-oauth.service.spec.ts, mailbox-reconnect.spec.ts, mailbox-polling.spec.ts
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-6. After an archive, the archived campaign's newsletter becomes the 'ready to send' card

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Archiving returns scheduled newsletters to draft with the edit time set to now. The dashboard card takes the draft edited last and does not leave out archived campaigns, so it offers a newsletter that cannot be sent in place of the current draft.
- **When:** An Admin archives a campaign that has a scheduled newsletter, then opens the dashboard.
- **Correction by the reviewer:** A draft that already belonged to an archived campaign could be shown before the recent repair too; the repair made it happen directly after an archive.
- **Likelihood:** Low: an archive with a scheduled newsletter, until another draft is edited.
- **Recovery:** Editing any other draft replaces the card. Nothing is sent.
- **Cause:** The dashboard draft query ignores the campaign and its status.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/dashboard/repositories/dashboard.repo.ts:174`, `apps/backend/src/app/lib/scheduled-newsletters.ts:26`
- **Repair:** The draft newsletter card leaves out newsletters of archived campaigns, because they cannot be sent. This also holds while the archived campaign is selected.
- **Second check:** The draft newsletter card leaves out newsletters of archived campaigns, because they cannot be sent. This also holds while the archived campaign is selected, and for a browser tab of the previous build that names no campaign.
- **Regression test:** apps/backend/src/app/modules/dashboard/selected-campaign.spec.ts (two archive cases and one control)
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-8. The volunteer join link of an archived campaign still takes sign-ups

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The link and QR code stay active. A visitor gets a verification code by email or text, a person can be created and an approval request reaches staff for a finished campaign. Forms, event pages and donation pages of that campaign are closed.
- **When:** Somebody scans an old poster after the campaign was archived.
- **Correction by the reviewer:** The expected behaviour is not stated anywhere in the product. Codes without a campaign are not affected.
- **Likelihood:** Low: an old poster or link of an archived campaign must be used.
- **Recovery:** Staff turn off the link and decline the request; approval is still needed before any door is shown.
- **Cause:** Archiving a campaign does not affect its volunteer join codes or volunteers.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/companion-access/services/companion-access-lookups.service.ts:70`, `apps/backend/src/app/modules/companion-access/services/join.service.ts:93`
- **Repair:** The join link of an archived campaign takes no new sign-ups. The page and the server say the campaign is closed and to ask for a new link; no person, code or request is created. Approved volunteers can still sign in. The link puts nobody on a turf of the archived campaign. After unarchiving, it takes sign-ups again. Help articles are updated.
- **Second check:** The join link of an archived campaign takes no new sign-ups. The page and the server say that the campaign is closed and to ask for a new link. No person, code or request is created. Approved volunteers can still sign in. The link puts nobody on a turf of the archived campaign. After unarchiving it takes sign-ups again.
- **Regression test:** apps/backend/src/app/modules/companion-access/archived-campaign-link.spec.ts (7 cases); apps/companion/src/app/gate/companion-gate.spec.ts
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-10. Mail from one campaign counts as the first response of another

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The sent mail compared with waiting emails has no campaign condition. When the election campaign writes to a person, that person's unanswered office email leaves the overdue list. The average response time also counts it as answered (confirmed by reading).
- **When:** A person writes to the office; election campaign staff later send that person any one-to-one email.
- **Likelihood:** Low: the same person must write to one campaign and later receive one-to-one mail from another.
- **Recovery:** The email stays open and visible in the inbox; only the overdue list and the averages are wrong.
- **Cause:** The queries for sent mail have no campaign condition.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/dashboard/repositories/dashboard.repo.ts:76`, `apps/backend/src/app/modules/dashboard/dashboard-stats.service.ts:135`
- **Repair:** Only mail sent by the same campaign counts as the first response to an email. This applies to the overdue list and to the average response time.
- **Second check:** Only mail sent by the same campaign counts as the first response to an email, in the overdue list and in the average response time. In this worktree a reply is stored under the campaign of the email it answers, so an Admin's reply is still counted when another campaign is selected.
- **Regression test:** apps/backend/src/app/modules/dashboard/selected-campaign.spec.ts (overdue list and response count, both directions)
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-11. An Admin cannot use a list name that only another campaign uses

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Creation is refused with 'A list with this name already exists.' although the Lists page does not show that list. An Editor of the same campaign may create it, and renaming to the name is allowed.
- **When:** An Admin selects the election campaign and creates a list whose name the office already uses.
- **Likelihood:** Low to moderate in workspaces with more than one campaign and common list names.
- **Recovery:** Choose another name, or create the list and then rename it.
- **Cause:** The friendly name check is wider than the database rule for Admins.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/lists/services/lists.service.ts:295`
- **Repair:** The name check for a new list now looks only at the campaign the list will belong to, as the database rule does. An Admin can use a name that only another campaign uses. The same name in the same campaign is still refused. The extra name parameter that turf cutting passed is removed.
- **Second check:** The name check for a new list looks only at the campaign the list will belong to, as the database rule does. An Admin can use a name that only another campaign uses. The same name in the same campaign is still refused. The two other places that create lists (turf cutting and newsletter clicks) still work.
- **Regression test:** apps/backend/src/app/modules/lists/list-names-per-campaign.spec.ts (3 cases)
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-12. Pages opened directly ask for campaign data before the campaign is known

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** After a reload the Issues page asks for the 'Top riding' column without a campaign, so the server chooses a map that can belong to another campaign while the heading uses the selected campaign's word. On person and household pages the seat area badge is missing (confirmed by reading).
- **When:** Reload the page or open it from a bookmark.
- **Correction by the reviewer:** On person and household pages the badge is missing only when the campaign answer arrives after the record answer, so not on every reload. The Issues column is wrong only when the workspace has more than one usable map and the server's own choice differs from the campaign's map.
- **Likelihood:** Issues page: most reloads send no campaign, but the result is wrong only with several maps. Record pages: occasional.
- **Recovery:** Open the page again from another page of the app.
- **Cause:** The selected campaign is read before it has loaded.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/tags/ui/issues-admin.ts:65`, `apps/frontend/src/app/experiences/tags/ui/issues-admin.ts:101`, `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:327` and 2 more
- **Repair:** The issues page, the household page and the person page now wait until the selected campaign is known before they ask the server. Before, a page opened directly could ask without a campaign. If the campaign cannot be read, the issues page loads without one, as before.
- **Second check:** The issues page, the household page and the person page wait until the selected campaign is known before they ask the server. The household and person pages had no test for this, so I added one for each.
- **Regression test:** issues-admin.spec.ts (new). The household and person page changes have no new test of their own; their existing specs pass.
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-13. A link to a form of another campaign says that the form no longer exists

- **State:** repaired.
- **Review:** confirmed (read code only).
- **What happens:** The page looks for the form among the selected campaign's forms, opens the first one instead and says 'That form no longer exists. Showing your forms instead.' The form exists and can be public.
- **When:** An Admin follows an activity entry about a form of another campaign.
- **Correction by the reviewer:** The same happens with a bookmark or a link sent by a colleague, not only from the activity feed.
- **Likelihood:** Low: an Admin of a workspace with several campaigns follows a link to a form of a campaign that is not selected.
- **Recovery:** Select the other campaign and open Forms again. No data is changed, but the message is false.
- **Cause:** 'Not in the selected campaign' is treated as 'deleted'.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/forms/ui/forms-page.ts:420`, `apps/frontend/src/app/experiences/activity/ui/activity-feed.ts:590`
- **Repair:** When a link opens a form of another campaign, the page now says: "That form belongs to the campaign “X”. Select that campaign to open it." If the form was deleted, the page says that it no longer exists.
- **Second check:** A link to a form of another campaign now names that campaign and says to select it. A deleted form is still reported as no longer existing. If the form cannot be read, the page says that it could not open it. I found nothing to correct.
- **Regression test:** forms-page.spec.ts (2 tests)
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A04-14. After a new campaign assignment, an open app refuses everything until it is reloaded

- **State:** partly repaired.
- **Review:** confirmed, with corrections (read code only).
- **What happens:** The app loads the campaign once. After an Admin moves an Editor or archives the Editor's campaign, the open app keeps sending the old campaign and each such request is refused with 'You can only work in your assigned campaign.' The message does not say that a reload solves it, and a form being filled in cannot be saved.
- **When:** An Admin changes an Editor's campaign, or archives it, while the Editor works.
- **Correction by the reviewer:** The title says too much: only requests that name the campaign are refused (lists, forms, newsletters, inbox, canvassing, standing). Requests without a campaign, such as reading a person or a task, still work.
- **Likelihood:** Rare: an assignment must change while the member has the app open.
- **Recovery:** Reload the page. Text that was typed and not saved must be copied first.
- **Cause:** The campaign context in the browser is not loaded again after the server changes it.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/services/campaign-context.service.ts:158`, `apps/backend/src/trpc.ts:385`
- **Repair:** Only the message changed. When an Admin moves a user to another campaign, the refusal now reads: "You can only work in your assigned campaign. If an Admin has changed your campaign, reload the page." The app still does not switch to the new campaign by itself.
- **Second check:** Only the message changed. When an Admin moves a user to another campaign, the refusal says to reload the page. The app still does not switch by itself. The two messages for sending an email and saving a draft in the inbox do not mention a reload; I left them.
- **Regression test:** No new test for the wording; the existing src/trpc specs and campaign-restriction.spec.ts pass.
- **Still open:** An automatic switch changes the campaign while pages are open. It first needs a rule for unsaved text that belongs to the old campaign.
- **Report:** [04-tenant-campaign-context.md](04-tenant-campaign-context.md)

### A05-5. Webhooks keep receiving people after the workspace loses the API

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** Requests with the key are refused on a plan without the API, but webhooks are still called. Switching off the Zap does not remove its webhook, because the unsubscribe request is refused too.
- **When:** A workspace with an active Zap goes down to the Free plan. A suspended workspace has the same gap, read in the code only.
- **Correction by the reviewer:** The suspended workspace is now reproduced, not only read.
- **Likelihood:** Low to moderate: any workspace that used Zapier and moved to Free. The usual effect is that the customer keeps a paid feature; unwanted data flow arises only if they expected it to stop.
- **Recovery:** The receiving Zap answering 410 or failing for several days removes the webhook. Upgrading again allows unsubscribing.
- **Cause:** The API gate is applied to inbound keys only, not to outgoing webhooks.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/zapier/zapier.service.ts:66`, `apps/backend/src/app/modules/zapier/zapier.service.ts:175`, `apps/backend/src/app/lib/validate-api-key.ts:46` and 1 more
- **Repair:** No new webhook deliveries are queued while the workspace is suspended or its plan has no API. The webhooks are kept and are called again for later events once access returns. Switching off a Zap now removes its webhook in that state too. Deliveries queued before the loss are still sent. The help article is updated.
- **Second check:** No correction needed. New webhook deliveries all go through one function, and it now checks plan and suspension. Only the request that removes a webhook accepts the key of a workspace without the API. An unknown key is still refused.
- **Regression test:** zapier-webhooks-need-api.spec.ts (new, 7 tests)
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-6. A notification for the automation owner is counted as delivered when the owner is deactivated

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The Notify team step refuses a chosen user who is no longer active. For the default choice 'Automation owner' it uses the creator of the automation without that check. The notification goes to an account nobody can open, and the run says Success.
- **When:** The staff member who made the automation leaves and is deactivated. The recipe 'Re-engage quiet supporters' uses this default.
- **Likelihood:** Low: needs the creator of an automation to be deactivated while a step still uses the default choice. It then happens for every person at that step.
- **Recovery:** Edit the step and choose another person. Earlier notifications stay in the deactivated account; the run history shows nothing wrong.
- **Cause:** The active-user check covers the chosen user only.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:1387`, `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:1405`, `apps/frontend/src/app/experiences/workflows/models/automation-recipes.ts:159`
- **Repair:** The Notify team step now checks that the automation owner is still an active user, as it already did for a chosen person. If not, the step fails, no notification is written, and the run history says to choose someone else. The help article says this.
- **Second check:** No correction needed. The chosen person and the automation owner now go through the same check for an active user of the same workspace. The step fails with a text that says what to do.
- **Regression test:** workflows.handlers.step-failure.spec.ts: deactivated owner, and active owner as control
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-7. "Supporter goes quiet" ignores opens and clicks of automation emails

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The scan looks at newsletter opens and clicks. Those of automation emails are stored on workflow_runs, which the scan does not read. A supporter who clicked an email of a welcome series yesterday can be treated as quiet and get the win-back email.
- **When:** A subscriber of more than 90 days who has opened no newsletter in that time clicks an automation email, and the daily scan runs.
- **Correction by the reviewer:** The same gap applies to the win-back series itself: a click on one of its emails does not count as activity, so the person can be enrolled again after two windows.
- **Likelihood:** Low: needs a subscriber of longer than the window with no newsletter activity but recent automation activity. More likely in workspaces that mail mostly through automations.
- **Recovery:** One unneeded marketing email to an engaged subscriber. The sequence can be cancelled for that person.
- **Cause:** Engagement is stored in two places and the scan reads one.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:586`, `apps/backend/src/app/modules/newsletters/routes/newsletters-webhook.route.ts:238`, `apps/frontend/src/app/experiences/workflows/models/automations.model.ts:89`
- **Repair:** 'Supporter goes quiet' now leaves out people who opened or clicked an automation email inside the chosen number of days. Automation runs are kept for 90 days, so with a longer setting only the last 90 days of those opens and clicks count. The help article says this.
- **Second check:** No correction needed. People who opened or clicked an automation email inside the chosen number of days are left out. The opens and clicks are read once per automation and daily scan. After a merge they belong to the remaining person. Only the first open and the first click of each email are stored, so opening an old email again does not count.
- **Regression test:** workflows.handlers.lapsed.spec.ts: clicked, opened, opened before the window, not opened
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-8. The person_updated webhook is not sent when a person is changed outside the person page and the API

- **State:** open.
- **Review:** confirmed (ran finder test).
- **What happens:** Only PersonsService.updatePerson announces a change. A merge that gives the kept person a mobile number sends only person_deleted for the other person. A volunteer who saves a phone or email at the door, and a public form that fills an empty name or mobile, announce nothing. The connected system keeps old data.
- **When:** Staff merge two duplicates while a Zap copies changed people to another system.
- **Correction by the reviewer:** Only the merge is executed; the door and the public form are confirmed by reading.
- **Likelihood:** Moderate for workspaces that copy changed people elsewhere by webhook, since merges and form submissions are ordinary. Few workspaces do this.
- **Recovery:** The next ordinary edit of the person sends the full record. Until then the other system holds old data and nobody is told.
- **Cause:** Only one of several write paths announces an update.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/persons/services/person-duplicates.service.ts:65`, `apps/backend/src/app/modules/canvassing/services/companion-side-effects.service.ts:333`, `apps/backend/src/app/modules/canvassing/services/companion-side-effects.service.ts:602` and 2 more
- **Direction for a repair:** Announce the change in these paths when a stored value changed, or state the limit in the Help Center and the Zapier app.
- **Risk or dependency:** Announce inside the caller's transaction, and only when a value changed, or a Zap that writes back can start itself again. Stating the limit in the Help Center is a small alternative.
- **Reproduction:** apps/backend/src/app/modules/persons/services/merge-person-updated.audit05.spec.ts, 'is sent when a merge gives the kept person a mobile number'
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-9. Two API requests that add the same new person at once: one answers 500 and its data is lost

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** /persons/upsert searches for the address and then adds the person. Two requests can both find nothing. The unique index refuses the second one and the route answers 500 'Failed to upsert person'. The fields of that request are not stored.
- **When:** Two Zaps start on the same event and both create or update the same new person.
- **Correction by the reviewer:** The loss is in pplCRM only: the sender receives an error and still has the data, so a repeat succeeds.
- **Likelihood:** Very low: two requests for one new address within milliseconds. The finder could not produce it without forced timing.
- **Recovery:** Repeat the request or replay the Zap run; it then updates the person.
- **Cause:** Search followed by insert without handling the unique conflict.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/zapier/zapier-inbound.route.ts:161`, `apps/backend/src/app/modules/zapier/zapier-inbound.route.ts:181`
- **Repair:** When two requests add the same new person at once, the one that comes second now updates the person the other request created. It answers 200 and its fields are stored. Before, it answered 500.
- **Second check:** No correction needed. If another request has just added the same email address, the person is read again and updated, and the answer is 200. Other errors still answer 500. A person deleted in the meantime gives 404.
- **Regression test:** zapier-inbound-upsert-together.route.spec.ts (new, 2 tests)
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-10. A short database fault makes an import or bulk trigger lose a person for good

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The jobs behind 'Person created', 'Tag added' and 'List joined' log a failed person and end as completed. The worker does not run them again, and the person never enters the automation.
- **When:** A CSV import, or tagging many people at once, during a lock timeout or a lost connection.
- **Correction by the reviewer:** The test makes the controller method fail, not the database. By reading, a real enrollment error reaches the same catch.
- **Likelihood:** Low: needs a short database fault while one of these jobs handles a person. A full loss of the connection usually fails the whole job, which is then retried.
- **Recovery:** None visible to staff; only a server log line. There is no enroll button in the app, so for a tag the tag must be removed and added again.
- **Cause:** Per-person errors are swallowed; the reason for that ended when enrollments got trigger_key.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/triggers.handlers.ts:46`, `apps/backend/src/app/jobs/handlers/triggers.handlers.ts:78`, `apps/backend/src/app/jobs/handlers/lists.handlers.ts:36`
- **Repair:** The jobs behind 'Person created', 'Tag added' and 'List joined' still try every person. If one fails, the job now fails at the end and the worker runs it again. The existing key stops a second start for people who were already enrolled.
- **Second check:** No correction needed. All three jobs try everyone and then fail if one person failed, so the worker runs them again. Refusals, such as a paused automation or a deleted person, do not fail the job. The key stops a second enrollment by the same job.
- **Regression test:** triggers.handlers.rerun.spec.ts: one test for each of the three jobs, with a failing enrollment and a second run
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-11. The billing trigger promises "a subscription change", which never starts it

- **State:** repaired.
- **Review:** confirmed (read code only).
- **What happens:** The card says 'Runs on a Stripe webhook: a payment, a failure, a subscription change.' Only invoice.paid and invoice.payment_failed emit payment.event. A change or the end of a subscription starts nothing.
- **When:** A user builds an automation on this card for a plan change or a cancellation.
- **Correction by the reviewer:** The card misleads in a second way: these are invoices for the workspace's own pplCRM subscription, not supporters' payments, and the person enrolled is the workspace's staff alert recipient, only if a person record has the same email address. The card does not say this.
- **Likelihood:** Low: few workspaces automate on their own pplCRM bill. Whoever picks the card for a subscription change gets nothing.
- **Recovery:** The owner still gets the separate billing emails. No data is lost.
- **Cause:** The text of the card describes more than the code does.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/workflows/models/automations.model.ts:61`, `apps/backend/src/app/modules/billing/services/billing-webhook.service.ts:466`, `apps/backend/src/app/modules/billing/services/billing-webhook.service.ts:558`
- **Repair:** Text only. The billing card now says that it runs when an invoice for your own pplCRM plan is paid or its payment fails, and that it enrolls the contact with the workspace owner's email address. The help article says the same and no longer lists 'a subscription change' as a trigger.
- **Second check:** No correction needed. I compared the new card text and help text with the billing code: only a paid invoice and a failed payment start the automation, and the contact with the workspace owner's email address is enrolled.
- **Regression test:** No new test for the text. The help article checks pass.
- **Report:** [05-domain-events.md](05-domain-events.md)

### A05-12. A donation form starts its automations before the donor has paid

- **State:** no defect. Not a defect: The order is as described: writeSubmission commits form, tag, list and person events before startDonationCheckout. But the trigger is named 'Form submitted' and its card says it runs 'when a public form comes in', which has happened. The donation page editor says tags are applied 'to all submissions'. 'Donation recorded' exists for paid gifts and waits. The Help Center promises only that the page's own confirmation and team alert wait for payment, which is true. The repair report (line 2392) lists this as an owner decision.
- **Review:** behaves as intended (read code only).
- **What happens:** The form writes the submission and announces 'Form submitted', the tags, the lists and the new person. The checkout is created after that. A donor who leaves the payment page still gets the emails of these automations.
- **When:** A visitor submits a donation form and closes the payment page.
- **Correction by the reviewer:** The strongest point for a change is not the trigger but the editor label 'Add donors to Lists': people who never paid are also added to that list, and 'List joined' then runs for them. That is an open product decision, not a contradiction in the code.
- **Likelihood:** Ordinary: every abandoned payment page of a workspace that has such automations.
- **Recovery:** Use the 'Donation recorded' trigger, or remove the person from the list or automation.
- **Cause:** Submission effects and payment effects are separate by design; only the page's own emails were moved behind the payment.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:275`, `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:293`, `apps/backend/src/app/modules/web-forms/services/public-submission.writes.ts:350`
- **Report:** [05-domain-events.md](05-domain-events.md)

### A06-4. Pictures inside an email stay missing after the email leaves Spam

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** For a message stored in Spam the picture addresses stay cid:. Choosing Not spam, or a Gmail label change followed by a sync, only changes the folder, so the pictures cannot load. The file is not listed as an attachment either, because the body refers to it. The page promises that the email comes back with everything available.
- **When:** A real email with a picture inside is stored in Spam, and staff mark it Not spam, or it leaves Spam in Gmail and is synced again.
- **Likelihood:** Low: only messages with embedded pictures that were first stored in Spam.
- **Recovery:** Open the message in Gmail or Outlook. The text and ordinary attachments are available.
- **Cause:** The rewrite of picture addresses is stored once at first sync and depends on the folder at that moment.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/emails/services/email-ingester.service.ts:765`, `apps/backend/src/app/modules/emails/services/email-ingester.service.ts:604`, `apps/backend/src/app/modules/emails/services/inline-image-urls.ts:14` and 1 more
- **Repair:** Pictures inside an email body are now linked when the email is opened, so an email moved out of Spam shows them. Gmail pictures without a file name are also recognised. Pictures in Spam stay blocked.
- **Second check:** Pictures are linked when the email is opened, after it left Spam. I corrected a security mistake in this repair: the linking ran after cleaning and accepted a single quote, so a sender could add a script attribute to the picture. Only the double quotes written by the cleaning now count.
- **Regression test:** emails/services/inline-images.spec.ts
- **Report:** [06-communications.md](06-communications.md)

### A06-5. A picture inside a Gmail message is lost when its part has no file name

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Only parts with a file name are kept. A picture that has a Content-ID but no name is not stored, not listed and not shown.
- **When:** An email arrives in a connected Gmail mailbox from a program that does not name its inline pictures.
- **Correction by the reviewer:** The condition is not limited to pictures: any part with an attachmentId and no filename is dropped, and nothing is listed.
- **Likelihood:** Low; not measured. Common mail programs usually name inline pictures.
- **Recovery:** Open the message in Gmail. pplCRM gives no sign that a part is missing.
- **Cause:** The filename is required to recognise an attachment part.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/google-sync/google-sync.service.ts:496`
- **Repair:** Pictures that arrive in an email without a file name or without a marked placement are now stored and shown in the body. They get a name from their type.
- **Second check:** Read and confirmed. Gmail parts without a file name are stored with a name made from their type. I also changed how pictures are matched to the body: it is now read once for all attachments, not once per attachment.
- **Regression test:** emails/services/inline-images.spec.ts, google-sync.service.spec.ts
- **Report:** [06-communications.md](06-communications.md)

### A06-7. A newsletter with a large file can never be sent, and nothing names the file as the reason

- **State:** repaired.
- **Review:** plausible; the behaviour of the outside provider was not checked (own test).
- **What happens:** A newsletter file may have any size within the storage quota. Files of about 22 MB together pass SendGrid's 30 MB message limit after base64. SendGrid would refuse every attempt and the newsletter becomes paused. The notice only says to resume or contact support, and attachments cannot be changed on the page of a paused newsletter.
- **When:** A user attaches a 30 MB PDF to a draft newsletter and sends it.
- **Correction by the reviewer:** 'Nobody is skipped' holds only for a clear refusal such as 413. If SendGrid closes the connection during the upload, or the request times out, the result counts as unknown and the batch is skipped on retry.
- **Likelihood:** Low: files of more than about 22 MB together on a newsletter.
- **Recovery:** Delete the file in Storage settings and resume, or duplicate the newsletter. The notice does not say that the file is the reason.
- **Cause:** No limit on the total size of newsletter files.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/newsletters/ui/newsletter-detail.ts:695`, `apps/frontend/src/app/experiences/newsletters/ui/newsletter-detail.ts:150`, `apps/backend/src/app/modules/files/controller.ts:105` and 1 more
- **Repair:** The files of one newsletter may have up to 20 MB together, which leaves room under SendGrid's documented 30 MB per message. A larger set is refused when a file is attached and again before sending, naming each file and size. A resend also counts the original's files. The Help Center states the limit.
- **Second check:** Read and confirmed, no correction. The files of one newsletter may have 20 MB together. This is checked when a file is attached, when sending starts and in the send job, including the original's files for a resend. SendGrid's 30 MB limit comes from its documentation and was not tested.
- **Regression test:** newsletters/newsletter-files.spec.ts, jobs/handlers/newsletter.handlers.files.spec.ts, newsletter-detail.spec.ts, libs/common newsletter-files.spec.ts
- **Report:** [06-communications.md](06-communications.md)

### A06-8. Unsubscribes that arrive after the retention period are not added to the newsletter's total

- **State:** open.
- **Review:** confirmed, with corrections (own test).
- **What happens:** For a newsletter older than 15 days the total is the larger of the stored number and the events that are left. After the daily job has folded and deleted the first events, new unsubscribes only show once there are more of them than the stored total. Bounces and spam complaints follow the same rule. Opens and clicks are counted correctly.
- **When:** Somebody unsubscribes from a newsletter whose first events were already deleted by the daily job.
- **Correction by the reviewer:** The finding says the report figure is too low; that is wrong for the report page. The low stored number appears only in the unsubscribe rate of the 'previous sends' comparison and in the newsletter export. The stored bounce number has the same limit (list page average); the report page counts bounces from events and folded rows.
- **Likelihood:** Low: needs an unsubscribe 15 to 90 days or more after sending; the difference is a few people.
- **Recovery:** None needed for consent, which is applied. The report page shows the right number.
- **Cause:** The stored totals for unsubscribes and bounces are a maximum of two partial counts, not a count over events and folded rows together.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/newsletters/services/newsletter-statistics.ts:85`, `apps/backend/src/app/modules/newsletters/services/newsletter-statistics.ts:109`
- **Direction for a repair:** Count unsubscribes over the events and the folded rows, as for clicks. The folded mark is also set by spam complaints, so tell the two apart.
- **Risk or dependency:** has_unsubscribed on folded rows is also set by spam complaints; the two must be told apart first.
- **Why it stays open:** P3 that needs a new column and a migration: the kept rows mark a complaint and an unsubscribe in the same column. The report page already shows the right number; only the comparison with earlier sends and the export are too low.
- **Reproduction:** apps/backend/src/app/modules/newsletters/services/late-unsubscribe-count.audit06.spec.ts: 'a late unsubscribe is added to the unsubscribes'
- **Report:** [06-communications.md](06-communications.md)

### A07-3. An inbox email with more than 10 attachments can never be sent, and nothing says why

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The server accepts at most 10 files in one request. The composer accepts any number and only knows the size limit. The answer is 413 with a general text, and the composer shows "Could not send the email. Please try again." Trying again always fails. The message stays open, so nothing is lost.
- **When:** A staff member attaches 11 small photos to a reply and presses Send.
- **Likelihood:** Low: more than 10 files on one inbox email is uncommon.
- **Recovery:** The composer stays open. Sending fewer files, a ZIP file or two emails works, but the user has to guess that.
- **Cause:** The global multipart limit of 10 files is not known to the composer or translated by the route.
- **Code (in `6cc9539ea`):** `apps/backend/src/fastify.server.ts:106`, `apps/backend/src/app/modules/emails/routes/emails-api.route.ts:784`, `apps/frontend/src/app/experiences/emails/ui/email-compose/email-compose.ts:446` and 1 more
- **Repair:** One email can carry up to 10 attachments. The composer now refuses extra files at once and names them. The server says how many are allowed and what to do, instead of a general refusal. The Help Center states the limit.
- **Second check:** Read and confirmed, no correction. The composer keeps the first 10 files and names the refused ones. The server uses the same number and says what to do.
- **Regression test:** emails/routes/many-attachments.spec.ts, email-compose.spec.ts, libs/common emails.spec.ts
- **Report:** [07-api-contracts.md](07-api-contracts.md)

### A07-4. The composer hides the server's reason when a send is refused as invalid

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** A BadRequestError thrown in the send route is answered in the JSend "fail" shape, but the client shows the text of the "error" shape only. With more than 100 addresses in one field, the sentence naming the field and the limit is replaced by "Could not send the email. Please try again."
- **When:** A staff member pastes 101 addresses in Bcc and presses Send.
- **Likelihood:** Low: more than 100 addresses in one field. The other thrown refusals in this route are not reached by ordinary use.
- **Recovery:** The text stays in the composer; splitting the recipients works, but the user is not told so.
- **Cause:** getUserErrorMessage does not handle JSendFail.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/emails/routes/emails-api.route.ts:182`, `apps/backend/src/app/plugins/jsend-error-handler.plugin.ts:47`, `apps/frontend/src/app/services/api/user-message.ts:151` and 2 more
- **Repair:** When the server refuses to send an email or save a draft, the composer now shows the server's reason instead of a general error text.
- **Second check:** Read and confirmed, no correction. The composer shows the server's reason for a refused send or draft. The change is only in the email service, so other pages show the same texts as before.
- **Regression test:** frontend emails/services/send-refusal.spec.ts
- **Report:** [07-api-contracts.md](07-api-contracts.md)

### A07-5. The donation page editor calls the description an internal note, but donors can read it

- **State:** repaired.
- **Review:** confirmed (own test; ran finder test). The reviewers rated it P2 / P3.
- **What happens:** The empty Description field shows "Internal note about this donation page...". The stored text is printed under the title of the public page /d/:slug, so a staff member who believes the field publishes a private remark.
- **When:** A staff member creates a donation page, types a remark for colleagues in Description and publishes it.
- **Correction by the reviewer:** The public print was only read by the finder; it is now reproduced. The preview card has the subtitle "Real-time preview of the donation page layout", which makes the mistake easier to notice.
- **Likelihood:** Low to moderate: it needs a staff member who trusts the hint and overlooks the preview.
- **Recovery:** Edit the description. What visitors already read cannot be taken back.
- **Cause:** Wrong placeholder text.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.html:152`, `apps/backend/src/app/modules/web-forms/routes/web-forms-public.route.ts:608`, `apps/backend/src/app/modules/web-forms/routes/web-forms-public.route.ts:999`
- **Repair:** The description field of a donation page now says "Donors see this text on the donation page" instead of "Internal note about this donation page".
- **Second check:** Confirmed. The empty description field says that donors see the text on the donation page. No correction needed.
- **Regression test:** fundraising-form.description.spec.ts
- **Report:** [07-api-contracts.md](07-api-contracts.md)

### A07-6. Volunteers on one wifi address can reach the canvassing request limit

- **State:** repaired.
- **Review:** confirmed, with corrections (executed snippet).
- **What happens:** The canvassing routes allow 120 requests a minute for one address. An open phone sends about two a minute (refresh and location), plus those for opening the turf and sending results. About 50 to 60 phones on one address use the whole limit; the rest get 429, their turf opens late and results wait on the phone.
- **When:** A launch where about 60 volunteers open their turf on the venue's wifi.
- **Correction by the reviewer:** The finding says that the rest of the phones get 429. In fact, above 60 phones at two requests a minute ALL phones on that address are refused, because recordHit counts refused requests too. It lasts until the total falls below the limit. The spec simulates only the limiter, not real phones with their retry pauses.
- **Likelihood:** Rare: about 60 phones with the turf open on one shared address at once. Phones on mobile data or with the screen off do not count.
- **Recovery:** It ends when volunteers leave the wifi. Results wait on the phone and are sent later.
- **Cause:** A per-address limit was used where a per-device one is meant, and refused calls count toward it.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/routes/canvass-public.route.ts:32`, `apps/backend/src/app/modules/companion-access/routes/companion-public.route.ts:38`, `apps/companion/src/app/canvass/canvass-list.ts:37` and 1 more
- **Repair:** Canvassing requests are now limited per phone (120 a minute, counted after its session is checked) and per address (600 a minute, before it was 120). Refused requests are no longer counted, so with too many phones on one address only the excess is refused. A phone over its limit does not affect other phones.
- **Second check:** The canvassing limits are correct; each request counts once per phone. I also repaired the volunteer sign-in routes (companion-public.route.ts): refused requests no longer count, so above 300 requests a minute from one address only the excess is refused. The maximum number of answers per address is unchanged. Code guessing has separate limits per link and per volunteer, which I did not change.
- **Regression test:** canvass-public.route.session.spec.ts (one phone over the limit, one address over the limit, recovery after a minute); canvass-public.route.spec.ts; rate-limiter.spec.ts (70 phones simulated)
- **Report:** [07-api-contracts.md](07-api-contracts.md)

### A07-7. A donation page description over 500 characters is refused without a reason

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** Saving says "Check the highlighted fields before saving.", but the description is not highlighted and shows no error, while name and redirect address do. The user is not told which field or limit is meant.
- **When:** A staff member pastes a 600-character description and presses Save.
- **Correction by the reviewer:** The redirect address only gets a red border; its error text is not shown either. The name is the only one of the three that shows its reason.
- **Likelihood:** Low: descriptions over 500 characters.
- **Recovery:** Shorten the description after guessing the cause. The typed text stays on the page.
- **Cause:** The field does not show its validation errors.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.html:148`, `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.ts:336`, `libs/common/src/lib/schemas/web-forms.schema.ts:72`
- **Repair:** When the description is too long or the address for after the payment is not valid, the donation page form now marks the field and shows what is wrong below it.
- **Second check:** Confirmed. The description and the address for after the payment show their error below the field, and the description is marked. No correction needed.
- **Regression test:** fundraising-form.description.spec.ts
- **Report:** [07-api-contracts.md](07-api-contracts.md)

### A08-1. The documented rollback of the backend leaves the newer web and volunteer apps on an API that misreads them

- **State:** repaired.
- **Review:** confirmed (executed snippet).
- **What happens:** The checklist describes going back to an earlier backend image and says an earlier build normally runs on the newer schema. It does not say that the CRM app, the public forms site and the volunteer app stay on the newer version, because they are published separately. The older backend removes input fields it does not know, without an error. With the backend of 0e8397e0e: (1) 'Export selected' exports the whole list when the server makes the file, because selectedIds is dropped; (2) a door survey of a resident recorded as 65 or older sets that answer to no, because the app leaves senior out when it was not touched and the older backend reads that as no; (3) deleting an email for good and reading a donor's gift totals fail with an input error.
- **When:** An operator follows the written rollback step with an image from before commit 0db6efbdb. Then a staff member exports ticked rows from several pages, or a volunteer saves a survey. An ordinary release is not affected, because the backend is published first.
- **Correction by the reviewer:** This is a gap in the operator's written procedure, not a fault in a normal release. I did not run the finder's old canvassing test; I read the old service and ran the old schema.
- **Likelihood:** Very low: only when an operator goes back to a backend image from before commit 0db6efbdb while the newer apps stay published.
- **Recovery:** Publish the matching apps or go forward again. An export can be repeated. A cleared "65 or older" answer must be entered again, and nothing lists the affected people.
- **Cause:** The rollback instruction covers the backend only, although the CRM app, forms site and volunteer app are published separately and call the same API.
- **Code (in `6cc9539ea`):** `deploy/PROD-CHECKLIST.md:341`, `apps/frontend/src/app/shared/components/datagrid/controllers/bulk-actions.controller.ts:247`, `apps/companion/src/app/canvass/canvass-survey.ts:574` and 2 more
- **Repair:** The production checklist now says to put the public forms Worker, the volunteer Worker and the CRM app back to the same release first, then the backend, and explains why. Documentation only. The Cloudflare rollback steps are marked as not yet tried on production.
- **Second check:** Reviewed, no correction needed. The checklist gives the right order: web apps first, then the backend. The names of the two Workers match their configuration files. Documentation only. The Cloudflare rollback steps are marked as not yet tried on production.
- **Regression test:** None (documentation)
- **Report:** [08-deployment-compatibility.md](08-deployment-compatibility.md)

### A08-2. A push straight to main can carry a migration name that stops the release

- **State:** repaired.
- **Review:** confirmed, with corrections (executed snippet).
- **What happens:** The migration name check runs only for pull requests. The newest migration is dated 2026-12-24, later than the day of the audit (2026-12-23). A new migration with today's date therefore sorts before one that production has run. All other checks pass, because they start from an empty database. The migrate job then stops, and no release goes out until the file is renamed. Nothing in the database changes and the running version stays.
- **When:** A developer adds a migration named 2026-12-23-... and pushes to main without a pull request.
- **Correction by the reviewer:** Already recorded as an accepted limit in the repair report, and the header of check-migration-names.mjs tells the developer to run it by hand before a push straight to main. A developer whose local database has run all migrations also sees the refusal locally.
- **Likelihood:** Low, but higher than usual for the next day, because the newest migration is dated one day ahead.
- **Recovery:** Easy: rename the file and push again. The database and the running version do not change.
- **Cause:** The name check needs a target branch and was connected to pull requests only.
- **Code (in `6cc9539ea`):** `.github/workflows/verify.yml:60`, `apps/backend/src/app/_migrations/2026-12-24-drop-unused-search-indexes.ts:1`
- **Repair:** The migration name check also runs on pushes to main and compares with the commit before the push. If that commit is unknown it uses the previous commit. The check now accepts a later name for a migration that reached main out of order. Without that, the push that corrects the name would also have been refused.
- **Second check:** The check on a push to main is correct. I corrected a mistake in the first repair: it accepted the removal of any migration that came to main out of order. Two such migrations exist in this repository. Now it accepts this only when a new migration has exactly the same content under another name. Otherwise it refuses and says what to do.
- **Regression test:** check-migration-names.spec.ts runs the real shell text of the verify.yml step for a push, an unknown previous commit, a pull request and another branch. Not run on GitHub.
- **Report:** [08-deployment-compatibility.md](08-deployment-compatibility.md)

### A09-4. Delete on the edit page of a person, household, company or list with typed changes asks to save the deleted record

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The record is deleted, then the page asks 'Your changes to Acme (name) are not saved yet.' 'Keep editing' leaves the user on the edit page of a deleted record; 'Save changes' sends an update for a record that no longer exists.
- **When:** Change a field on the edit page, press Delete, confirm.
- **Correction by the reviewer:** 'Save changes' for the deleted company or person is, through A01-2, reported as saved although nothing is stored.
- **Likelihood:** Low: needs typed, unsaved changes and then Delete on the same edit page.
- **Recovery:** Choose 'Discard changes'. Nothing is lost.
- **Cause:** The form reset that item 204 added to users and teams was not added to these four delete methods.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/companies/ui/company-form.ts:259`, `apps/frontend/src/app/experiences/lists/ui/list-form.ts:769`, `apps/frontend/src/app/experiences/persons/ui/person-form.ts:400` and 1 more
- **Repair:** After a successful delete on the edit page of a person, household, company or list, the form is reset before the page changes. The user is no longer asked to save changes to a record that no longer exists.
- **Second check:** No correction was needed. After a successful delete on the edit page of a person, household, company or list, the form is reset before the page changes, so nothing asks to save the deleted record. The event, shift, user, donation page, automation and team forms already did this.
- **Regression test:** apps/frontend/src/app/routing/saving-an-edit-form.spec.ts (new), 'asks nothing about changes to a deleted one', for seven forms.
- **Report:** [09-angular-state.md](09-angular-state.md)

### A09-5. The edit page of a list shows the 'New list' form when the campaigns cannot be read

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** loadOnInit waits for the campaigns before it sets isNew and the id. If that request fails, the page stays an empty form for a new list, without 'Try again'; by reading, saving it would create a second list. The same form is visible while the request runs.
- **When:** Open or reload /lists/7/edit while the campaigns request fails once.
- **Correction by the reviewer:** A second list with the same name in the same campaign is refused by the unique index uq_lists_tenant_campaign_name; only a differently named list could be created.
- **Likelihood:** Very low: a direct opening or reload of a list edit address while the campaigns request fails.
- **Recovery:** Reload the page. The app-wide error message is shown for the failed request.
- **Cause:** The page mode depends on an unrelated request that has no failure handling.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/lists/ui/list-form.ts:400`, `apps/frontend/src/app/services/campaign-context.service.ts:158`
- **Repair:** The edit page of a list now sets its mode and list id before it reads anything. It shows loading while the campaigns are read, and opens the stored list even when that request fails. The form for a new list no longer appears at the address of an existing one.
- **Second check:** I corrected this repair. The page still waited for the campaigns before it read the list, and meanwhile showed an empty form without a loading sign; a typed name would have been overwritten. The edit form does not use the campaigns, so it now reads the list at once. A new list still reads the campaigns, and a failure there is handled.
- **Regression test:** apps/frontend/src/app/experiences/lists/ui/list-form.campaigns-unread.spec.ts (new)
- **Report:** [09-angular-state.md](09-angular-state.md)

### A09-6. 'Undo change' of an email change drops other unsaved profile fields

- **State:** no defect. Not a defect: The fixture uses a state the product does not produce. An own email change stores role 'viewer' until it is confirmed (profile.service.ts:408), and profile-page.ts:79-82 disables email, first name, last name and mobile for a viewer. With role 'viewer' in the finder's fixture both name boxes are disabled, so nothing can be typed before 'Undo change'. The notice also says that no changes can be made until verified.
- **Review:** refuted (own test).
- **What happens:** After the undo the page reads the profile again and puts all stored values into the form. A typed, unsaved name or mobile number disappears without a message.
- **When:** With an email change waiting for confirmation, change the last name, then press 'Undo change'.
- **Correction by the reviewer:** The spec sets role 'admin' together with previous_email. My test: apps/frontend/src/app/experiences/profile/profile-page.reviewV08.spec.ts (2 pass).
- **Likelihood:** Practically none. The only remaining path: an Admin gives the person another role while the email change is still waiting.
- **Recovery:** Type the name again.
- **Cause:** load() refills the whole form, but the form is closed in that state.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/profile/profile-page.ts:247`, `apps/frontend/src/app/experiences/profile/profile-page.ts:406`
- **Report:** [09-angular-state.md](09-angular-state.md)

### A09-7. Several pages say 'nothing here yet' after their first request failed

- **State:** open.
- **Review:** confirmed (ran finder test).
- **What happens:** After an error message that disappears, the page keeps stating 'No automations yet', 'No teams yet', 'No tags yet', 'No API keys yet', 'No passkeys registered' or '0 Bytes of 0 Bytes used', mostly with a button to create the first one, and without 'Try again'.
- **When:** Open the page while its request fails once.
- **Correction by the reviewer:** Same class of defect as A15-4, on other pages; repair them together. REVIEW5 Tier 3 already names the class ('Failure states rendering as confident empty states'), with other places.
- **Likelihood:** Low: one failed first request on the page.
- **Recovery:** Reload or reopen the page. An error message appears briefly. No data is changed.
- **Cause:** Failed and empty answers share one state.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/workflows/ui/workflows-grid.ts:70`, `apps/frontend/src/app/experiences/teams/ui/teams-grid.ts:44`, `apps/frontend/src/app/experiences/tags/ui/tags-admin.html:48` and 6 more
- **Direction for a repair:** Keep 'failed' apart from 'empty' and offer 'Try again', as the pledges page does.
- **Risk or dependency:** Many small places; a shared failed state in the page loader would cover most list pages.
- **Reproduction:** apps/frontend/src/app/experiences/settings/failed-read-looks-empty.audit09.spec.ts (6 tests fail, 1 control passes)
- **Report:** [09-angular-state.md](09-angular-state.md)

### A10-3. Companies: bulk "Add tag" reports success and does nothing

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** The button is shown on every page with selection. For companies the service method returns at once without a request, and the page says that the tag was added to N companies. Companies cannot have tags.
- **When:** Tick companies, press Add tag, type a name, press Add.
- **Correction by the reviewer:** Severity P3. Companies is the only page affected: the other full grids with selection are People and Households, which do save tags; events, shifts, lists and donations have selection turned off.
- **Likelihood:** Low: only a user who tries to tag companies.
- **Recovery:** Nothing to repair; the user notices that no tag appears and uses the notes or a list.
- **Cause:** Placeholder service methods that report success for an unsupported action.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/shared/components/datagrid/ui/datagrid-bulk-bar.html:27`, `apps/frontend/src/app/shared/components/datagrid/controllers/tag-cell.controller.ts:39`, `apps/frontend/src/app/experiences/companies/services/companies-service.ts:18` and 1 more
- **Repair:** The Companies page no longer shows Add tag for ticked companies. A new grid setting, disableBulkTag, hides the button; People and Households keep it. The help article names the two pages that have it. The unused tag methods in the companies service stay, because the shared base class requires them and an existing test covers them.
- **Second check:** The Companies page no longer offers Add tag for ticked companies. I checked every page that uses this grid: only People, Households and Companies show the bar for ticked rows, and the first two save tags. No correction was needed.
- **Regression test:** datagrid.filters-and-bulk-bar.spec.ts, companies-grid.spec.ts
- **Report:** [10-datagrid.md](10-datagrid.md)

### A10-4. A search with no match says that no records exist

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The page shows the empty-workspace text with a button to add the first record instead of 'No results match your filters' with 'Clear all filters'. The check leaves out the search text, the list filter and the narrow-type filter.
- **When:** On People, search for a name that does not exist.
- **Correction by the reviewer:** The narrow-type part cannot be reached now: no page passes narrowTypeOptions.
- **Likelihood:** Common: every search with no match on a grid page.
- **Recovery:** Easy: the chip 'Search: ...' is shown above the rows and can be removed.
- **Cause:** The narrower of two filter checks is used for both messages.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/shared/components/datagrid/datagrid.ts:249`, `apps/frontend/src/app/shared/components/datagrid/datagrid.ts:266`, `apps/frontend/src/app/shared/components/datagrid/datagrid.html:641` and 1 more
- **Repair:** A search or list filter without a match now shows "No results match your filters" with the button "Clear all filters", instead of the text for an empty workspace with the button to add a first record.
- **Second check:** A search or list filter without a match now shows "No results match your filters" with "Clear all filters". I extended the test: it now requires that text and checks that the button removes the search and brings the rows back. A second test checks that a page without records still shows the text for an empty page.
- **Regression test:** datagrid.filters-and-bulk-bar.spec.ts
- **Report:** [10-datagrid.md](10-datagrid.md)

### A10-5. Sorting by "In your seat" and by "Receipt" shows an arrow but sorts nothing

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** The grid makes every column sortable, and the server ignores a sort it does not know, so rows stay in default order under a sort arrow. A code comment says that 'In your seat' is there to sort own doors to the top.
- **When:** Show the column 'In your seat' on Households or People and press its heading; or press 'Receipt' on Donations.
- **Correction by the reviewer:** Receipt does not stay in the default order: any sort term switches off 'newest first' (donations.repo.ts:380), so rows are ordered by entry number and back-dated gifts lose their date order.
- **Likelihood:** Low for 'In your seat' (hidden column, needs a boundary map); moderate for Receipt (shown by default).
- **Recovery:** Receipt: use the receipt status filter. 'In your seat': sort or filter by the area column.
- **Cause:** The grid makes every column with a field sortable; the server drops unknown sorts silently.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/persons/repositories/persons-grid-query.repo.ts:139`, `apps/backend/src/app/modules/households/repositories/households-grid-query.repo.ts:131`, `apps/frontend/src/app/experiences/persons/ui/persons-grid.ts:199` and 4 more
- **Repair:** "In your seat" now sorts on People and Households, also for record order; the campaign's own areas come first. The Receipt heading on Donations is plain text without a sort, and a saved sort on it is dropped. If a request still asks for that sort, gifts stay newest first. The help article says that Receipt only filters.
- **Second check:** "In your seat" sorts on People and Households, also for record order, with the campaign's own areas first. The Receipt heading on Donations offers no sort, and a saved sort on it is dropped. An older page that still asks for that sort gets the newest gifts first. No correction was needed.
- **Regression test:** grid-filter-combinations.spec.ts, donations-sort.spec.ts (new), donations-grid.spec.ts, grid-store.service.spec.ts, datagrid.filters-and-bulk-bar.spec.ts
- **Report:** [10-datagrid.md](10-datagrid.md)

### A10-6. Donations: the Date filter compares UTC text and offers operators that never match

- **State:** open.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** The filter compares the database text of the time. A gift made in Toronto on July 31 at 9:30 pm is shown as July 31 but is not found by 'contains 2026-07'. 'Equals' and 'ends with' a date are offered and can never match. The date as shown in the column ('Jul 31, 2026') finds nothing.
- **When:** On Donations, filter the Date column.
- **Correction by the reviewer:** 'Equals' with a wildcard does match: my test with '2026-07-31*' passes. The evening error depends on the production database session being UTC, which was not checked.
- **Likelihood:** Moderate for 'equals' or a date typed as shown; low for the evening boundary.
- **Recovery:** Type 'contains 2026-07-31', or sort by date. The page does not explain the format.
- **Cause:** A timestamp column is declared as a text filter.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/donations/repositories/donations.repo.ts:61`, `libs/common/src/lib/grid-filter-fields.ts:172`, `apps/frontend/src/app/experiences/donations/ui/donations-grid.ts:249`
- **Direction for a repair:** Give the column a date filter (on, before, after) that uses the workspace time zone.
- **Risk or dependency:** Needs a date filter kind with day limits in the workspace zone; coordinate with the donation time-zone findings.
- **Reproduction:** apps/backend/src/app/modules/donations/repositories/donations-date-filter.audit10.spec.ts, '"contains 2026-07" finds a gift made in Toronto on the evening of July 31' and '"equals 2026-07-31", which the menu offers, finds the gift made at noon'
- **Report:** [10-datagrid.md](10-datagrid.md)

### A10-7. Merge of two rows ticked on different pages asks about "Record #1"

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** For a row that is not on the current page the grid holds only the id, so the question which record to keep shows 'Record #1' instead of the name. A merge cannot be reversed.
- **When:** Tick a person on page 1, go to page 2, tick another, press Merge.
- **Likelihood:** Occasional: duplicates that sort onto different pages.
- **Recovery:** Cancel, then search so that both rows are on one page, or use the duplicates page. The other record's name is shown, so the unnamed one can be deduced.
- **Cause:** Off-page selections hold ids only, and confirmMerge does not read the missing record.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/shared/components/datagrid/controllers/bulk-actions.controller.ts:45`, `apps/frontend/src/app/shared/components/datagrid/controllers/bulk-actions.controller.ts:78`
- **Repair:** When a ticked row is on another page, Merge first reads that record, so the question which record to keep shows both names. If the record cannot be read, an error message appears and nothing is merged.
- **Second check:** Merge reads a ticked record of another page before it asks which one to keep, so both names appear. If the record cannot be read, an error message appears and nothing is merged. No correction was needed.
- **Regression test:** datagrid.filters-and-bulk-bar.spec.ts
- **Report:** [10-datagrid.md](10-datagrid.md)

### A10-8. List form: the household preview has an empty "People" column

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** The column reads people_count, but the server sends persons_count, so it is always empty. The 'Address' heading of the same table sends a sort on 'address', which the server ignores.
- **When:** Create or edit a list of households and look at the preview.
- **Correction by the reviewer:** The cell shows a dash, not an empty cell.
- **Likelihood:** Every time someone builds a household list and looks at the preview.
- **Recovery:** The count sentence above the preview is right; the number of people is on the Households page.
- **Cause:** Wrong field name in the column definition.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/lists/ui/list-form.ts:184`, `apps/frontend/src/app/experiences/lists/ui/list-form.ts:170`, `apps/backend/src/app/modules/households/repositories/households-grid-query.repo.ts:468`
- **Repair:** The household preview in the list form now shows the number of people in each household. Pressing its Address heading now sends the column name that the server sorts by.
- **Second check:** The household preview in the list form shows the number of people, and its Address heading sends the column name that the server sorts by. No correction was needed.
- **Regression test:** apps/frontend/src/app/experiences/lists/ui/list-form.household-preview.spec.ts (new)
- **Report:** [10-datagrid.md](10-datagrid.md)

### A10-9. The unfiltered export of all households has one extra, empty row

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Sign-up creates one empty household for people without an address. The Households page and its count leave it out, but the export of all rows without a filter includes it. With any filter or search the file is right.
- **When:** On Households with more rows than one page and no filter, press Export and choose all rows.
- **Likelihood:** Every full, unfiltered Households export of a workspace with more households than the page size.
- **Recovery:** Delete the one row without an address from the file.
- **Cause:** The unfiltered export path repeats page conditions by hand, and households were not added.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/export.handlers.ts:130`, `apps/backend/src/app/jobs/handlers/export.handlers.ts:428`, `apps/backend/src/app/modules/households/repositories/households-grid-query.repo.ts:285`
- **Repair:** The export of all households without a filter now leaves out the empty household that every workspace has for people without an address. The file has as many rows as the page counts.
- **Second check:** The export of all households without a filter leaves out the empty household that every workspace has, so the file has as many rows as the page counts. No correction was needed.
- **Regression test:** apps/backend/src/app/jobs/handlers/export.handlers.households.spec.ts (new)
- **Report:** [10-datagrid.md](10-datagrid.md)

### A11-1. Clearing "Nobody home" also removes the household survey recorded before it

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test; own test).
- **What happens:** The server treats a clearing as taking back every result without a named resident recorded earlier for that door on that turf, including a household survey by the same or another volunteer. The door returns to "not yet", the survey note leaves the turf page, and the conversation and support answer leave the turf totals and the field report. The rows stay in the database. The phone follows a different rule: it keeps the household survey until the next refresh.
- **When:** In a household with several residents a volunteer taps "Supporter" on the list row (records a household survey) or saves a "This household" survey. Later somebody taps "Nobody home" on that door by mistake and taps it again to clear it.
- **Correction by the reviewer:** Undo in the companion app sends the same clearing operation for an outcome that has already synced, so it is a second route. The comment describes the wide rule as deliberate, but its claim that it matches the phone is false.
- **Likelihood:** Low: a few doors in a campaign.
- **Recovery:** Record the survey again, if somebody notices. No staff screen restores it.
- **Cause:** A clearing takes back all earlier door results and not only the one it was tapped for.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/lib/standing-knock.ts:42`, `apps/backend/src/app/modules/canvassing/repositories/turf-knocks.repo.ts:169`, `apps/backend/src/app/modules/canvassing/repositories/turf-knocks.repo.ts:391` and 5 more
- **Repair:** Clearing a door outcome now takes back only door outcomes (nobody home, refused, delivered and so on), never a survey. This holds in turf status, totals, field report, dashboard, last visit, smart lists, household merge and the phone. The phone also keeps showing the household survey after a later 'Nobody home'.
- **Second check:** Clearing a door outcome no longer removes a household survey, for staff or on the phone. I corrected a side effect: the phone also restored the old "do not contact" tick, so saving again brought back a mark that staff had removed. After a later door result, freshly loaded phone data shows the survey without that tick.
- **Regression test:** companion-door-answers.spec.ts ('a door result taken back after a household survey'); merge-household-field-results.spec.ts ('a household survey recorded before the undone result stays'); canvass-derive.spec.ts ('a household survey and a door outcome recorded after it')
- **Report:** [11-companion-offline.md](11-companion-offline.md)

### A11-2. Results waiting on a phone for a merged household or person are refused and can never be saved

- **State:** open.
- **Review:** confirmed (ran finder test). The reviewers rated it P2 / P3.
- **What happens:** A merge moves results the server already has to the surviving record, but a result still on a phone carries the removed id. The server refuses it ("That household is not part of this turf." or "That person is not at this door.") although the surviving record is on the same turf or at the same door. No link from the removed id to the surviving id is kept, so "Try again" is refused each time. The survey, contact details, do-not-contact wish or sign request never reaches the CRM. The held list shows name, address and reason but not the answers, so nobody can type them in.
- **When:** A volunteer works without signal, or loaded the turf before the merge, while staff merge duplicate households or people of that turf.
- **Likelihood:** Low. Staff must merge a household or person of a turf while a phone holds an unsent result for the removed record: offline work, or a survey opened before the merge.
- **Recovery:** The phone lists name, address and reason. The volunteer can record it again at the surviving door, but only from memory, because the answers are not shown.
- **Cause:** Merges delete the source record without storing which record replaced it. The results service checks the incoming household and person ids literally.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/services/companion-results.service.ts:192`, `apps/backend/src/app/modules/canvassing/services/companion-results.service.ts:592`, `apps/backend/src/app/modules/households/repositories/households-merge.repo.ts:364` and 1 more
- **Direction for a repair:** Store the surviving id at a merge, for at least the 60 days for which results are accepted, and resolve ids of incoming results through it before the two checks.
- **Risk or dependency:** Needs a migration for a small table of replaced ids, followed through chains of merges and removed with the workspace. The household check runs against doorIds before the operation is applied, so ids must be resolved before that.
- **Reproduction:** apps/backend/src/app/modules/canvassing/door-results.audit11.spec.ts > a result recorded before the record was merged in the office > is saved at the surviving household; is saved for the surviving person
- **Report:** [11-companion-offline.md](11-companion-offline.md)

### A11-3. Correcting a sent survey counts as a second door and a second conversation, and the wrong answer still counts

- **State:** open.
- **Review:** confirmed, with corrections (own test).
- **What happens:** A sent survey cannot be taken back; the way to correct it is to open it again, which stores a second conversation. The field report counts rows, so one resident visited once is reported as two doors and two conversations, one supporter and one non-supporter. The person's current support level is right.
- **When:** A volunteer closes a survey, notices a wrong answer, opens the survey again and corrects it.
- **Correction by the reviewer:** The trigger is wider than a correction. My test of a quick tap followed by details for the same person gives 2 doors, 2 conversations and 2 supporters. The 'doors' part does not depend on repeated surveys: two different residents surveyed once each at one address also count as 2 doors (see missed).
- **Likelihood:** Common, higher than the finding says. Tapping 'Supporter' on the row and then opening the same person to add a note also stores two conversations.
- **Recovery:** None in the report: a sent survey cannot be removed. The person's own support level is right.
- **Cause:** The field report uses COUNT(*) of result rows as 'doors', and counts conversations and support answers per row, with no rule for one resident surveyed twice in one visit.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/repositories/turf-knocks.repo.ts:584`, `apps/companion/src/app/canvass/canvass-store.ts:761`
- **Direction for a repair:** Let a survey opened from a survey of the same visit say which one it replaces, and leave the replaced row out of counts; or count one result for each resident, volunteer and day.
- **Risk or dependency:** The rule must keep two real visits on different days as two. Doors, conversations, support, team, day, hour and mode figures and the CSV must use the same rule.
- **Reproduction:** apps/backend/src/app/modules/canvassing/door-results.audit11.spec.ts > a survey corrected after it was sent > counts once in the field report, with the corrected answer
- **Report:** [11-companion-offline.md](11-companion-offline.md)

### A11-4. The progress of a delivery outing is wrong after staff change a request

- **State:** open.
- **Review:** confirmed, with corrections (own test).
- **What happens:** Staff pages derive progress only from results recorded on the turf. (a) When staff mark a request delivered, the phone shows the door as served and offers nothing to record, but the CRM counts it as not visited, so the outing never reads "Complete". (b) When staff set a delivered request back to "Approved", the phone shows the door as owed, but the CRM counts it as visited and the outing as complete, so staff see no work left.
- **When:** Staff use the yard sign control on the household or person page, which offers every status, for a request that is out with an outing.
- **Correction by the reviewer:** There is a third trigger besides staff changes. A canvasser who delivers the sign on an ordinary canvass turf also closes the outing's request. The Help Center describes this. My test shows the outing still at 0 attempted, 'assigned'.
- **Likelihood:** Moderate for workspaces with delivery outings: staff mark a request delivered, or a canvasser of another turf hands over the sign. Direction (b), back to approved, is rare.
- **Recovery:** The Requests tab shows the right state, and staff can retire the outing by hand. The status is only displayed; I found nothing that depends on it.
- **Cause:** Turf progress is derived only from turf_knocks, while the state of an outing lives on delivery_requests. Deliveries recorded outside the outing write no result row for it.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/services/turf-reads.service.ts:95`, `apps/backend/src/app/modules/canvassing/repositories/turf-knocks.repo.ts:169`, `apps/backend/src/app/modules/canvassing/services/turf-lookups.service.ts:215` and 2 more
- **Direction for a repair:** For turfs of mode "delivery", count a door as visited from the state of the requests the outing carries (delivered, or a stored reason for a missed delivery), as the phone does.
- **Risk or dependency:** Change getProgressByTenant and getTurfDetail together. Keep last_activity_at and conversation counts based on result rows.
- **Reproduction:** apps/backend/src/app/modules/canvassing/door-results.audit11.spec.ts > progress of a delivery outing > is complete when staff recorded the last delivery; is not complete when staff put a delivered request back to approved
- **Report:** [11-companion-offline.md](11-companion-offline.md)

### A12-4. The Help Center states the opposite of the residence rule for a second allowed country

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The article says that allowing Canada and Ontario alongside the United Kingdom accepts every UK donor. The server refuses every UK donor with "Donor must reside in one of the allowed provinces/states: ON."
- **When:** An administrator follows the article and allows Canada, Ontario and the United Kingdom; a UK donor gives.
- **Correction by the reviewer:** The server behaviour is deliberate, so the test's asserted result is not the required one. The defect is the article text. REVIEW6 already recorded the rule and noted that this combination cannot be expressed.
- **Likelihood:** Low: only workspaces that allow two or more countries and name regions for only some of them.
- **Recovery:** Remove the regions, or allow the regions only. Accepting "Ontario plus the whole United Kingdom" is not possible with the present settings.
- **Cause:** The rule was changed three days after the article was written, and the article was not updated.
- **Code (in `6cc9539ea`):** `libs/common/src/lib/help/articles/engagement.ts:91`, `apps/backend/src/app/modules/donations/services/donations.service.ts:451`
- **Repair:** The help article now states the server's rule: as soon as one province, state or region is selected, only donors from a selected one are accepted, whichever country they are from. The residency settings show the same rule. The rule itself did not change.
- **Second check:** Confirmed. The help article and the settings card state the rule that the server applies. The rule itself did not change. No correction needed.
- **Regression test:** Text only. The help content specs pass.
- **Report:** [12-public-forms.md](12-public-forms.md)

### A12-5. After a move to the Free plan a published form still opens, then refuses the visitor with a message for staff

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** The form page opens as usual. After filling it in, the visitor reads "Forms requires the Grassroots plan or higher. Upgrade on the Billing page to unlock it." and the answers are not saved. The code of the donation page has the same gap.
- **When:** A workspace with published forms moves to Free or its subscription ends; a visitor submits a form.
- **Correction by the reviewer:** The donation page variant is now reproduced, not only read. The refusal and the fact that the visitor sees a message are deliberate according to the comment at step 4 of submitFormPublic. The defect is that the page opens and that the text is addressed to staff.
- **Likelihood:** Low: only workspaces that move to Free with published forms.
- **Recovery:** The visitor's answers are not stored. Staff can upgrade or archive the form.
- **Cause:** The plan is checked on submission only, not when the public page is read.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:223`, `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:687`, `apps/backend/src/app/lib/plan-gate.ts:31`
- **Repair:** After a downgrade to the Free plan, public forms and donation pages show visitors that the form is closed, both when opened and when submitted. Submissions through the Zapier key still get the plan message. The help article is corrected.
- **Second check:** Confirmed. On the Free plan, public forms and donation pages say that they are closed, when opened and when submitted. Demo workspaces stay open. A submission with the workspace's own key still gets the plan message. Public event sign-up has no plan check, so it does not have this defect. No correction needed.
- **Regression test:** apps/backend/src/app/modules/web-forms/downgraded-form.spec.ts
- **Report:** [12-public-forms.md](12-public-forms.md)

### A12-6. A confirmation link tells someone who unsubscribed to sign up again, but signing up again does nothing

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** With double opt-in, a person who confirmed and later unsubscribed opens the old link and reads "To receive these emails, sign up again." They submit the form again and see the thank-you page, but no confirmation link is sent and they stay unsubscribed. Nobody is told.
- **When:** The old confirmation link is opened within its seven days, after an unsubscribe, and the person follows the advice.
- **Correction by the reviewer:** The protection itself is intended; the wrong part is the advice and the silent thank-you page. For the other cases that reach this message, such as an address that no contact has any more, signing up again does work.
- **Likelihood:** Rare: double opt-in on, then an unsubscribe, then the old link opened within seven days.
- **Recovery:** Staff can subscribe the person again on the profile, if the person contacts them.
- **Cause:** One message serves cases that need different advice.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:613`, `apps/backend/src/app/modules/web-forms/services/public-submission.writes.ts:212`
- **Repair:** The message for a confirmation link that no longer matches now tells people who unsubscribed to contact the organization that sent the link. Everyone else is told to sign up again.
- **Second check:** Confirmed. The message tells people who unsubscribed to contact the organization, and everyone else to sign up again. Consent rules did not change. No correction needed.
- **Regression test:** public-submission.service.spec.ts (expected text updated; all its confirmation cases check it)
- **Report:** [12-public-forms.md](12-public-forms.md)

### A12-7. The check-in time stays when a wrong check-in is changed to No show or Cancelled

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The attendee list and the person's Events tab show a check-in time for someone marked No show or Cancelled, and the attendee CSV shows it for No show.
- **When:** Staff press Check in for the wrong person, then choose No show in the status list.
- **Likelihood:** Low to moderate: a wrong check-in corrected through the status list.
- **Recovery:** Choose Registered first, then No show. Attendance counts use the status and are right.
- **Cause:** The time is cleared for one target status instead of for every status except attended.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/events/controller.ts:634`
- **Repair:** When staff change an event registration from "attended" to another status, such as no-show or cancelled, the check-in time is now removed.
- **Second check:** Confirmed. The check-in time is removed when the status changes to anything other than attended, and stays when only another field, such as notes, is changed. No correction needed.
- **Regression test:** apps/backend/src/app/modules/events/check-in-time.spec.ts
- **Report:** [12-public-forms.md](12-public-forms.md)

### A13-4. People waiting in a paused automation use up the runs that serve every workspace

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** Each due person of a paused automation is read, locked and moved ten minutes ahead one by one, in the shared run of 500. After ten minutes all are due again, for as long as the automation is paused. Other workspaces wait until a run reaches them. The same happens each hour for a workspace whose plan does not include automations.
- **When:** A member pauses an automation in which many people wait, and their waiting time ends.
- **Correction by the reviewer:** The spec's demand that the other workspace be served in the same run is stricter than any stated requirement; the real harm is repeated load and, at very large numbers, delay. Moving people ahead is intended (code comment). 'About 100,000 people keep the job busy all the time' is an estimate that was not measured.
- **Likelihood:** Low. Tens of thousands of people must be due in one paused automation before others notice. With 500 people the delay is one extra run.
- **Recovery:** Automatic: full runs are queued again at once, so other workspaces are served seconds later. It ends when the automation is switched on again.
- **Cause:** The shared selection of due people does not look at the automation's status, and moves paused people ahead one at a time by only ten minutes.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:289`, `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:201`, `apps/backend/src/app/jobs/handlers/workflows.handlers.ts:240` and 2 more
- **Repair:** People waiting in a paused automation are no longer read or moved by the shared run. They stay due and continue in the first runs after the automation is switched on. For a workspace whose plan has no automations, all due people are postponed by one hour together and use up no further runs.
- **Second check:** No correction needed. People in paused automations are left out of the shared run and stay due. People in a workspace without automations in its plan are postponed together. With 100,000 waiting people in temporary tables, the query took 91 ms. Deleting an automation also deletes its enrollments, so none can be left behind.
- **Regression test:** workflows.handlers.waiting-people.spec.ts (new, 3 tests)
- **Report:** [13-performance.md](13-performance.md)

### A14-4. Two streets written in another alphabet share one geocode cache entry

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Letters outside a-z are removed from the key, so a Greek, Cyrillic or Arabic address keeps only its numbers. Two streets with the same house number and postal code share one cache entry, and the second household gets the first one's coordinates. Such addresses also have no household key, so they are never matched.
- **When:** Two addresses in non-Latin letters with the same house number and postal code are saved. Greece is in the billing country list.
- **Correction by the reviewer:** 'Billing country list' is the country-to-currency map (billing/currency.ts:74). It shows that Greek customers are foreseen, not that any exist.
- **Likelihood:** Very rare: a workspace that stores addresses in a non-Latin alphabet, with the same number and postal code on two streets.
- **Recovery:** Rewrite one address in Latin letters. A remembered success is kept in the cache, so asking for a new lookup does not help.
- **Cause:** Same norm() function as A14-2.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/address-normalize.ts:5`, `apps/backend/src/app/lib/address-normalize.ts:102`, `apps/backend/src/app/lib/gis/geocode-cache.ts:49`
- **Repair:** Postal codes with and without a space, province names and codes, and country names and codes now give the same address key. A missing country is worked out from a Canadian postal code, a province or a US state. The donation time rule was not touched.
- **Second check:** Streets in other alphabets have their own key and their own stored map position. Keys for Latin text are unchanged, so those addresses are not looked up and paid for again. The report listed the province and country part here; it belongs to A14-2. There I corrected 'B.C.' without a country and postal code: it did not match 'BC'.
- **Regression test:** address-normalize.spec.ts, submitted-address.spec.ts
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-5. Working hours that end before they start make every task and email look new

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** With '9:00' and '5:00', or an evening shift '18:00' to '02:00', the working time is always zero. Nothing ever passes its service level, and the missed-service-level automation never starts. No message is shown when saving.
- **When:** An administrator types the end of the day as '5:00', or enters a shift that ends after midnight.
- **Correction by the reviewer:** The label does ask for HH:MM, so '5:00' is a user mistake; the defect is that it is accepted silently. Evening shifts past midnight are an unsupported but plausible value.
- **Likelihood:** Low: needs an admin to change the default 17:00 to a 12-hour time or an overnight shift.
- **Recovery:** Correct the setting; ages are recalculated. Missed service-level automations from that time do not start afterwards.
- **Cause:** No check that the end is after the start, neither when saving nor in calculateWorkingTimeMs.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/settings/settings.config.ts:315`, `apps/frontend/src/app/experiences/settings/settings.config.ts:322`, `libs/common/src/lib/schemas/settings.schema.ts:20` and 1 more
- **Repair:** Working hours that end at or before their start now end on the next day, and count for the day on which they begin. The settings page uses time fields, labelled 'Working hours start' and 'Working hours end', with a note about the next day. An empty time is refused.
- **Second check:** Working hours that end at or before their start end on the next day and count for the day they begin. The settings page has time fields and refuses an empty time. Task badges, email badges, dashboard and automations use the same calculation. I found nothing to correct.
- **Regression test:** libs/common sla.spec.ts, settings-page.spec.ts
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-6. Task import reads short or timed dates month first and accepts bare numbers as dates

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The import page promises YYYY-MM-DD or DD/MM/YYYY. Other forms go to new Date(text), which reads the month first: '05/06/26' and '05/06/2026 00:00' become 6 May instead of 5 June. '46150' becomes the year 46150 and '12' a day in 2001. No row is reported.
- **When:** A spreadsheet file with short dates, or with date and time.
- **Correction by the reviewer:** The label asks for a four-digit year, so the user did leave the documented format; the fault is a silent wrong date instead of the 'could not be read' notice that already exists.
- **Likelihood:** Occasional: spreadsheets often export dates as DD/MM/YY or with a time. Bare numbers are rare in CSV files.
- **Recovery:** Correct the dates by hand, or delete the import and import again, once noticed.
- **Cause:** Fallback to the JavaScript date parser for unrecognized text.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/tasks/controller.ts:103`, `apps/frontend/src/app/experiences/imports/import-entity-config.ts:296`
- **Repair:** The task import reads only clear dates: year first, day first (also with a two-digit year or a time after it), and month names with a year. Other text, such as a bare number, gives no due date instead of a wrong one. The day is stored without a shift.
- **Second check:** The task import reads only clear dates and reports the rest. I corrected two mistakes. A month-name date with an evening time and an offset was stored one day late on the server, which runs in UTC. 'May 13, 1:00', which has no year, was stored as 2001; it is now reported as unreadable.
- **Regression test:** import-due-date.spec.ts (new)
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-7. The daily due-task email leaves out imported tasks on the day they are due

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** The task form stores a due day as midnight UTC and the import stores noon. The job lists tasks whose time has passed, so before 12:00 UTC an imported task due today is missing and appears a day late. For the same reason, a run after 00:00 UTC in the Toronto evening lists tomorrow's tasks as due or overdue.
- **When:** Imported tasks with due dates, when the daily job (24 hours after its last run) runs before noon UTC.
- **Correction by the reviewer:** The evening fault affects all tasks from the form, not only imported ones, so it is the more frequent half. Which one appears depends on the time of day the 24-hour chain runs.
- **Likelihood:** Imported tasks with due dates when the job runs before 12:00 UTC; form tasks in the Americas when it runs in the local evening.
- **Recovery:** The task list itself shows the correct day; the email is a day late or early.
- **Cause:** A calendar day is stored as an instant with two conventions and compared as an instant.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/notifications.handlers.ts:763`, `apps/backend/src/app/modules/tasks/controller.ts:54`, `apps/backend/src/app/modules/tasks/controller.ts:83` and 1 more
- **Repair:** The notice for a due task is now sent when the due day has begun in the workspace's own time zone. Before, the day of the server's clock (UTC) decided.
- **Second check:** The email about due tasks compares the due day with today in each workspace's time zone. Imported tasks are stored at the same hour as tasks from the form. The zone is read once per workspace. I found nothing to correct.
- **Regression test:** due-tasks-calendar-day.spec.ts (new), notifications.handlers.spec.ts
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-8. Ten-digit phone numbers from other countries become +1 numbers

- **State:** open.
- **Review:** confirmed (ran finder test).
- **What happens:** '0412 345 678' (Australia) becomes +10412345678 and '06 12 34 56 78' (France) becomes +10612345678. No North American area code starts with 0 or 1. The companion then offers to text a code to a number that cannot receive it.
- **When:** A volunteer in Australia or France, whose mobile number is stored the local way, opens a door link.
- **Correction by the reviewer:** The proposed rule (area code 2 to 9) is not enough: my spec shows an Indian mobile '98765 43210' becomes +19876543210, which passes that rule. The workspace country must decide.
- **Likelihood:** Low: workspaces or volunteers outside North America; the product mainly serves Canada and the US.
- **Recovery:** Use the email code, or write the number with + and the country code.
- **Cause:** Ten digits are assumed to be North American.
- **Code (in `6cc9539ea`):** `libs/common/src/lib/phone.ts:31`, `apps/backend/src/app/modules/companion-access/services/access-session.service.ts:453`, `apps/backend/src/app/modules/companion-access/services/access-session.service.ts:666` and 4 more
- **Direction for a repair:** Require 2 to 9 as the first digit of the area code and of the exchange.
- **Risk or dependency:** The helper is shared by forms and server; a country rule needs the workspace country in each caller.
- **Reproduction:** libs/common/src/lib/phone.audit14.spec.ts - 'refuses an Australian mobile written the local way'; 'refuses a French mobile written the local way'
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-9. A hand-recorded gift is shown one day late in New Zealand, and with an hour nobody typed

- **State:** open.
- **Review:** confirmed (ran finder test).
- **What happens:** The typed day is stored as 12:00 UTC, which is 00:00 or 01:00 of the next day in New Zealand, so the gift list, gift page and person page show the next day. In Toronto the list shows the right day with '07:00 AM'.
- **When:** Staff in New Zealand record a cheque. NZD is a supported gift currency.
- **Correction by the reviewer:** The invented hour is the common half and reaches every workspace. The wrong day needs a browser at UTC+12 or further.
- **Likelihood:** Invented hour: every gift recorded by hand. Wrong day: only New Zealand and nearby zones.
- **Recovery:** None needed for data: the stored gift and the receipt date are correct.
- **Cause:** A calendar day stored as an instant and shown as date and time in the browser's zone.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/donations/controller.ts:98`, `apps/frontend/src/app/experiences/donations/ui/donations-grid.ts:249`, `apps/frontend/src/app/experiences/donations/ui/donation-view.ts:151` and 1 more
- **Direction for a repair:** Show gift days in the same zone as the receipt, and leave out the hour for gifts recorded by hand.
- **Risk or dependency:** Decide together with A14-3. If gifts are read in the workspace zone, noon UTC is the wrong day in New Zealand on receipts too. The list needs a way to tell hand-recorded gifts from online gifts.
- **Reproduction:** apps/frontend/src/app/experiences/donations/ui/gift-day.audit14.spec.ts - '10 December for a browser in Auckland'; 'no hour, because staff gave none'
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-10. The deletion email gives a UTC time without naming the zone

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The email says all data is removed on 'Saturday, January 23, 2027 at 3:00 AM'. In a Toronto workspace removal can start at 22:00 on 22 January, so the reader believes there are five more hours to cancel. The personal-account email prints the day in numeric American order, also in UTC.
- **When:** An owner schedules deletion of the workspace, or a user schedules deletion of their own account.
- **Correction by the reviewer:** The stated time is only the earliest moment: the deletion job runs once a day, so removal happens up to 24 hours later. The real loss of time to cancel is smaller than described.
- **Likelihood:** Every deletion email outside UTC names a wrong local hour, but deletions are rare and harm needs a reader who waits until the last hours.
- **Recovery:** The email states the number of days, and the settings page shows the local time.
- **Cause:** Server-side date text without the workspace zone.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/auth/services/lifecycle.service.ts:358`, `apps/backend/src/app/modules/auth/services/lifecycle.service.ts:282`, `apps/backend/src/app/modules/auth/services/lifecycle.service.ts:287`
- **Repair:** The emails about deletion of a workspace or an account now give the date in the workspace's time zone. The workspace email also gives the time and names the zone, for example 'Fri, Jan 22, 2027, 10:00 PM EST'.
- **Second check:** Both deletion emails give the date in the workspace's time zone with the month as a word. The workspace email also gives the time and names the zone. I found nothing to correct.
- **Regression test:** deletion-date.spec.ts (new)
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-11. The dashboard chart counts people added in the evening on the next day

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The new-contacts chart groups by UTC day, so a person added at 21:00 in Toronto is counted on the next day.
- **When:** A sign-up or import in the evening.
- **Correction by the reviewer:** Also, after 19:00 in Toronto the last point of the chart is labelled with tomorrow's date, because the date series is built from the UTC date (controller.ts:contactsGrowth).
- **Likelihood:** Every workspace in the Americas with evening sign-ups or imports.
- **Recovery:** Not needed for data; totals are right, only the day of a point is off by one.
- **Cause:** Day grouping in UTC.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/dashboard/repositories/dashboard.repo.ts:163`, `apps/backend/src/app/modules/dashboard/controller.ts:188`, `apps/frontend/src/app/experiences/summary/summary.ts:564`
- **Repair:** The contact growth chart on the dashboard now counts new contacts by the days of the workspace's time zone, also on days when the clock changes. Before, it used UTC days.
- **Second check:** The chart of new contacts counts by the days of the workspace's time zone, and its last point is today in that zone. Days on which the clock changes are counted once. I found nothing to correct.
- **Regression test:** growth-day.spec.ts (new), dashboard specs
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-12. List rules 'days since last gift, knock, open, event or shift' count UTC days

- **State:** open.
- **Review:** confirmed (executed snippet).
- **What happens:** current_date and ::date use the database's day. After 19:00 in Toronto in winter each number is one higher than on the local calendar, and an evening event counts as one day later.
- **When:** A list with such a rule is read in the evening, or the event happened in the evening.
- **Correction by the reviewer:** The number can be one too low as well as one too high. The production database's zone was not checked.
- **Likelihood:** Every workspace in the Americas, but it changes list membership only for people exactly on the limit of a rule.
- **Recovery:** Corrects itself by the next morning when only the reading time is the cause.
- **Cause:** current_date and ::date use the database session's zone.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/engagement-stats.ts:104`, `apps/backend/src/app/lib/engagement-stats.ts:137`, `apps/backend/src/app/lib/engagement-stats.ts:146` and 3 more
- **Direction for a repair:** Pass today's date and the zone from the workspace into the query.
- **Risk or dependency:** personStatsLateral needs the workspace zone from its callers. The gift rule should use the same zone as receipts (A14-3).
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-13. Many other pages show dates and times in the browser's zone without a label

- **State:** open.
- **Review:** confirmed (read code only).
- **What happens:** Colleagues in different zones see different times, and near midnight different days, for the same entry. The activity page groups entries by the browser's day.
- **When:** A user whose computer is in another zone than the workspace opens one of these pages.
- **Correction by the reviewer:** About 77 lines use the plain date pipe, so the list is a sample. Some are calendar labels where a zone is unimportant, such as created and updated days. An earlier note recorded the same gap only for some pages.
- **Likelihood:** Only users whose computer is in another zone than the workspace; for day-only texts, only near midnight.
- **Recovery:** Display only; stored data is right.
- **Cause:** No app-wide default zone or shared date pipe is enforced.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/activity/ui/activity-feed.ts:219`, `apps/frontend/src/app/experiences/activity/ui/activity-feed.ts:353`, `apps/frontend/src/app/experiences/activity/ui/activity-feed.html:223` and 16 more
- **Direction for a repair:** Use DateFormatService or one shared pipe everywhere, with a search test that refuses the plain date pipe outside an allowed list.
- **Risk or dependency:** A default zone for the date pipe is not enough, because the zone comes from settings loaded later and toLocaleString calls are separate. Calendar-only values such as due dates must keep their own UTC formatting.
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-14. Imported companies and households with accents get a damaged page address

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** 'Épicerie Élite' gets 'epicerie-elite' when added by hand and 'picerie-lite' when imported. Boundary-set names lose accented letters the same way. The page opens; only the address is wrong.
- **When:** An import of companies or households with French names. People use another kind of address and are not affected.
- **Correction by the reviewer:** The comment says the SQL matches the earlier record-slugs migration, not slugifyRecordName as stated; the doc block only names slugifyRecordName as the base for the one-by-one path.
- **Likelihood:** Every imported company or street name with accents, so common in Quebec.
- **Recovery:** The page opens normally; saving a new name makes a correct address.
- **Cause:** Two separate implementations of the same name-to-address rule.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/slug.ts:57`, `apps/backend/src/app/modules/boundaries/controller.ts:776`
- **Repair:** Web addresses made in bulk now treat accents as those made one at a time do, and never end in a dash after shortening. Names of drawn and uploaded maps follow the same rule: 'Équipe Côté-Nord' becomes 'equipe-cote-nord'. It uses a built-in Postgres function, so no extension is needed.
- **Second check:** Imported companies and households, and maps, get web addresses with the accents removed instead of the letters. One small difference remains: signs such as '™' become 'tm' in bulk and are left out for a single record. Both addresses work, so I left it.
- **Regression test:** slug.spec.ts (new), boundaries/controller.spec.ts. Run on local Postgres 18, not on 16.
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A14-15. The dashboard can show '1d 24h' and '60m'

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Hours are rounded after the days are taken out, so 47.6 hours is '1d 24h' and 59.7 minutes is '60m'.
- **When:** An average response or closing time close to a whole day or hour.
- **Likelihood:** About 2 percent of averages over one day, and about 1 percent of averages under one hour.
- **Recovery:** Not needed; the meaning is still understandable.
- **Cause:** Rounding after the split into days and hours.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/summary/summary.ts:574`
- **Repair:** Durations on the summary page are rounded before they are split into hours and minutes, so a text such as '1h 60m' no longer appears.
- **Second check:** Average durations on the dashboard are rounded before they are split, so '60m' and '1d 24h' no longer appear. I found nothing to correct.
- **Regression test:** duration-text.spec.ts (new)
- **Report:** [14-dates-and-numbers.md](14-dates-and-numbers.md)

### A15-1. Changes of the canvassing settings are missing from the history of the campaign

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Saving the survey script, issues or location precision logs an entry under the name 'campaign'. The campaign page asks for 'campaigns'. The repository joins singular and plural names for seven record types but not for campaigns, so the entry never appears in the campaign's history. The entity filter of the workspace log does not join the two names either.
- **When:** An Admin or Owner saves Survey settings on the Canvassing page; somebody opens the campaign page to see who changed it.
- **Likelihood:** Every save of the survey settings; noticed only when somebody looks for who changed them.
- **Recovery:** The entry is stored and visible in the unfiltered workspace activity log.
- **Cause:** Entity names in the activity log are free text, in singular and plural.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/services/companion-settings.service.ts:82`, `apps/backend/src/app/lib/user-activity.repo.ts:73`, `apps/frontend/src/app/experiences/campaigns/ui/campaign-view.html:220`
- **Repair:** Changes of the canvassing survey settings are now logged under 'campaigns', the name the campaign page reads, so they appear in the campaign's history. Entries logged earlier under 'campaign' are not converted.
- **Second check:** No correction was needed. Changes of the canvassing survey settings are logged under 'campaigns', the name the campaign page reads, so they appear in its history. No other code writes or reads the old name 'campaign'. The history line uses the general wording for an update and does not mention the survey settings. That wording existed before and I left it.
- **Regression test:** apps/backend/src/app/modules/canvassing/companion-settings-activity.spec.ts (new). The suggested check that every logged name belongs to a page was not written.
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### A15-2. A new team or campaign is stored twice when the page is left while it is being saved

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** save() does not check whether a save is already running. During the first request the form still counts as changed, so opening another page asks 'Leave without saving?'. 'Save changes' there sends a second create request.
- **When:** On a slow connection: press Save on a new team or campaign, open another page, choose 'Save changes'.
- **Correction by the reviewer:** Company is affected too, when the answer arrives before the choice. Campaign is affected only while the first save runs: later saves use createdId and update. The proposed 'return the running result' alone does not cover the second way. My spec: apps/frontend/src/app/experiences/campaigns/ui/leave-while-saving.reviewV08.spec.ts.
- **Likelihood:** Low: save, open another page within the request time, then choose 'Save changes'.
- **Recovery:** Delete the second record.
- **Cause:** The leave question can start a save after or during the first one; the page does not remember that the record is already stored.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/teams/ui/team-form.ts:379`, `apps/frontend/src/app/experiences/campaigns/ui/campaign-form.ts:422`
- **Repair:** Team, campaign, event, shift and new-task forms now refuse a second save while one is running, as the other forms did. For all forms, 'Save changes' in a leave question that is still open after the first save finished no longer saves again. The donation page needed no change.
- **Second check:** No code correction was needed. A second save is refused while one is running, and 'Save changes' does nothing once the first save has stored everything. Changes kept outside the form fields, such as list rules and campaign areas, count as unsaved, so they are not dropped. The donation page is safe because Angular refuses a second submit. I corrected inaccurate wording in the design skill and a test comment.
- **Regression test:** apps/frontend/src/app/routing/saving-an-edit-form.spec.ts for nine forms, and one new test in apps/frontend/src/app/services/unsaved-changes-guard.spec.ts.
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### A15-3. Text typed on an edit page while its save is running is lost without a message

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** Fields stay open during a save. When the answer arrives, the page replaces the fields with the stored values or clears the changed marks, reports success and opens the record page. What was typed after pressing Save is gone and no question appears.
- **When:** Press Save on a slow connection and correct another field before the page changes.
- **Correction by the reviewer:** 'No form disables its fields while saving' is wrong. Company and household close their fields about 300 ms after Save, so only that first moment is open there. My test shows this for company: open at 50 ms, closed at 450 ms.
- **Likelihood:** Low: typing in the short time between Save and the answer.
- **Recovery:** Open the record and type the change again; the record page shows the older text.
- **Cause:** form().reset() after the save also clears the marks of fields changed after the values were sent.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/teams/ui/team-form.ts:379`, `apps/frontend/src/app/experiences/campaigns/ui/campaign-form.ts:422`, `apps/frontend/src/app/experiences/events/ui/event-form.ts:410` and 4 more
- **Repair:** While a save runs, the whole form accepts no typing or clicks (the 'inert' attribute, already used by the newsletter editor), and opens again if the save fails. This covers team, campaign, company, person, household, list, event, shift and new task, plus the standing card beside a new person. The donation page already kept later typing.
- **Second check:** No correction was needed. While a save runs, the form accepts no typing or clicks, and it opens again with the typed text if the save fails. I checked the controls outside each form. The card beside a new person is closed as well, and unsaved roster edits on the shift page still cause a question before leaving.
- **Regression test:** apps/frontend/src/app/routing/saving-an-edit-form.spec.ts: closed during the save for all nine forms, open again with the typed text after a failure. The test environment checks the attribute only; no real browser was used.
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### A15-4. A failed request is shown as 'No Address Assigned', 'No connections yet' or 'Not connected'

- **State:** open.
- **Review:** confirmed (ran finder test).
- **What happens:** After a failed request the page shows the text for an empty answer. The person page says 'No Address Assigned' (also under Donor residency profile) and the Connections tab says 'No connections yet'. The Stripe card says 'Not connected' and offers a new connection. The mailbox pages offer to connect a mailbox. The event and shift edit pages show no ticket types or an empty roster.
- **When:** One failed request while the page opens. A general error message appears for a moment; the wrong statement stays.
- **Correction by the reviewer:** Partly known before: REVIEW5 Tier 3 names the connections text and the class. Same class as A09-7. The vCard export of the person also leaves out the address in this state (person-view.ts:789).
- **Likelihood:** Low: one failed request while the page opens.
- **Recovery:** Reload the page. No stored data changes.
- **Cause:** Failed and empty answers share one state.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/persons/ui/person-view.ts:202`, `apps/frontend/src/app/experiences/persons/ui/person-connections.ts:100`, `apps/frontend/src/app/experiences/settings/donations/donations-settings.state.ts:172` and 4 more
- **Direction for a repair:** Keep 'failed' apart from 'empty' in these sections and offer 'Try again'.
- **Risk or dependency:** Repair together with A09-7.
- **Reproduction:** apps/frontend/src/app/experiences/persons/ui/failed-load-text.audit15.spec.ts - 'does not say that a person has no address when the household could not be read' and 'does not say that there are no connections when they could not be read'
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### A15-5. The email about a mention in a comment is lost when the mail provider does not answer

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** A time-out or 5xx answer of the mail provider is caught per person and only logged, and the job counts as done. The retries over about eight hours that repaired item 31 introduced never start, so the mail is not sent. By reading, the staff notice about a cancelled monthly gift and the daily email about due tasks behave the same way.
- **When:** A user writes '@name' in a comment while the mail provider has a fault. A user who turned the in-app notice off gets nothing at all.
- **Correction by the reviewer:** The outer catch also hides a database fault before the loop; then neither the notice nor the mail is made. The due-task digest is an accepted decision and should not be counted as the same defect.
- **Likelihood:** Low: only during a mail provider fault. Everybody mentioned in that time is affected.
- **Recovery:** The in-app notice is stored first and is on unless the user turned it off. The mail itself is never sent later.
- **Cause:** One job handles several recipients and hides failures so that the others are still served.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/lib/mail/mentions-util.ts:28`, `apps/backend/src/app/jobs/handlers/notifications.handlers.ts:912`, `apps/backend/src/app/jobs/handlers/donor-portal.handlers.ts:188` and 1 more
- **Repair:** Mentions now save all notices and queue one email job per person in a single transaction. A failed email is tried again alone, without repeating the notice or emails already sent. A database error makes the job run again from the start with nothing half done. The staff notice about a cancelled pledge had the same defect and got the same repair.
- **Second check:** Mentions and the staff notice about a cancelled monthly gift store all notices and queue one email per person in one transaction. A failed email is tried again alone. A database error leaves nothing half done. The daily email about due tasks keeps its accepted behaviour. I found nothing to correct.
- **Regression test:** staff-notices-mail-outage.spec.ts (new), mentions-util.spec.ts, donor-portal.handlers.spec.ts
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### A15-6. TEST GAP: a new tRPC procedure without the admin check does not fail the permission matrix

- **State:** open.
- **Review:** confirmed (executed snippet).
- **What happens:** The matrix names public, admin and owner procedures; everything else counts as 'any signed-in user' without being listed. 401 of 548 procedures, 210 of them changing data, are in that unlisted group. A new procedure that should be for admins but uses the ordinary check passes. Removing an admin check from an existing procedure is found.
- **When:** A developer adds a procedure with authProcedure by mistake.
- **Correction by the reviewer:** True as a test gap; not a product defect. Such a procedure is still tested against calls without sign-in.
- **Likelihood:** Applies to each new procedure.
- **Recovery:** Code review.
- **Cause:** The default group is not listed.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/trpc.authz-matrix.spec.ts:21`
- **Direction for a repair:** Add a list of the data-changing procedures that any signed-in user may call.
- **Risk or dependency:** A list of 210 names must be reviewed once.
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### A15-7. TEST GAP: scheduled jobs that no spec runs

- **State:** open.
- **Review:** confirmed, with corrections (read code only).
- **What happens:** No spec runs the nightly dashboard job (choice of workspaces, continuing after one failure, next 02:30 UTC), the plan-limit check over all workspaces, the job that acknowledges older gifts in portions and queues its next portion, or the sweep of unmatched boundaries. The step 'do the work, then schedule the next run' is untested for them.
- **When:** Any change of these handlers.
- **Correction by the reviewer:** The acknowledgement job is not a scheduled job: a migration queued it once per workspace and it queues its own next portion. So three of the four are scheduled jobs. Not a product defect.
- **Likelihood:** Applies when these handlers change.
- **Recovery:** Not applicable.
- **Cause:** No common spec runs every scheduled job.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/dashboard-stats.handlers.ts:15`, `apps/backend/src/app/modules/billing/usage-limits.ts:604`, `apps/backend/src/app/jobs/handlers/receipts.handlers.ts` and 1 more
- **Direction for a repair:** One table-driven spec that runs every scheduled job twice through the dispatcher and expects exactly one next run.
- **Risk or dependency:** None.
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### A15-8. TEST GAP: no common test of save and leave for the edit forms

- **State:** open.
- **Review:** confirmed (read code only).
- **What happens:** Sixteen pages have a leave question and implement the same rules by hand: one save at a time, typed text survives, a refused save keeps the text, no question after a delete. Each spec tests a different part. 21 past defects belong to this class, and A15-2 and A15-3 are further cases.
- **When:** A new form, or a change to one of them.
- **Correction by the reviewer:** True as a test gap; not a product defect.
- **Likelihood:** Applies to each new or changed form.
- **Recovery:** Not applicable.
- **Cause:** Each form implements saving and leaving by hand.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/teams/ui/team-form.spec.ts:1`, `apps/frontend/src/app/services/unsaved-changes-guard.ts:93`
- **Direction for a repair:** One table-driven spec over all edit forms.
- **Risk or dependency:** Include the case where the save ends while the leave question is still open.
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### A15-9. TEST GAP: the coverage limits do not see untested files

- **State:** open.
- **Review:** confirmed (read code only).
- **What happens:** The backend has coverage limits but CI never runs them. The other four projects count only files that a spec loads, so a new page without a spec changes nothing. The frontend limit for branches is 38 percent.
- **When:** A change that adds a file without a test.
- **Correction by the reviewer:** Known to the project and documented; not a product defect.
- **Likelihood:** Applies to each new file without a spec.
- **Recovery:** Not applicable.
- **Cause:** Known and recorded choice in verify.yml and docs/TESTING.md.
- **Code (in `6cc9539ea`):** `.github/workflows/verify.yml:183`, `apps/backend/vite.config.ts:88`, `docs/TESTING.md:155`
- **Direction for a repair:** Run the backend limits in CI, and count all source files in the other projects.
- **Risk or dependency:** The limits of the four projects must be measured again when all files are counted; the backend run with coverage has not been tried on the CI machine.
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### A15-10. TEST GAP: no browser test for the phone app, imports, merges or card payments

- **State:** partly repaired.
- **Review:** confirmed (read code only).
- **What happens:** Browser tests cover sign-in, sign-up, a public form, a campaign limit, a newsletter and a donation without Stripe. Not covered: a volunteer who records results without a signal, reloads and sends them later; an import; a merge; Back followed by 'Keep editing'; real Stripe pages or signed events.
- **When:** A fault that shows only when browser, server and worker run together.
- **Correction by the reviewer:** True as a statement; it is a documented choice, not a product defect.
- **Likelihood:** Not applicable.
- **Recovery:** Not applicable.
- **Cause:** Deliberately short list of browser tests.
- **Code (in `6cc9539ea`):** `apps/frontend-e2e/src/core-journeys.spec.ts:67`
- **Direction for a repair:** Add one journey for the phone app without a signal, because it holds work that exists nowhere else.
- **Repair:** `apps/frontend-e2e/src/companion-offline.spec.ts` follows a result through a reload without a signal to the database. Imports, merges, Back followed by 'Keep editing' and real Stripe pages are still not covered.
- **Risk or dependency:** The CI browser job is already slow.
- **Report:** [15-test-coverage.md](15-test-coverage.md)

### G1-6. A sign-out that the server answers with an error is shown as complete, but the session stays usable

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The client treats an error answer as signed out, because its comment says the server clears the cookie before running the handler. The cookie is cleared inside the handler, after isAuthed. If isAuthed fails (database error, or more than 900 calls in a minute), the cookie and session stay, the client removes its unfinished sign-out mark, and a later page load signs the user in again.
- **When:** Press 'Sign out' while the database refuses a query, then reopen the application on the same computer.
- **Correction by the reviewer:** If only the handler's delete fails, the cookie is cleared but the session row stays active; that is harmless for this browser.
- **Likelihood:** Very low: a database error or the 900-calls limit at the moment of signing out.
- **Recovery:** Sign out again after the next load, or end the session from another device. The user is not told that this is needed.
- **Cause:** The client relies on a server order that authProcedure does not provide.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/auth/trpc.router.ts:240`, `apps/backend/src/trpc.ts:287`, `apps/frontend/src/app/auth/auth-service.ts:345`
- **Repair:** The app shows a sign-out as complete only when the server confirms it or says there is no session. After any other error it tells the user that the session is still open and finishes the sign-out on a later page load. The server now removes the session cookie only after the session has ended, so that second attempt can work.
- **Second check:** Confirmed. The server clears the cookie only after the session has ended. The app counts a sign-out as complete only on success or when the server says that no session exists. After any other error it asks the user what to do and can finish the sign-out on a later page load.
- **Regression test:** trpc.router.spec.ts and auth-service.spec.ts. All pass.
- **Report:** [additional/G1-accounts-and-sessions.md](additional/G1-accounts-and-sessions.md)

### G1-7. Two tabs that renew at the same moment leave a second session that no tab uses

- **State:** open.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** Both renewals are accepted, which is intended, and each creates its own session. The browser keeps one cookie. The other session stays active for up to 24 hours or 30 days, is shown as another device under 'Where you're signed in', is not ended by sign-out, and keeps its network address accepted by the check for a new device.
- **When:** Two open tabs renew with the same cookie within 60 seconds, for example after the computer wakes up.
- **Correction by the reviewer:** Waking the computer is not the only trigger. AuthService.init renews on every page load without waiting for other tabs, so a browser that reopens several tabs can cause it. No browser holds the leftover session's tokens, so it gives nobody access. It skips the sign-in code only for the same address and the same browser identification.
- **Likelihood:** Moderate for people who reopen several tabs at once.
- **Recovery:** 'Sign out other devices' removes it, or it expires after 24 hours or 30 days.
- **Cause:** Sessions made from one refresh token have no shared identifier.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/auth/services/session.service.ts:118`
- **Direction for a repair:** Give sessions made from one sign-in a common family id; list a family once and end the whole family on sign-out.
- **Risk or dependency:** A family identifier needs a new column and migration, and changes to renewal, revoke, sign-out and the list.
- **Why it stays open:** P3. The repair needs a new database column with a migration, and changes to renewal, sign-out, ending sessions and the session list. The reviewer rated the effort as medium. Nobody holds the leftover session's tokens, and 'Sign out other devices' removes it.
- **Reproduction:** apps/backend/src/app/modules/auth/account-admin.auditG1.spec.ts: 'two tabs that renew with one cookie do not leave a session that no browser holds'
- **Report:** [additional/G1-accounts-and-sessions.md](additional/G1-accounts-and-sessions.md)

### G1-8. Pausing, resuming or keeping a workspace is reported as failed when only the confirmation email failed

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The change is committed first, then the email is sent directly and its failure is returned to the user. A person who cancels a workspace deletion sees an error although the deletion is cancelled; a repeat says 'No deletion is pending for this account.'
- **When:** The mail service does not answer while a workspace is paused, resumed or kept.
- **Correction by the reviewer:** At session.service.ts:324 the effect differs: the sign-in itself fails although the account was restored, and the next attempt works. In production the client receives a generic error message.
- **Likelihood:** Low: only while the mail provider is unavailable or refuses the message.
- **Recovery:** Reload or try again; the change itself was made. The confirmation email is never sent.
- **Cause:** Email is sent directly after the commit instead of being queued in the transaction.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/auth/services/lifecycle.service.ts:79`, `apps/backend/src/app/modules/auth/services/lifecycle.service.ts:135`, `apps/backend/src/app/modules/auth/services/lifecycle.service.ts:206` and 2 more
- **Repair:** The confirmation emails for pausing, resuming and cancelling a deletion (in the app, by link or by signing in) are now queued in the same database transaction as the change. A mail failure no longer makes a completed action look failed. A paused workspace still gets its email, because the queue does not hold back account emails.
- **Second check:** Confirmed at all five places: the confirmation email is queued in the same transaction as the change. These are account emails, so a paused or suspended workspace still gets them. The sign-in that restores an account no longer depends on the mail service.
- **Regression test:** workspace-lifecycle-owner.spec.ts and restore-scheduled-account.spec.ts. All pass.
- **Report:** [additional/G1-accounts-and-sessions.md](additional/G1-accounts-and-sessions.md)

### G5-1. A new Google Maps key does not reach phones that already have the companion app

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** The deploy writes the maps key into the built scripts after their names are fixed. The service worker keeps files by name and never fetches a name it already has, so the phone keeps the old or empty key until a release changes the script that holds it. Maps stay grey or broken for that volunteer.
- **When:** Rotate the maps key or set it for the first time, run the deploy again as the go-live checklist instructs, then reload the companion on a phone that already has the app.
- **Correction by the reviewer:** The third test (a later release that keeps the script holding the key) is unlikely in practice: the key is in the main script, whose name normally changes when companion code changes. The realistic case is a key-only re-run of the same commit. The CRM app has no service worker and is not affected.
- **Likelihood:** Rare: only when the browser maps key is set or rotated without a companion code change.
- **Recovery:** The next companion release repairs it, or the volunteer clears the site data. Door results still work; only maps are missing.
- **Cause:** The deploy changes file content after the content hash is in the name, and the service worker relies on that hash.
- **Code (in `6cc9539ea`):** `apps/companion/src/sw.js:19`, `apps/companion/src/sw.js:77`, `apps/companion/src/sw.js:98` and 3 more
- **Repair:** The deploy now writes the maps key into the volunteer companion with a new script, tools/deploy/inject-maps-key.mjs. It also gives new names to every companion script that holds the key or leads to one that does. A phone therefore fetches the scripts again after a key change, and its offline copy is not cleared. The CRM app keeps the old step because it has no service worker.
- **Second check:** Checked, no correction. The deploy gives new names to every companion script that holds the maps key or leads to one that does. The new names match the pattern the service worker expects, and the offline copy stays. The CRM app keeps the old step because it has no service worker.
- **Regression test:** apps/companion/src/maps-key-deploy.spec.ts (new, 3 tests); sw.spec.ts passes. The script was also run on a copy of a real companion build: 11 scripts renamed, and no script or page names a missing file.
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-2. The website's /api/geo-rates function is never deployed

- **State:** open.
- **Review:** plausible; the behaviour of the outside provider was not checked (read code only).
- **What happens:** wrangler takes Pages Functions from a functions folder in the folder where it runs. The step runs in the repository root, which has none. The path is answered by the app-page rule, so the website falls back to a request from the visitor's browser to open.er-api.com and guesses the country from the browser language. A visitor in Canada with a US English browser sees US dollars.
- **When:** Open the pricing page in production.
- **Correction by the reviewer:** Repository evidence is complete. Open: the action's default wrangler version (a workflow comment says 3.90) and the live answer. One request to https://pplcrm.com/api/geo-rates settles it: JSON or HTML. The checklist line that asks for this check (PROD-CHECKLIST:329) is still unticked.
- **Likelihood:** Every first visit to the pricing page; a wrong currency only for visitors whose browser region differs from their country.
- **Recovery:** The visitor can choose the currency by hand. Billing is in USD, so no charge is wrong.
- **Cause:** The Pages deploy step does not run in apps/website.
- **Code (in `6cc9539ea`):** `.github/workflows/deploy.yml:300`, `apps/website/functions/api/geo-rates.ts`, `apps/website/src/app/ui/currency.service.ts` and 1 more
- **Direction for a repair:** Run the step with workingDirectory apps/website and the matching relative path to the built folder; require JSON from /api/geo-rates in the check after a deploy.
- **Risk or dependency:** The path to the built folder must change with workingDirectory. The function puts the visitor's country in a body marked s-maxage=43200; check that no shared cache can serve it to visitors of another country.
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-3. Four help texts show raw link markup

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Only link targets that begin with / become links. Two texts link to a heading in the same article and two to another site, so readers in the app and on the website see text such as [Canceling a paid plan](#cancel-downgrade).
- **When:** Open the help articles Settings, Drawing boundaries, Beta approval or Deliverability.
- **Likelihood:** Every reader of these four articles.
- **Recovery:** The text is still readable; the reader can scroll to the section or type the address.
- **Cause:** Articles use link targets that the parser does not support, and the help spec does not reject them.
- **Code (in `6cc9539ea`):** `libs/common/src/lib/help/articles/administration.ts:243`, `libs/common/src/lib/help/articles/administration.ts:778`, `libs/common/src/lib/help/articles/getting-started.ts:131` and 2 more
- **Repair:** The four help texts that showed raw link markup are rewritten as plain text that names the section or the address. The help spec now rejects any link markup that would reach the reader as text.
- **Second check:** Checked, no correction. The four texts name the section or the address in plain words. The privacy policy does have the heading 'Where your data lives'.
- **Regression test:** libs/common/src/lib/help/help-content.spec.ts, 1 new test
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-4. The published Markdown documents contain links that do not work on the website

- **State:** repaired.
- **Review:** confirmed (executed snippet).
- **What happens:** docs/&lt;id>.md, which llms.txt names, keeps the targets of the app such as /help/import and /workspace/billing. On pplcrm.com these addresses do not exist and are answered with the home page and status 200. The HTML version of the same article changes the targets.
- **When:** Follow any link in a published Markdown document.
- **Correction by the reviewer:** Two more targets in these files (#...) are correct in Markdown. The effect is on people and programs that read the .md files, not on the normal help pages.
- **Likelihood:** Low: the .md files are intended mainly for AI programs through llms.txt.
- **Recovery:** The canonical_url line at the top of each file leads to the HTML version, whose links work.
- **Cause:** The Markdown generator does not apply the address rule that the HTML version uses.
- **Code (in `6cc9539ea`):** `libs/common/src/lib/help/help-markdown.ts`, `apps/website/tools/generate-help-static.ts:104`
- **Repair:** The generator of the published Markdown documents now writes full addresses. Links to help articles go to pplcrm.com/docs/&lt;id>, and all other in-app links go to app.pplcrm.com. This is the rule the HTML pages already use. The stored articles are unchanged.
- **Second check:** Checked, no correction. The published Markdown files use the same address rule as the HTML pages, and the production app address is used.
- **Regression test:** help-markdown.spec.ts, 2 new tests. The real generator was run: 45 documents, no link without its site.
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-5. The privacy policy does not name two transfers of data

- **State:** open.
- **Review:** confirmed, with corrections (read code only).
- **What happens:** The policy says Postmark delivers transactional email. The manual deliverability check also sends a newsletter's subject and HTML to Postmark's spam check, and the list of exceptions to storage in Canada omits this. Because of G5-2, visitors' browsers also contact open.er-api.com, which the policy does not name.
- **When:** Run the manual deliverability check; open the pricing page.
- **Correction by the reviewer:** The Postmark part is already recorded for legal review (docs/website-review.md item 3). The exchange-rate part depends on G5-2 being true in production. That request sends no form data; the service sees the visitor's IP address and browser details.
- **Likelihood:** Each manual deliverability check; each first visit to the pricing page if G5-2 holds.
- **Recovery:** None for the reader; a text correction is enough.
- **Cause:** The privacy text was not updated when the two outside requests were added.
- **Code (in `6cc9539ea`):** `apps/website/src/app/legal/privacy-content.ts:146`, `apps/website/src/app/legal/privacy-content.ts:163`, `apps/backend/src/app/modules/newsletters/preflight.service.ts:57` and 1 more
- **Direction for a repair:** Complete the text. Repairing G5-2 removes the second transfer in normal use.
- **Risk or dependency:** Legal text: the owner must approve it, and the document's updated date must change.
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-6. The newsletter check reports a file name as a deceptive link

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** Link text such as report.pdf is taken for the address of a site because any ending of two or more letters is accepted. The writer is told the link points to another site, with severity block and a deduction of 30. Alone the score is 70 and the newsletter can be sent; with other deductions of more than 20 points the send is refused.
- **When:** A newsletter with a link whose text is a file name.
- **Correction by the reviewer:** The pattern is found anywhere in the link text, so a sentence with a file name, or two words joined by a point without a space, is also reported. Excluding file types alone does not cover the second case.
- **Likelihood:** Occasional: newsletters that link to a document by its file name.
- **Recovery:** Change the link text, for example to 'Annual report'. The message quotes the text, so the writer can find it.
- **Cause:** Any ending of two or more letters counts as a site address.
- **Code (in `6cc9539ea`):** `libs/common/src/lib/preflight-lint.ts:447`
- **Repair:** The newsletter check no longer treats a file name (report.pdf) or two words joined by a point (Rev.Smith) as the address of another site. Real site names, addresses with https:// or www., and .zip names are still blocked. A site named after a file name in the same link text is now found too. Limit: a capitalized name with an uncommon ending, such as Chase.Online, now passes without www.
- **Second check:** Checked, no correction. File names and two words joined by a point no longer count as a site. Real site names, also after a file name in the same text, are still blocked. Known limit: a capitalized name with an uncommon ending and no www., such as Chase.Online, now passes.
- **Regression test:** preflight-lint.spec.ts, 11 new cases
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-7. households:recompute-fp writes outdated address keys and empties part of the duplicates queue

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** The script has its own copy of the address rules. The application now gives an address without a street no key, but the script still writes one, so people with the same name in the same town are listed as duplicates at the same address. It also deletes every duplicates row and writes back only groups of people: household and company groups disappear and dismissed groups return.
- **When:** An operator runs npm run households:recompute-fp, which handles all workspaces.
- **Correction by the reviewer:** The statement that the wrong state lasts about a day at most is wrong. It holds only where a person, household or company changes, or where the script changed an address key. In an unchanged workspace the household and company groups stay missing, and dismissed groups stay visible, until some record changes.
- **Likelihood:** Very rare: only if an operator runs the npm command. No document tells anyone to run it.
- **Recovery:** Change any person, household or company in the workspace and wait for the nightly job, or clear tenants.duplicates_checked_at.
- **Cause:** The script is an old copy of application logic that has since changed.
- **Code (in `6cc9539ea`):** `scripts/recompute-fingerprints.ts:81`, `scripts/recompute-fingerprints.ts:173`, `apps/backend/src/app/lib/address-normalize.ts:51`
- **Repair:** Deleted scripts/recompute-fingerprints.ts and its npm command households:recompute-fp. A search of the repository found no other use. The daily jobs already do this work with the current rules.
- **Second check:** Checked, no correction. The script and its npm command are deleted, and a search found no other reference.
- **Regression test:** None: the code was removed.
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-8. households:regeocode-all always fails

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The script sets the columns district, precinct and ward of households, which no longer exist, and stops at the first household.
- **When:** npm run households:regeocode-all on a database with at least one household besides the placeholder.
- **Likelihood:** Very rare: only an operator who runs this undocumented command.
- **Recovery:** No data is changed. New lookups can be queued through the application.
- **Cause:** The script was not updated when the area columns were removed.
- **Code (in `6cc9539ea`):** `scripts/regeocode-all.ts:112`, `scripts/regeocode-all.ts:130`
- **Repair:** Deleted scripts/regeocode-all.ts and its npm command households:regeocode-all. A working version would clear the coordinates of every household in every workspace and queue all addresses at once, so I removed it instead of repairing it.
- **Second check:** Checked, no correction. The script and its npm command are deleted, and a search found no other reference.
- **Regression test:** None: the code was removed.
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-9. boundary-catalog build --only removes all other maps from the catalog

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** The documented option --only rebuilds one map, but the generated catalog file is written with only that map. If it is committed, the other five published maps can no longer be added in any workspace.
- **When:** npm run boundary-catalog -- build --only ca-prov-ab-2019, then commit the generated file.
- **Correction by the reviewer:** The effect after a release would be larger than stated. boundary-store.ts:482 returns null for a map that is not in the catalog, so workspaces that already added one of the five maps would also get no area from it for new addresses, besides no longer being able to add it. Areas already stored are kept.
- **Likelihood:** Rare: maintainer command, a few times a year; the printed count and the diff show the loss.
- **Recovery:** Restore the generated file from git, or run the full build.
- **Cause:** The catalog file is always replaced completely, also for a partial build.
- **Code (in `6cc9539ea`):** `scripts/boundary-catalog.ts:362`
- **Repair:** Rebuilding one map with --only now replaces only that map in the generated catalog and keeps the others. The 'replaced by' marks are computed over all listed maps. The upload command also accepts --only, because a full upload stops when the other maps are not built on that machine.
- **Second check:** Checked, no correction. A build of one map keeps the other maps, and the 'replaced by' marks are computed over all listed maps. The --only option of the upload command was read, not run.
- **Regression test:** apps/backend/src/app/lib/gis/boundary-catalog-build.spec.ts (new, 2 tests; runs the real build command with a stand-in for the converter). upload --only has no test.
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-10. Help and messages send people to "Settings", but the page is under "Workspace"

- **State:** repaired.
- **Review:** confirmed, with corrections (read code only).
- **What happens:** The texts name Settings → Organization, Billing, Email sync or Companion Apps. The menu entry is Workspace; the only entry named Settings opens personal preferences, which have none of these sections. One help text names "SLA Configuration", which is now "Service levels".
- **When:** Follow one of these texts.
- **Correction by the reviewer:** More places have the same wording: emailstore.ts:386-388 ('in Settings?', 'Go to Settings', although that button does open the right page) and mailbox-reconnect.ts:26 ('Please reconnect it in Settings'). 'Workspace settings → X', used elsewhere, matches the page heading and is acceptable.
- **Likelihood:** Everyone who follows one of these texts, for example an administrator without a mailing address who wants to send a newsletter.
- **Recovery:** The Workspace entry is visible in the menu, so most people find the section.
- **Cause:** The page was renamed and some texts were not changed.
- **Code (in `6cc9539ea`):** `libs/common/src/lib/help/articles/administration.ts:128`, `libs/common/src/lib/help/articles/engagement.ts:349`, `libs/common/src/lib/help/articles/engagement.ts:653` and 7 more
- **Repair:** Help articles, newsletter, inbox, user and mailbox messages, and the automation email reason now say 'Workspace → …' with the real section title. The inbox button now reads 'Go to Email sync'. Also corrected: 'Domains' is now 'Domain verification', 'SLA Configuration' is 'Service levels', 'Teams & Access' is 'Teams & access'.
- **Second check:** Corrected: two messages still had the old wording. The automation error said '(Settings)' and now names Workspace → Domain verification and Workspace → Communications. The refusal of a From address said 'under Domains' and now says Workspace → Domain verification.
- **Regression test:** settings.config.spec.ts, 2 new tests that compare the help articles with the section titles. App messages outside the help articles are not checked by them.
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G5-11. The billing page in the app advertises "300+ integrations"

- **State:** repaired.
- **Review:** confirmed (read code only).
- **What happens:** An owner who compares plans reads "API access & 300+ integrations" as a paid feature. The website replaces this label because the number has no source, and the Zapier app is not published yet.
- **When:** Open Workspace → Billing.
- **Correction by the reviewer:** The label is also in FEATURE_MATRIX (plans.ts:705). It is an unsupported statement in product text, not a wrong function. It is already known from website-review.md item 5 and the go-live checklist.
- **Likelihood:** Every owner or administrator who opens Workspace → Billing.
- **Recovery:** None needed; API access itself works on the paid plans.
- **Cause:** The label was corrected only on the website and not in the shared list.
- **Code (in `6cc9539ea`):** `libs/common/src/lib/billing/plans.ts:273`, `apps/frontend/src/app/experiences/settings/billing/billing-settings.html:226`
- **Repair:** The plan label is now 'API access and integrations', without a number, on the billing page and in the comparison table. The replacement on the website's pricing page was no longer needed and is removed. The go-live checklist uses the new label.
- **Second check:** Corrected: the README of the Zapier app still quoted the old label '300+ integrations' and explained that number. It now uses the new label. The plan list, the comparison table and the pricing page were already right.
- **Regression test:** plans.spec.ts, 1 new test: plan labels state no number of integrations
- **Report:** [additional/G5-edge-website-operations.md](additional/G5-edge-website-operations.md)

### G2-5. Matching one map marks the households as checked against every map

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** A job for one map stamps boundary_checked_at, one value per household that means 'tested against the current maps'. If another map was not tested, because its file was unreadable or its job failed, its households read 'Outside the map', and the nightly pass, which looks only for older stamps, never tests them.
- **When:** A published map cannot be read, or its job fails for good; then an Admin adds or edits an area of another map.
- **Correction by the reviewer:** Lowered from P2: it needs a storage failure or a permanently failed job, plus a pass over another map. It does not need an edit: adding a second published map is enough, and the pass with the unreadable file completes without a retry of its own.
- **Likelihood:** Rare. In a large workspace a short wrong 'Outside the map' is also possible between two queued jobs, by reading.
- **Recovery:** 'Re-match households' on the map page corrects it. Nothing prompts the user.
- **Cause:** One timestamp per household stands for all maps.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/jobs/handlers/boundaries.handlers.ts:156`, `apps/backend/src/app/jobs/handlers/boundaries.handlers.ts:212`
- **Repair:** A job for one map renews a household's 'checked' time only if the household was already tested against the current version of the other maps. Otherwise the household stays 'not known yet', and one pass over all maps is queued to test it.
- **Second check:** Checked, no correction needed. A pass over one map renews the 'checked' time only for households already tested against the current version of the other maps. It queues one pass over all maps for the rest. That pass queues nothing itself, so an unreadable map file cannot cause endless jobs.
- **Regression test:** modules/households/seat-status.spec.ts; jobs/handlers/boundaries.handlers.spec.ts
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-8. After an address change the household reads 'Outside the map' before the new address was looked up

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The change clears the position and the areas but keeps boundary_checked_at. The record page and the grid then say 'Outside the map', a finished answer, instead of 'Not placed on the map yet'. By reading, a household merge that needs a new lookup does the same.
- **When:** Staff type another address for a located household. It lasts until the lookup succeeds, and stays when the lookup fails or the plan has no lookups.
- **Likelihood:** Each address change of a household that a match pass had stamped, in a workspace with a map and a campaign area. Normally it lasts a minute or two; it stays after a failed lookup or on a plan without lookups.
- **Recovery:** Corrects itself after a successful lookup inside the map. The location chip on the household page also shows the true lookup state.
- **Cause:** The timestamp of the match is not treated as part of the stored location.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/households/services/households.service.ts:42`, `apps/backend/src/app/modules/households/services/households.service.ts:253`, `apps/backend/src/app/modules/households/repositories/households-merge.repo.ts:148`
- **Repair:** The 'checked' time is cleared together with the position when an address is changed, when a merge needs a new lookup, and when a lookup fails. The household then reads 'not known yet', not 'outside the map', until the new position has been matched.
- **Second check:** Checked, no correction needed. The 'checked' time is cleared when an address is changed, when a merge needs a new lookup, and when a lookup fails. A successful lookup sets it again. I searched for other places that clear the position and found none that miss it.
- **Regression test:** modules/households/seat-status.spec.ts
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-9. Two overlapping edits of one area: the later one puts back the older value

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The area is read before the transaction, and name, code and outline are written together. A rename that overlaps the saving of a new outline restores the old outline, or the other way round. Both show a success message.
- **When:** 'Save name' while a reshape is being saved, because the page saves the outline by itself after a pause; or two Admins on one map.
- **Likelihood:** Very rare: the second request must arrive during the few tens of milliseconds between read and commit of the first.
- **Recovery:** Repeat the rename or the reshape. The page may show the older value.
- **Cause:** A partial update is turned into a full-row write from an earlier read.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/boundaries/controller.ts:571`, `apps/backend/src/app/modules/boundaries/controller.ts:589`
- **Repair:** An edit of an area locks and reads the row inside the transaction and writes only the fields that were sent. A rename and a new outline saved at the same time are both kept.
- **Second check:** Checked, no correction needed. The area is locked and read inside the transaction, and only the fields that were sent are written.
- **Regression test:** modules/boundaries/map-files-and-edits.spec.ts
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-10. A map file that starts with a byte order mark is accepted by the page and refused by the server

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The browser drops the mark, so the page lists the areas. The server keeps it and answers that the file is not valid JSON.
- **When:** A GeoJSON file saved by a Windows tool as UTF-8 with the mark.
- **Likelihood:** Low: GeoJSON files written by some Windows tools.
- **Recovery:** Save the file again without the mark. The message 'is not valid JSON' does not say so.
- **Cause:** The page and the server decode the same bytes differently.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/boundaries/controller.ts:832`, `apps/frontend/src/app/experiences/settings/boundaries/parts/boundaries-upload-view.ts:110`
- **Repair:** The server removes a leading byte order mark before it reads the map file, so the file is accepted as it is on the page.
- **Second check:** Checked, no correction needed. The server removes a leading byte order mark before it reads the file.
- **Regression test:** modules/boundaries/map-files-and-edits.spec.ts
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-11. A map file in metres is refused with a wrong reason

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The page says how many areas it found. After the upload the server says 'None of the shapes in that file are areas', although they are. The real reason, coordinates that are not degrees, is not given. In a file where only some outlines are invalid, those are left out with only a server log line.
- **When:** A city's GeoJSON file exported in a projected coordinate system.
- **Likelihood:** Low to moderate: city portals often offer files in a projected coordinate system.
- **Recovery:** Convert the file to degrees. The message points the user in the wrong direction. Nothing wrong is stored when all shapes fail.
- **Cause:** One branch handles both a wrong kind of shape and an invalid outline.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/boundaries/controller.ts:908`, `libs/common/src/lib/schemas/boundaries.schema.ts:128`
- **Repair:** A file with coordinates that are not degrees is refused with that reason, even if only some areas are affected. If every outline is broken, the message says so. Points and lines are still skipped. Not done: when only some outlines are broken, they are still left out with only a server log line.
- **Second check:** Checked, no correction made. A file whose coordinates are not degrees is refused with that reason. A file in which every outline is broken gets its own message. Points and lines are still skipped. When only some outlines are broken, they are still left out and the user is not told.
- **Regression test:** modules/boundaries/map-files-and-edits.spec.ts
- **Later:** the upload page now shows how many areas were left out.
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-12. A new, empty map says 'No household has coordinates yet'

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The server examines nothing when the map has no areas and still sends the number of located households. The card looks only at the examined number and states that no household has coordinates. By reading, the same happens for a published map whose file cannot be read.
- **When:** 'Create map and start drawing' in a workspace with located households.
- **Likelihood:** Each time a new drawn map is created in a workspace with located households.
- **Recovery:** Press 'Check again' after drawing an area. Only the text is wrong.
- **Cause:** The page treats 'nothing examined' as 'no household located'.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/settings/boundaries/parts/boundaries-fit-card.ts:41`
- **Repair:** When located households exist but the map has no areas, the card says that the map has no areas yet and asks to draw one. For a published map that cannot be read, it says so. The 'Households checked' tile no longer says 'Every household that has coordinates' next to 0.
- **Second check:** The card no longer says that no household has coordinates when the map has no areas. I corrected the new sentence: it said "has no areas yet" even after somebody drew the first area, and it asked people who may not edit maps to draw. It now says the map had no areas when checked, and asks only Admins and owners to draw.
- **Regression test:** boundaries-views.spec.ts, 'the fit card when nothing was checked' (3 tests, one is a control)
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G2-13. The notes typed for a new drawn map are lost

- **State:** repaired.
- **Review:** confirmed (read code only).
- **What happens:** 'Notes (optional)' is sent and accepted, but not stored. boundary_sets has no column for it, and no screen shows it.
- **When:** Fill in the notes and create the map.
- **Likelihood:** Each time somebody fills in the optional field.
- **Recovery:** None; the text must be kept elsewhere.
- **Cause:** The field was added to the form and schema but never to the table.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/boundaries/controller.ts:344`, `libs/common/src/lib/schemas/boundaries.schema.ts:251`, `apps/frontend/src/app/experiences/settings/boundaries/parts/boundaries-draw-new-view.ts:62`
- **Repair:** Removed the 'Notes (optional)' field from the form for a new drawn map, and from the shared input schema. The typed text was never stored. A browser tab that is still open with the old form keeps working, because the server ignores the extra field.
- **Second check:** The notes field is gone from the form for a new drawn map and from the shared input schema. The server ignores the extra field from a browser tab that still shows the old form. No correction was needed.
- **Regression test:** boundaries-views.spec.ts, 'asks only for what is stored with the map'
- **Report:** [additional/G2-maps-and-boundaries.md](additional/G2-maps-and-boundaries.md)

### G7-4. The tag 'Added at door' cannot be removed from a person, and using it by hand creates a second tag

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** Other paths store and look up tag names in lower case. A person added by a canvasser gets the tag stored as 'Added at door'. Removing it on the person page or through Zapier looks for 'added at door', finds nothing and reports no error, so the person still has the tag. Giving the tag to somebody by hand creates a second tag, 'added at door'.
- **When:** A canvasser adds a person at a door; staff later remove the tag on the person page, or give the tag to somebody by hand.
- **Correction by the reviewer:** No migration of stored names is needed for old rows, because there are no real customers. The fault existed before the recent repair. Two existing specs (canvassing/controller.spec.ts:1880 and companion-person-created.spec.ts:152) expect the capital letter and must change with the repair.
- **Likelihood:** Medium: every workspace whose canvassers add people at doors has this tag; removing it by hand or giving it by hand is less common.
- **Recovery:** The Tags page works by id: the tag can be renamed, merged or deleted there. After a rename or deletion, the next person added at a door creates the capitalised tag again.
- **Cause:** The canvassing code writes to the tags table directly and does not use the shared function that changes names to lower case.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/canvassing/services/companion-results.service.ts:25`, `apps/backend/src/app/modules/canvassing/services/companion-results.service.ts:543`, `apps/backend/src/app/modules/canvassing/services/companion-results.service.ts:601-640` and 1 more
- **Repair:** The tag of a person added at the door is now stored in lower case like every other tag. It can be removed, and it is the same tag as one that staff add by hand. Automations and Zapier now receive "added at door". Tags already stored with a capital letter are not changed.
- **Second check:** The tag of a person added at the door is stored in lower case. It can be removed, and adding it by hand uses the same tag. No other code, help text or website text still depends on the old spelling. Existing tags with a capital letter are not changed.
- **Regression test:** canvassing/added-at-door-tag.spec.ts (4 tests, 3 failed before); canvassing/controller.spec.ts and companion-person-created.spec.ts pass
- **Report:** [additional/G7-interactions-between-repairs.md](additional/G7-interactions-between-repairs.md)

### G6-5. With two columns of the same heading, the wizard shows and checks the last one while the server stores the first one

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The browser keeps a row by heading, so the last of two equal headings replaces the first. The server reads by position. For 'Email, Email' with a blank second column the wizard finds no email, so it checks no duplicates and no bad addresses, and the sample values of both columns are those of the last one.
- **When:** Import a file with two 'Email' or two 'Phone' columns.
- **Likelihood:** Low: most exports use distinct headings.
- **Recovery:** The server still applies the default Merge choice and leaves bad addresses blank, so little is lost.
- **Cause:** The browser parser returns rows as objects keyed by heading.
- **Code (in `6cc9539ea`):** `libs/uxcommon/src/components/csv-import/csv.worker.ts:162`, `apps/frontend/src/app/experiences/imports/ui/import-wizard.ts:203`, `apps/frontend/src/app/experiences/imports/ui/import-wizard.ts:540`
- **Repair:** The import page now reads cells by their position, like the import job. With two columns of the same heading, it shows and checks the value that will be stored. The help article says that the first column with a value in the row is used.
- **Second check:** The import page reads cells by position, as the import job does. With two columns of the same heading it shows and checks the value that will be stored. The import page is the only user of this browser parser, so no other page is affected.
- **Regression test:** csv.worker.spec.ts, csv-parser-agreement.spec.ts, import-wizard.spec.ts (a file with two columns of the same heading)
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

### G6-6. An import in which every row was refused is reported with no skipped rows

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** The skipped count is written only together with a group of accepted rows. When no row is accepted, the final update leaves the count at 0. The history, the wizard and the summary email say 0 skipped, although each row has a stored reason.
- **When:** Import a file in which each row has a value that is too long, for example a wrong column mapped to First name.
- **Correction by the reviewer:** The other three importers are now proven by execution, not only read.
- **Likelihood:** Low: only when no row at all is accepted, for example a wrong column mapping.
- **Recovery:** The inserted count of 0 and the stored reasons show that nothing was imported.
- **Cause:** The skipped count is stored only while a group of accepted rows is processed.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/persons/services/persons-import.service.ts:679`, `apps/backend/src/app/modules/companies/controller.ts:443`, `apps/backend/src/app/modules/households/services/households-import.service.ts:399` and 2 more
- **Repair:** Rows left out before the import starts are now counted as skipped on the import record. This applies to people, households, companies and tasks.
- **Second check:** Rows refused before the import starts are counted as skipped, also when no row is accepted. I checked all four importers (people, households, companies, tasks) and the continuation of an interrupted import: no row is counted twice.
- **Regression test:** persons-import-file-contents.spec.ts; the jobs/handlers/import specs pass
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

### G6-7. A task import turns an unknown status into "To do" and drops an unknown priority without a reason

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** 'Completed' is not one of the five statuses, so a finished task is stored as open. 'Critical' is dropped. Neither is recorded, while an unreadable due date or an unknown assignee in the same function is.
- **When:** Import a task list from another product that marks tasks 'Completed'.
- **Likelihood:** Moderate for anyone importing tasks from another product, but task imports are uncommon.
- **Recovery:** Bulk or single edit of the status, once noticed. Finished tasks appear as open.
- **Cause:** No branch for a status or priority that matches none of the allowed values.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/tasks/controller.ts:540`, `apps/backend/src/app/modules/tasks/controller.ts:547`
- **Repair:** Task imports now understand common status words such as Completed, Closed, Open and Not started. An unknown status or priority is listed in the downloadable reasons with the row number and the text, and the task is imported as To do or without a priority. Help article updated.
- **Second check:** Usual status words such as Completed, Closed and Open are understood. An unknown status or priority is listed in the reasons with its row, and the task is still imported. 'Cancelled' has no matching status, so such a task is imported as To do with a reason.
- **Regression test:** persons-import-file-contents.spec.ts; all modules/tasks specs pass
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

### G6-8. An imported phone number with an extension becomes one longer number

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** Only digits are kept, so '613-555-0101 ext. 22' is stored as '613555010122'. The person form keeps the text as typed, and the schema comment says a phone number may include an extension or a short remark. Such a number therefore changes on export and import.
- **When:** Import a contact list whose phone cells hold extensions.
- **Correction by the reviewer:** The case of two numbers in one cell is now proven by execution.
- **Likelihood:** Low to moderate: business contact lists hold extensions.
- **Recovery:** Edit each number by hand from the original file, which is kept for 90 days.
- **Cause:** The importer reduces the cell to digits without separating extensions or several numbers.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/persons/services/persons-import.stages.ts:309`, `libs/common/src/lib/schemas/core.schema.ts:407`
- **Repair:** A phone cell with an extension, two numbers or more than 15 digits is now stored as written. Ordinary numbers are still stored as digits only.
- **Second check:** A phone cell with an extension, a remark, two numbers or more than 15 digits is stored as written. Ordinary numbers are still stored as digits. Remaining rare case: an extension in brackets without a word, such as '613-555-0101 (22)', is still joined to the number.
- **Regression test:** persons-import-file-contents.spec.ts
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

### G6-9. Putting the same image in a bug report removes it from the newsletter that attaches it

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** An upload without an owner reuses any stored file with the same content. The bug report then writes itself as the owner of that row. A newsletter finds its attachments by owner, so it is sent without the file and without a message.
- **When:** Attach flyer.png to a newsletter, then report 'the flyer looks wrong' with the same flyer.png.
- **Likelihood:** Very low: the exact same image file must be attached to an unsent newsletter and to a bug report.
- **Recovery:** Attach the file again before the send. After the send there is none.
- **Cause:** The bug report takes ownership of a file row that another record may own.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/bug-reports/repositories/bug-reports.repo.ts:30`, `apps/backend/src/app/modules/files/controller.ts:88`, `apps/backend/src/app/modules/files/repositories/files.repo.ts:175` and 1 more
- **Repair:** A bug report no longer takes over an image that already belongs to a newsletter, team or other record. The report still finds its screenshot, because it keeps the file's id itself.
- **Second check:** A bug report no longer takes an image away from the record that owns it. File access and the check that protects files still in use recognise the screenshot through the report itself. I found no mistake.
- **Regression test:** bug-reports/controller.spec.ts (3 new cases, all failed before); files, file-access and file-references specs pass
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

### G6-10. A mutual connection entered from both people is stored and shown twice

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** A mutual connection is shown on both people. The check for an existing one looks in one direction only, and so does the unique index. Adding 'spouse' to Bob after it was added to Ann gives two entries on both pages; removing one leaves the other.
- **When:** Add a mutual connection on one person, then the same one on the other person.
- **Correction by the reviewer:** Mutual is off by default in the drawer, so the user must switch it on both times. The first connection is already shown on the second person's page when the second is added, which makes the mistake less likely.
- **Likelihood:** Low.
- **Recovery:** Remove one of the two entries on either person's page.
- **Cause:** The check for an existing connection does not treat a mutual connection as valid in both directions.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/person-connections/controller.ts:22`, `apps/backend/src/app/modules/person-connections/repositories/person-connections.repo.ts`
- **Repair:** A mutual connection can no longer be entered a second time from the other person. A one-way connection that a mutual one already states is refused too. One-way connections in both directions are still allowed.
- **Second check:** A mutual connection can no longer be entered again from the other person. I corrected a remaining path: merging two people who had the same mutual connection, entered from opposite sides, still left it listed twice. The merge now keeps the older one. One-way connections in both directions stay.
- **Regression test:** person-connections/controller.spec.ts (3 new tests, 2 failed before)
- **Report:** [additional/G6-data-in-and-out.md](additional/G6-data-in-and-out.md)

### G4-2. "When doors answer" shows when volunteers knocked, not when doors answered

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** The bars show the number of knocks per hour. The number of answers per hour arrives with the report and is not used. With 2 of 40 doors answering at 2 pm and 15 of 20 at 7 pm, the highest bar is 2 pm. The advice "Evenings answer best" below it is fixed text, shown for any data.
- **When:** Canvassing, Field report, any range with knocks at different hours.
- **Correction by the reviewer:** 'The highest bar is 2 pm' is not what a user sees. No bar is visible and the tooltip cannot be reached; only hour labels and the fixed advice show. jsdom reads the inline style, so the spec cannot detect this. The measurement used a copy of the markup and hand-written equivalents of the utility classes, not the running app. Both faults need repair.
- **Likelihood:** Every opening of the Field report with at least one knock.
- **Recovery:** None on the page: answers per hour are not shown elsewhere. No data is lost.
- **Cause:** The bar's parent has no height, and the bar value is the number of knocks instead of the share answered.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/canvassing/ui/canvassing-page.html:510`, `apps/frontend/src/app/experiences/canvassing/ui/canvassing-page.ts:798`
- **Repair:** The bars now show the share of knocks that led to a conversation in each hour, and they are visible. Pointing at an hour shows both numbers. The advice for evening shifts appears only when the best hour with at least 20 knocks is between 4 and 8 pm and another hour has 20 knocks too.
- **Second check:** The bars show the share of knocks that led to a conversation, inside a column with a fixed height. The advice about evening shifts appears only when the numbers support it. No correction was needed. I did not look at the chart in a browser.
- **Regression test:** canvassing-page.spec.ts, 'when doors answer' (2 tests). Heights were measured on a copy of the markup with hand-written styles, not in the running app.
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G4-3. A cancelled or refused mailbox sign-in is announced as "account connected"

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The callback adds its result to the address the user started from, and nothing removes an older result. After one success the address keeps ms_connected=1. A later refusal gives ms_connected=1&ms_error=access_denied, so the page announces success and hides the reason.
- **When:** Workspace, Email sync: connect a mailbox, stay on the page, Disconnect, Connect again, press Cancel at Google or Microsoft.
- **Correction by the reviewer:** The same wrong message also hides callback failures other than a refusal (connectionFailed, invalidState), because they use the same _error parameter.
- **Likelihood:** Low: needs an earlier success, the same address still open, then a second attempt that fails.
- **Recovery:** The page then loads the real status and shows the mailbox as not connected; opening the settings page again clears the address.
- **Cause:** One-time result parameters stay in the address and are sent back as the return address.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/settings/ms-sync/ms-sync-settings.ts:64`, `apps/frontend/src/app/experiences/settings/google-sync/google-sync-settings.ts:64`, `apps/backend/src/app/modules/ms-sync/ms-callback.route.ts:49` and 1 more
- **Repair:** A cancelled or failed mailbox sign-in is now shown as an error even when the page address still holds an earlier success. A new sign-in starts from the address without old results. Both apply to Google and Microsoft.
- **Second check:** Checked, no correction. Both providers read the error first and start from an address without any earlier result. The campaign named in the address is kept.
- **Regression test:** mailbox-connect-result.spec.ts (new, 8 tests)
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G4-4. The page of a turf cut from "Everyone" says "Built by hand" and refuses the refresh that the Canvassing page offers

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The Canvassing page says "Cut from Everyone" and offers a refresh for such a turf. The turf's own page says "Built by hand" and switches the refresh off with a false reason.
- **When:** Canvassing, Cut new turfs, Everyone, cut, open one of the turfs.
- **Correction by the reviewer:** refreshFromList() in turf-detail-page.ts also returns early without a list name, so enabling the button alone is not enough. The Help Center does not name Everyone turfs in its refresh text; it only describes the refresh in general.
- **Likelihood:** Every turf cut from Everyone, which is a preset of the wizard.
- **Recovery:** Refresh from the row menu on the Canvassing page.
- **Cause:** The detail answer omits target_doors and the turf page has its own rule instead of the shared turfUniverseLine() and canRefresh.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/canvassing/ui/turf-detail-page.html:66`, `apps/frontend/src/app/experiences/canvassing/ui/turf-detail-page.html:117`, `apps/frontend/src/app/experiences/canvassing/ui/turf-detail-page.ts:453` and 1 more
- **Repair:** The page of a turf cut from Everyone now says 'Everyone — the whole workspace' and offers 'Refresh doors from Everyone'. The server sends the doors-per-turf number with the turf, and the Canvassing page and the turf page use one shared rule. The text for a turf without doors follows the same rule.
- **Second check:** The page of a turf cut from Everyone says so and offers the refresh, by the same rule as the Canvassing page. No correction was made. One limit remains: a turf whose list was deleted is also called "Everyone", and its refresh can add addresses from the whole workspace. See the notes.
- **Regression test:** turf-detail-page.spec.ts, 'a turf cut from Everyone' (3 tests, one is a control); canvassing/controller.spec.ts, 'cutTurfs with no list stores list_id NULL...'
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G4-5. A boundary map can be stored with a province of the other country, and is then never used for turfs

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** After choosing a Canadian level and Ontario and then changing to a United States level, the state list shows nothing chosen, but "ON" is still stored. Turf cutting looks for a map without a region or with the campaign's region, so it never finds this map. No screen corrects the region.
- **When:** Workspace, Boundaries, Draw a map or Upload GeoJSON: choose Provincial, choose Ontario, change the level to a United States one, create.
- **Correction by the reviewer:** The effect is on turf cutting; I did not check other uses of the map.
- **Likelihood:** Low: needs a chosen province followed by a change to a level of the other country in the same form.
- **Recovery:** Create the map again; drawn areas must be drawn again, an uploaded file can be uploaded again.
- **Cause:** The region is not checked against the regions of the chosen country.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/settings/boundaries/boundaries-settings.state.ts:477`, `apps/frontend/src/app/experiences/settings/boundaries/parts/boundaries-draw-new-view.html:55`, `apps/frontend/src/app/experiences/settings/boundaries/parts/boundaries-upload-view.html:116`
- **Repair:** A province or state is stored only when it belongs to the country of the chosen level of government. The form leaves it empty otherwise. The server refuses a wrong one with a message, for drawn and for uploaded maps.
- **Second check:** A province or state is stored only when it belongs to the country of the chosen level of government. The form leaves it empty otherwise, and the server refuses a wrong one for drawn and uploaded maps. No correction was needed.
- **Regression test:** boundaries-views.spec.ts, 'the province or state of a new map' (2 tests); boundaries.schema.spec.ts, 'the province or state of a new map' (2 tests)
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G4-6. Modules: after a refused save the switch shows the position that was not saved

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** When the save fails, an error is shown but the switch stays in the new position, while the line beside it gives the old state. The next click sends the opposite of what the switch then shows.
- **When:** Workspace, Modules, click a switch while the connection fails or the server refuses.
- **Likelihood:** Low: only after a failed save.
- **Recovery:** An error message is shown and the note beside the switch is right; a page reload corrects the switch.
- **Cause:** The browser changes the checkbox itself and the failure path does not set it back.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/settings/modules/modules-settings.html:67`, `apps/frontend/src/app/experiences/settings/modules/modules-settings.ts`
- **Repair:** On Workspace, Modules, the switch goes back to the stored position when a save is refused.
- **Second check:** Checked, no correction. The switch returns to the stored position after a refused save. The organization type cards on the same page do not have this fault, because they are drawn from the stored value.
- **Regression test:** modules-settings.refused-save.spec.ts (new, 2 tests)
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G4-7. A video that the task description editor accepts disappears after "Save description"

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** The Video button accepts any http or https address, and its message invites that. The task page removes every player that is not a YouTube or Vimeo player address. YouTube Shorts and Live addresses and other providers are visible while editing and missing after saving, without a message.
- **When:** Tasks, open a task, edit the description, Video, paste a YouTube Shorts address, Save description.
- **Correction by the reviewer:** 'Visible while editing' was not shown: the editor inserts a frame, but whether YouTube lets a Shorts or Live page load in a frame depends on YouTube. The spec's iframe class (ql-video) differs from the current one (pc-video), which does not change the result.
- **Likelihood:** Low: videos in task descriptions are rare.
- **Recovery:** The stored HTML still holds the address; edit the description and use a normal watch address or a link.
- **Cause:** The editor's accepted addresses and the pipe's allowed addresses are two separate rules.
- **Code (in `6cc9539ea`):** `libs/uxcommon/src/components/rich-text-editor/rich-text-extensions.ts:199`, `libs/uxcommon/src/components/rich-text-editor/rich-text-editor.ts:100`, `libs/uxcommon/src/pipes/sanitize-html.pipe.ts:11` and 1 more
- **Repair:** The editor now turns YouTube Shorts and Live addresses into the player address. It refuses every address that the page would remove after saving, and its message says to add a link for a video on another site. This also applies to the email composer, which uses the same editor. The security filter is unchanged.
- **Second check:** Corrected: a player from another site could still enter the editor by pasting, and disappeared after saving. The editor now reads only the YouTube and Vimeo players that the page keeps, from pasted text and from saved text. The rule for the Video button was already right.
- **Regression test:** rich-text-editor.spec.ts, new cases
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G4-8. The Lists page describes two different rule sets with the same sentence

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The Definition column writes a group inside a group without brackets. "(Ottawa or Toronto) and Smith" and "Ottawa or (Toronto and Smith)" read the same, although the lists hold different people.
- **When:** Lists, New smart list, add a group with the other conjunction, save, read the Definition column.
- **Likelihood:** Moderate: every list with a nested group that uses the other conjunction.
- **Recovery:** Open the list's rules to see the true grouping; membership is right.
- **Cause:** Nested groups are described without brackets.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/lists/services/list-definition.ts:66`, `apps/frontend/src/app/experiences/lists/services/list-definition.ts:73`
- **Repair:** The Definition column on the Lists page puts brackets around a group inside another group, so two different rule sets no longer read the same.
- **Second check:** Corrected: the brackets were still missing when a group with several rules stood alone inside another group. '((Ottawa or Toronto)) and Smith' was again written without brackets. A group that holds only one entry is now read as that entry.
- **Regression test:** list-definition.spec.ts (new, 3 tests)
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G4-9. The inbox shows "null Smith" for a sender who is stored with a last name only

- **State:** repaired.
- **Review:** confirmed, with corrections (ran finder test).
- **What happens:** The sender's name is first name + space + last name when one of the two exists. Without a first name the row reads "null Smith".
- **When:** A connected app (Zapier or the API) adds a person with an email address and a last name but no first name; that person writes to the connected mailbox; open the inbox.
- **Correction by the reviewer:** More places and more ways than stated. email-header.html:276 and :348 use the same expression, so the open email shows it too. The public form handler (gatherContactFields in public-submission.stages.ts, public-submission.writes.ts:67) appears able to store a last name without a first name when the form's first name is optional; I read that path but did not run it.
- **Likelihood:** Low: needs a sender stored with a last name only.
- **Recovery:** Enter a first name on the person record.
- **Cause:** The first name is joined without a check for null.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/emails/ui/email-list/email-list.html:54`
- **Repair:** A sender stored with only a last name is shown as 'Smith' instead of 'null Smith' in the inbox list and in both places of the email header.
- **Second check:** Checked, no correction. The inbox list and both places in the email header leave out a missing first name. The print view shows the address only, so it is not affected.
- **Regression test:** email-list.sender-name.spec.ts (new); 1 new test in email-header.spec.ts, whose link selector I corrected after its first run
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G4-10. "Last inbound" beside an email is the date of the opened email, not of the person's last email

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The panel about the person says "Last inbound 2 months ago" when an old email is open, although the same person wrote yesterday.
- **When:** Inbox, open an older email of a person who has written again since.
- **Correction by the reviewer:** The panel is also not limited to received emails: showPersonRail tests only that an email is open. The line would therefore be shown for a sent email whose from address matches a person record. I read that, not tested it.
- **Likelihood:** Common: every opened email that is not the sender's newest.
- **Recovery:** The date of the open email is shown in its header; search the inbox for the person's later emails.
- **Cause:** The label names a fact about the person, but the value is the date of the open email.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/emails/ui/email-person-rail/email-person-rail.html:71`
- **Repair:** The line in the person panel now reads 'This email was sent 2 months ago' instead of 'Last inbound 2 months ago', because the date belongs to the open email.
- **Second check:** Checked, no correction. The line now states when the open email was sent, which is the date it shows. It is also true for a sent email.
- **Regression test:** email-person-rail.spec.ts, 1 new test
- **Report:** [additional/G4-unread-frontend.md](additional/G4-unread-frontend.md)

### G8-1. The totals above People and Companies stay old after a record is added

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** The sentence beside the title and the numbers in the People, Households and Companies tabs are loaded when the page is created and after a delete in the grid, but not when the rows are loaded again. The pages stay in memory, so the old numbers stay until the browser is reloaded. The Refresh button does not correct them.
- **When:** Open People, add a person, return to People.
- **Likelihood:** High: every workspace that adds or imports a person, household or company and returns to the page. Only a displayed number is wrong.
- **Recovery:** Reload the browser. A delete in the grid also corrects it. The grid's own footer count is right.
- **Cause:** The grid tells its host page only about deletes, not about other reloads of its rows.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/persons/ui/persons-grid.ts:80`, `apps/frontend/src/app/experiences/companies/ui/companies-grid.ts:72`, `apps/frontend/src/app/experiences/households/ui/households-grid.ts:381` and 1 more
- **Repair:** A list page kept in memory now reads its rows again each time it is shown, so records from public forms, colleagues or jobs appear. Page, filters, sort, selection, scroll position and undo history stay. The first visit makes one request. While a cell is being edited the reload waits. Ticked rows that no longer exist are unticked. The Donations and Lists header figures follow too.
- **Second check:** People, Households, Companies and Donations read their totals again whenever the grid reloads because of a change, Refresh, or the page being shown again. I corrected the Lists page: its sentence now follows the same signal, so it also updates after "Try again". Opening Lists after saving a list no longer requests the rows twice.
- **Regression test:** New datagrid.kept-page.spec.ts (15 tests); new tests in lists-grid.spec.ts and donations-grid.spec.ts. All pass.
- **Report:** [additional/G8-real-browser.md](additional/G8-real-browser.md)

### G8-2. People, Households, Companies, Lists and Donations show the rows of the first visit when they are opened again

- **State:** repaired.
- **Review:** confirmed (ran finder test).
- **What happens:** These pages are kept in memory. When one is shown again, the data grid does not ask the server; it only listens to a counter of saves made in the same tab. People added by a public form, an event registration, a colleague or a volunteer stay missing until Refresh or a browser reload.
- **When:** Open People, go to the dashboard, let somebody register through a public page, open People again from the menu.
- **Correction by the reviewer:** Partly known: the repair report (line 2439) records one case as not corrected, namely old tag names on People and Households rows after a rename, merge or delete on the Tags page. The general case is new. The cache holds five pages, so an evicted page does load again.
- **Likelihood:** High in a workspace with public forms, several staff or volunteers. The effect is missing or old rows with no message.
- **Recovery:** The Refresh button in the toolbar, or a browser reload.
- **Cause:** The grid was left out of the reload on showing a page from memory, on the assumption that a counter of saves in the same tab is enough.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/shared/components/datagrid/datagrid.ts:919`, `apps/frontend/src/app/routing/cached-page-loader.ts`, `apps/frontend/src/app/dashboard.routes.ts:33`
- **Repair:** The shared grid now announces every reload caused by a change, by the Refresh button or by its kept page being shown again. People, Households and Companies read their total sentence and tab counts on that announcement. Donations uses it for its totals. A slow older answer can no longer replace a newer one. Paging and filtering do not trigger it.
- **Second check:** A list page kept in memory reads its rows again when shown. Page, filters, sort, ticked rows, scroll position, open editor and undo stay. I corrected two faults: a page being opened was forgotten when its answer arrived during a cell edit, and the selection bar still said "All 60 rows are selected" after a 61st record was added.
- **Regression test:** New grain-totals.spec.ts (People, Households and Companies, 5 tests each); an announcement test in datagrid.kept-page.spec.ts. All pass.
- **Report:** [additional/G8-real-browser.md](additional/G8-real-browser.md)

### G8-3. The currency code in the 'Record donation' window is hidden behind the amount field

- **State:** repaired.
- **Review:** confirmed (read code only).
- **What happens:** The code (for example CAD) is placed before the field, and the background of the field covers it. The user sees an empty space at the left of the amount and no currency.
- **When:** Donations, 'Record donation'.
- **Correction by the reviewer:** Three similar amount fields (person page, donation tiers, donation periods) have the same order, but use a mostly transparent background, so their code should show through. Only this window has the opaque background.
- **Likelihood:** Always, each time the window is opened.
- **Recovery:** None in the window; the ledger shows the currency after saving. One gift currency per workspace limits the harm.
- **Cause:** A positioned label without z-index placed before a positioned input with an opaque background.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/donations/ui/record-donation-dialog.html:75`
- **Repair:** The currency code now comes after the amount field in the page, so the field background no longer covers it. Changed in the Record donation window, the person page's donation window, the tax credit tiers card, and both limit fields of the donation periods card.
- **Second check:** The currency code now comes after the amount field in the Record donation window, the person page's donation window, the tax credit tiers card and both limit fields of the donation periods card. The field background therefore no longer covers it. I read the field styles (daisyUI 5.8.3): a focused field gets no higher layer, so the code should also stay visible while typing.
- **Regression test:** record-donation-dialog.spec.ts, donations-cards.spec.ts, person-view.spec.ts. They check the order in the page, not the painted result; I did not open a browser.
- **Report:** [additional/G8-real-browser.md](additional/G8-real-browser.md)

### G8-4. The number of recipients stated for a newsletter includes people who are not subscribed

- **State:** partly repaired.
- **Review:** confirmed (read code only).
- **What happens:** The estimate adds up the sizes of the chosen lists and tags. A newsletter goes only to people subscribed in its campaign, and the page does not say so. It names only overlap and bounced addresses as reasons for a lower number. The same number is compared with the monthly allowance.
- **When:** Choose a list in which many people have no subscription and go to the review step.
- **Correction by the reviewer:** People without an email address and people marked do not contact are also counted and not named. The allowance comparison only warns; it does not block the send. The success message repeats the number.
- **Likelihood:** High for workspaces whose lists hold people without a subscription, such as imported or canvassed people. None for the built-in All Subscribers list.
- **Recovery:** Nobody is mailed wrongly. After sending, the report shows the real number. Using All Subscribers gives a number close to the truth.
- **Cause:** The page adds list and tag sizes, because the server offers no count for the real recipient query.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.state.ts:94`, `apps/frontend/src/app/experiences/newsletters/ui/parts/newsletter-add-audience-step.html:217`, `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.ts:720` and 1 more
- **Repair:** The number is now called 'People chosen', with the statement that only people subscribed in the newsletter's campaign receive it. Corrected: audience and review steps, allowance warning, confirmation, success message, Send button, newsletter list and details page, dashboard, help article. The number itself is still lists plus tags.
- **Second check:** The number is called 'People chosen', with the statement that only people subscribed in the newsletter's campaign receive it. This is in the wizard, the confirmations, the newsletter list and details page, the dashboard and the help article. I found no old wording left. The number itself is still lists plus tags.
- **Regression test:** newsletter-add.spec.ts, newsletter-detail.spec.ts, newsletters-page.spec.ts, summary.spec.ts
- **Still open:** A real count needs a new server procedure with a campaign access check and a permission entry, plus waiting and failure states in the wizard. Smart lists are refreshed at send time, so the count could still differ.
- **Reproduction:** Browser steps in the report; no spec.
- **Report:** [additional/G8-real-browser.md](additional/G8-real-browser.md)

### G8-5. The review step names the template 'Empty canvas' for a draft made from another template

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** The chosen template is not stored with the draft. When a draft is opened again, the choice starts at 'Empty canvas', and the review step states that as a fact.
- **When:** Start a newsletter from 'Weekly digest', leave, open the draft again and go to the review step.
- **Correction by the reviewer:** A comment in loadDraft says 'The template step is moot for an existing draft', so not restoring the choice is deliberate. Showing it as a fact in the review step is the defect.
- **Likelihood:** Every draft that is opened again, unless it was made from Empty canvas.
- **Recovery:** None needed: the content is right and is sent as written.
- **Cause:** The starting value of a choice is shown for drafts where the choice is unknown.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.state.ts:62`, `apps/frontend/src/app/experiences/newsletters/ui/newsletter-add.state.ts:120`, `apps/frontend/src/app/experiences/newsletters/ui/parts/newsletter-add-review-step.html:8`
- **Repair:** The review step leaves out the Template line for a draft that was opened again, because the draft does not store its template. The template step no longer marks 'Empty canvas' as chosen for such a draft. Choosing a template brings the line back.
- **Second check:** The review step leaves out the Template line for a draft that was opened again, and the template step marks none as chosen. Choosing a built-in or saved template brings the line back. Every place that reads the chosen template handles the unknown case.
- **Regression test:** newsletter-add.spec.ts
- **Report:** [additional/G8-real-browser.md](additional/G8-real-browser.md)

### G8-6. Some sample doors show 'Not visited' on the phone although they were tried

- **State:** repaired.
- **Review:** confirmed, with corrections (own test).
- **What happens:** The sample data records 'not home' for a door as a whole. The product records that result only for a named resident and uses 'no answer' for a door. The phone app does not know the result for a door, so it treats the door as not visited.
- **When:** Sign up, keep the sample data, assign the Somerset turf and open it on a phone.
- **Correction by the reviewer:** Not only sample data. In deleted-resident-result.reviewG8R.spec.ts a volunteer records 'Not home' for a resident through the phone route, then staff delete that person. The foreign key sets person_id to null, the row stays not_home, and the phone gets door_outcome null and no person result although last_knock is present: 'expected null not to be null'. By reading, deceased and data_error behave the same.
- **Likelihood:** Sample workspaces: always (22 results). Real workspaces: only when a resident with such a result is deleted and no other resident of the door has one.
- **Recovery:** Knock the door again, or ignore it; the staff count is right.
- **Cause:** The phone payload drops results stored without a person when the value is one meant only for a person.
- **Code (in `6cc9539ea`):** `apps/backend/src/app/modules/demo/demo-data-residents.ts:557`, `apps/backend/src/app/modules/canvassing/services/companion-turf.service.ts:52`
- **Repair:** When a resident with the result 'not home', 'deceased' or 'error in data' is deleted, and nothing else was recorded at that door, the phone now shows 'No answer' instead of 'Not visited'. Sample data now records 'no answer' for doors, and its type no longer allows 'not home'.
- **Second check:** After a resident with 'not home', 'deceased' or 'error in data' is deleted and nothing else is recorded at the door, the phone shows 'No answer'. An undo recorded later still makes the door 'Not visited', as in the staff count. Sample data records 'no answer' for doors; the shares of the other results are unchanged.
- **Regression test:** companion-door-answers.spec.ts (5 new tests, 2 of them for doors where another result must stay), demo-datasets.spec.ts
- **Report:** [additional/G8-real-browser.md](additional/G8-real-browser.md)

### G8-7. The Donations page says 'No donations recorded yet' while the totals are loading

- **State:** repaired.
- **Review:** confirmed (own test).
- **What happens:** Until the totals arrive, missing totals are treated as zero. The title says 'No donations recorded yet' and the tiles show $0.00 and 0 gifts, also while gifts are already listed below.
- **When:** Open Donations when the totals take longer than the rows.
- **Correction by the reviewer:** Status can be 'reproduced'. A progress bar is shown when the wait is longer than the loading delay, which softens it. The One-time page has the same fault with 'No gifts recorded yet this month'.
- **Likelihood:** Every first opening of the page, normally for less than 0.3 seconds; longer on a slow connection or server.
- **Recovery:** Corrects itself when the totals arrive.
- **Cause:** Totals that have not arrived are treated the same as totals of zero.
- **Code (in `6cc9539ea`):** `apps/frontend/src/app/experiences/donations/ui/donations-grid.ts:86`, `apps/frontend/src/app/experiences/donations/ui/donations-grid.ts:277`
- **Repair:** Until the totals arrive, the All and One-time donation pages show no title sentence, and five grey placeholder boxes instead of tiles with zeros. A workspace that really has no gifts still reads 'No donations recorded yet'.
- **Second check:** Until the totals arrive, the All and One-time pages show no title sentence and five grey boxes. I found the same fault on the Monthly pledges page, which showed 0 pledges and a zero amount while loading, and corrected it: three grey boxes until the pledges arrive.
- **Regression test:** donations-grid.spec.ts
- **Report:** [additional/G8-real-browser.md](additional/G8-real-browser.md)

### G3-1. Two tag merges at the same moment can take the tag away from everybody

- **State:** repaired.
- **Review:** confirmed, with corrections (ran the test of the finder and an own test).
- **What happens:** - Severity P2. Status: reproduced. New. - Where: `BE/modules/tags/repositories/tags.repo.ts:508-645`. - What happens: `mergeTags` reads both tags without a lock. If A is merged into B while B is merged into A, and the same people have both tags, both tags are deleted. If A is merged into B while B is merged into C, the people of A are moved to B, and B is then deleted with these new rows. They end with no tag. Both users are told that the merge succeeded. A merge cannot be undone. - Trigger: two people tidy the tags of one workspace at the same time and their merges share a tag. The time window is as long as the merge, which grows with the number of people who have the tag. - Evidence: in 40 opposite merges both tags were gone 39 times. In 40 chains every merge reported success, and people of A were left without a tag. - Attempts to disprove: the insert of the moved rows locks the target tag only against deletion by others until the commit; the other merge then waits, and the delete removes the new rows by `ON DELETE CASCADE`. When people have to be moved in both directions a deadlock saves the data, but the test shows the other cases. Finding A01-6 has the same missing lock, but there a person is being tagged during one merge. The merges of people, households and companies were repaired for this; the tag merge was not. - Reproduction: `tag-merge-races.auditG3.spec.ts`. `AssertionError: expected 10 to be +0` (opposite merges). The chain test fails in the same way. - Regression test: the same file. - Repair: lock both tag rows `FOR UPDATE` in id order at the start and refuse when one is missing. This also repairs A01-6.
- **When:**
- **Correction by the reviewer:** The window of a chain is not "as long as the merge". A second merge that starts earlier deletes B first, and the first merge then fails on the foreign key and saves everything. Opposite merges lose everything only if at least one side has nobody to move (everybody with B also has A, or the reverse); then the window is the whole merge (0 of 10,000 people still tagged with starts up to 1 s apart, first merge 4 s). If people must move in both directions, one merge fails and nobody loses a tag.
- **Likelihood:** Very low. Merges are rare, manual, and one user waits for each answer.
- **Recovery:** None in the product; the people must be tagged again by hand or from a file or backup.
- **Cause:** mergeTags reads the two tag rows without a lock, unlike the merges of people, households and companies.
- **Code (in `6cc9539ea`):** ``BE/modules/tags/repositories/tags.repo.ts:508-645`.`
- **Repair:** The loss of the tag was already prevented by the earlier repair A01-6. Added: tag merges of one workspace now take turns through a lock that only merges use, taken first, so it cannot deadlock with an import. Opposite merges no longer deadlock; the second user reads that a tag no longer exists. Forms of a tag in a chain of merges now follow to the last tag.
- **Second check:** Checked, nothing corrected. Tag merges of one workspace take turns through a database lock taken first, so each merge reads what the one before it left. The kept tag cannot be deleted meanwhile. Imports do not take this lock.
- **Regression test:** modules/tags/tag-merges-at-the-same-time.spec.ts (new); modules/tags/tagging-at-the-same-time.spec.ts still passes, including the case with a running import
- **Report:** [additional/G3-simultaneous-operations.md](additional/G3-simultaneous-operations.md)

### G3-4. An automation skips a step for good when the person is merged at that moment

- **State:** repaired.
- **Review:** confirmed (ran the test of the finder and an own test).
- **What happens:** - Severity P3. Status: reproduced. New. - Where: `BE/jobs/handlers/workflows.handlers.ts:380-480`; `BE/modules/persons/repositories/persons-merge.repo.ts:73-110`. - What happens: the job locks the enrollment and then needs the person. The merge locks the person and then needs the enrollment. The database ends one of the two. When it ends the step, the step is recorded as failed ("deadlock detected") and the automation continues with the next step. The person never gets the tag, or the list, task or email of that step. In the other case the merge fails and staff see a general error. - Trigger: staff merge two people while an automation is due for one of them. - Evidence: 80 rounds: 14 tag steps recorded as failed, 19 merges refused. - Attempts to disprove: going on after a failed step is intended for a step that cannot work, such as a deleted list. A deadlock is not such a case. The next run does not go back to the step. - Reproduction: `automation-during-merge.auditG3.spec.ts`: `expected { …(2) } to deeply equal { Object (runs, tagged) }` (run `failed: deadlock detected`). - Regression test: the same file. - Repair: treat 40P01, 40001 and a lock timeout in a step as "try again later", or lock the person before the enrollment.
- **When:**
- **Correction by the reviewer:** None of substance. The same path would also lose a step after a lock timeout; read, not tested.
- **Likelihood:** Very low.
- **Recovery:** Staff can do the step by hand if they look at the run history of the automation.
- **Cause:** Opposite lock order (enrollment then person; person then enrollment), and temporary database errors are treated as permanent step failures.
- **Code (in `6cc9539ea`):** ``BE/jobs/handlers/workflows.handlers.ts:380-480`; `BE/modules/persons/repositories/persons-merge.repo.ts:73-110`.`
- **Repair:** When the database cancels an automation step for a deadlock, a serialization failure or a lock timeout, the whole transaction of that enrollment is undone and run again at once: four runs in all, two after a lock timeout. If the last run also fails, the step is recorded as failed and the automation goes on, as before. Steps write only through the transaction, so nothing is queued twice.
- **Second check:** Checked, nothing corrected. The whole transaction of the enrollment is undone and run again, and the enrollment and person are read again. I read the step code: every write goes through that transaction, so nothing is queued twice. After the last run the step is recorded as failed, as before.
- **Regression test:** jobs/handlers/automation-during-merge.spec.ts (new; also tests both limits)
- **Report:** [additional/G3-simultaneous-operations.md](additional/G3-simultaneous-operations.md)

### G3-5. A form or event registration is lost when the visitor's record is merged away at that moment

- **State:** repaired.
- **Review:** confirmed (ran the test of the finder and an own test).
- **What happens:** - Severity P3. Status: reproduced. Known before as a risk (repair report, line 2676: the callers were not checked). - Where: `BE/modules/web-forms/services/public-submission.service.ts`; `BE/modules/events/controller.ts` (`rsvpPublic`); `BE/modules/volunteer-events/controller.ts` (`signupVolunteerPublic`, read in the code). - What happens: the person is found by email without a lock. The next insert waits for the merge and fails, because the person is gone. The visitor sees "Something went wrong on our side. Please try again." and nothing is stored. - Trigger: staff merge a duplicate while its owner submits a form. - Evidence: 21 of 40 forms and 8 of 40 registrations failed when started together with the merge. - Attempts to disprove: a second try by the visitor works. The time window is the duration of the merge. - Reproduction: `merge-collisions.auditG3.spec.ts`: `expected 'error 23503 fk_csub_person' to be 'saved'` and `expected 'error 23503 fk_event_registrations_pe…' to be 'saved'`. - Regression test: the same file. - Repair: read the person with `FOR KEY SHARE`, or run the transaction once more after 23503.
- **When:**
- **Correction by the reviewer:** The volunteer sign-up, which the author only read, is now proven.
- **Likelihood:** Very low.
- **Recovery:** The visitor sends the form again; the page keeps an error, nothing is half saved.
- **Cause:** Public paths find a person and use the id later without holding the row.
- **Code (in `6cc9539ea`):** ``BE/modules/web-forms/services/public-submission.service.ts`; `BE/modules/events/controller.ts` (`rsvpPublic`); `BE/modules/volunteer-events/controller.ts` (`signupVolunteerPublic`, read in the code).`
- **Repair:** The public form, event registration and volunteer sign-up run their whole transaction again when the person they found was merged away meanwhile. The new run finds the kept person. Rate limits, the bot check and the donation checkout are outside the repeated part, so they are not counted or done twice.
- **Second check:** Checked, nothing corrected. The form, the event registration and the volunteer sign-up look up the person again in the new run. Limits, the bot check and the donation checkout stay outside the repeated part.
- **Regression test:** modules/web-forms/public-submissions-at-the-same-time.spec.ts (new; all three services, checks that only one person remains)
- **Report:** [additional/G3-simultaneous-operations.md](additional/G3-simultaneous-operations.md)

### G3-6. A tag renamed during an import comes back under its old name

- **State:** partly repaired.
- **Review:** confirmed, with corrections (ran the test of the finder and an own test).
- **What happens:** - Severity P3. Status: reproduced. New. - Where: `BE/modules/persons/services/persons-import.writes.ts`, `upsertChunkTags`. - What happens: each batch finds or creates the tags of its rows by name. After a rename, the next batch creates the old name again. The people of one file are then spread over two tags, and filters and automations for the renamed tag miss the rest. The same follows from a merge of the tag. The import's own static list is found by name again only when a file of more than 20,000 rows continues in its next job; that case was read, not tested. Inside one job the list keeps its members after a rename (tested). - Trigger: staff rename a tag of the file on the Tags page while a large file is imported. - Attempts to disprove: a rename changes forms, lists, newsletters and automations that hold the name, but not a running import. The user can repair it by merging the two tags. - Reproduction: `import-collisions.auditG3.spec.ts`, "everybody in the file ends with the renamed tag": `expected [ Array(2) ] to deeply equal [ 'field team: 300' ]`; received `canvassers: 200`, `field team: 100`. - Regression test: the same file. - Repair: remember the ids of the tags for the whole import, as is done for companies, and look by name only when an id is gone.
- **When:**
- **Correction by the reviewer:** upsertChunkTags is in persons-import.service.ts:594, not in persons-import.writes.ts. The merge of a tag during an import was read, not tested.
- **Likelihood:** Low: a rename of a tag of the file in the minutes of a large import.
- **Recovery:** Merge the old tag into the renamed one on the Tags page.
- **Cause:** Tag ids are looked up by name for every batch and not remembered for the import.
- **Code (in `6cc9539ea`):** ``BE/modules/persons/services/persons-import.writes.ts`, `upsertChunkTags`.`
- **Repair:** The people and household imports remember the id of each tag for the run and use it while the tag exists, so a renamed tag stays one tag. A tag that is gone is found or added by the name in the file. If two names in the file are now one tag, its automations start once per person.
- **Second check:** The repair worked only while no batch had to run again; after a second run the old tag name returned. Corrected together with G3-2, for the people and the household import. Renamed lists and companies now keep their one record in that case too.
- **Regression test:** modules/persons/services/imports-at-the-same-time.spec.ts (people and households)
- **Still open:** A file of more than 20,000 rows continues in a second job that starts without the remembered ids, so a tag renamed during the first job can come back. The ids would have to be stored with the import. A tag merged away during an import is also added again under its old name.
- **Report:** [additional/G3-simultaneous-operations.md](additional/G3-simultaneous-operations.md)

### G3-7. Two imports, or an import and a form, create the same new address twice

- **State:** repaired.
- **Review:** confirmed (ran the test of the finder and an own test).
- **What happens:** - Severity P3. Status: reproduced. New. - Where: `BE/modules/persons/services/persons-import.writes.ts:78-200`. The lock that public forms take is in `BE/modules/households/submitted-address.ts:61`. - What happens: forms take a lock per address before they look for a household. The import does not. Each operation finds no household and creates one, so the residents of one home are in two or three households. - Trigger: a list split into two files is imported at once and both files name one address, or somebody at an address of the file submits a form at that moment. - Evidence: 11 of 12 addresses had two or three households. - Attempts to disprove: the Duplicates page can show and merge them later. One file after the other gives one household. - Reproduction: `import-collisions.auditG3.spec.ts`, "at the same time give one household": `expected [ 2, 2, 2, 2, 2, 2 ] to deeply equal [ 1, 1, 1, 1, 1, 1 ]`. - Regression test: the same file. - Repair: take the same address lock in the import, in sorted order, and look again after it.
- **When:**
- **Correction by the reviewer:** Import together with a public form follows from the code (only the form takes the lock); neither the author nor I tested that pair.
- **Likelihood:** Low: two people imports at once that share new addresses, in batches saved at the same moment.
- **Recovery:** Merge the households on the Duplicates page, one pair at a time.
- **Cause:** The address lock exists only in the public form path.
- **Code (in `6cc9539ea`):** ``BE/modules/persons/services/persons-import.writes.ts:78-200`. The lock that public forms take is in `BE/modules/households/submitted-address.ts:61`.`
- **Repair:** The people and household imports take the same address lock as public forms, only for addresses with no household yet, in one fixed order, and look again afterwards. A household at a new address is then created once. The locks last until the batch of 100 rows is saved. A deadlock with a form is possible in theory; both sides then run again.
- **Second check:** The lock per address is correct and in one fixed order; the code was not changed. The author had not tested an import together with a public form. I added that test, and it gives one household.
- **Regression test:** modules/persons/services/imports-at-the-same-time.spec.ts (two people files, two household files, a household file with a people file). An import together with a public form was not tested as a pair.
- **Report:** [additional/G3-simultaneous-operations.md](additional/G3-simultaneous-operations.md)

### G3-8. A new visitor who signs up for two events at the same moment gets an error for one of them

- **State:** repaired.
- **Review:** confirmed (ran the test of the finder and an own test).
- **What happens:** - Severity P3. Status: reproduced. Known before (repair report, lines 2372 and 2537, read only). - Where: `BE/modules/events/repositories/public-rsvp.repo.ts:67`; `BE/modules/volunteer-events/repositories/public-signup.repo.ts:63` (read in the code). - What happens: both requests find no person and both add one. The unique email index refuses the second, and the visitor gets a general error. The registration is not stored. - Trigger: two event pages open in two tabs, or an event page and a form with the same new address. - Evidence: 10 of 10 pairs had one failure. - Attempts to disprove: the form service handles the conflict; these two do not. A second try works. - Reproduction: `merge-collisions.auditG3.spec.ts`, "for two events is registered for both": 10 times `error 23505 idx_persons_tenant_email_unique`. - Regression test: the same file. - Repair: `ON CONFLICT DO NOTHING` and read the person again, as in the form service.
- **When:**
- **Correction by the reviewer:** The volunteer sign-up version, which the author only read, is now proven.
- **Likelihood:** Very low for a visitor; somewhat higher for an integration with a workspace key that sends several sign-ups at once.
- **Recovery:** Send the sign-up again.
- **Cause:** Find by email, then insert, without handling the unique index.
- **Code (in `6cc9539ea`):** ``BE/modules/events/repositories/public-rsvp.repo.ts:67`; `BE/modules/volunteer-events/repositories/public-signup.repo.ts:63` (read in the code).`
- **Repair:** The event registration and the volunteer sign-up add a new person without an error when the email address was added a moment ago, read that person and continue with them, as the form service already did. All three public services are now covered.
- **Second check:** Checked, nothing corrected. The event registration and the volunteer sign-up continue with the person whom the other submission added a moment ago.
- **Regression test:** modules/web-forms/public-submissions-at-the-same-time.spec.ts
- **Report:** [additional/G3-simultaneous-operations.md](additional/G3-simultaneous-operations.md)

### G3-9. Merging two people and their households or companies at the same moment ends in a deadlock

- **State:** repaired.
- **Review:** confirmed (ran the test of the finder and an own test).
- **What happens:** - Severity P3. Status: reproduced. Known before (repair report, line 2678: "possible but unlikely"). - Where: `persons-merge.repo.ts:73` and `:820`; `BE/modules/households/repositories/households-merge.repo.ts:73`; `BE/modules/companies/repositories/companies.repo.ts:286`. - What happens: a person merge locks the people and then the household. A household merge locks the households and then the people. One of them waits a second and then fails with a general error. Nothing is half saved, and a second try works. A volunteer's door results that arrive during a household merge cause the same: the phone sends its results again, but the merge fails. - Trigger: two staff members work through the Duplicates pages for people and for households at the same time and meet the same family. - Evidence: 17 deadlocks in 40 rounds, 12 in 12 rounds of the reproduction; 3 of 40 with a company merge; 17 of 25 household merges failed while two volunteers sent results for the door. - Attempts to disprove: the outcome is always complete or not at all. - Reproduction: `merge-collisions.auditG3.spec.ts`: `expected 12 to be +0`. - Regression test: the same file. - Repair: run a merge again after 40P01, or lock households before people in both merges.
- **When:**
- **Correction by the reviewer:** The company merge and the door results were counted by the author in removed specs; I did not repeat those counts.
- **Likelihood:** Very low.
- **Recovery:** Press Merge again.
- **Cause:** Household and company merges lock their own rows before people; the person merge does the opposite.
- **Code (in `6cc9539ea`):** ``persons-merge.repo.ts:73`and`:820`; `BE/modules/households/repositories/households-merge.repo.ts:73`; `BE/modules/companies/repositories/companies.repo.ts:286`.`
- **Repair:** Merges of people, households, companies and tags are run again when the database cancels them for a deadlock, up to four runs. The activity entry of a merge is written after the save and therefore once. The order in which the merges lock rows was not changed.
- **Second check:** Checked, nothing corrected. Each merge opens its own transaction, and no caller passes one in, so running it again is safe. For merges of people and companies I read that the activity entry is written after the save. If the other merge already removed the household, the user reads that it no longer exists.
- **Regression test:** modules/duplicates/merges-at-the-same-time.spec.ts (new)
- **Report:** [additional/G3-simultaneous-operations.md](additional/G3-simultaneous-operations.md)
