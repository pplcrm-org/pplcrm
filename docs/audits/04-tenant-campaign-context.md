# 04 - Workspace and campaign context

Audited commit: 6cc9539ea. Date: 2026-12-23. No existing file was changed.

Paths are relative to the repository root. `B/` stands for `apps/backend/src/app/` and `F/` for `apps/frontend/src/app/`.

## 1. Scope and method

Scope: whether a record, count, list, notification, file, job, public page or outgoing message uses the right workspace and the right campaign. This includes the scope code (`B/lib/tenant-context.ts`, `request-scope.ts`, `all-tenants-connection.ts`, `base.repo.ts`, `campaign-pin.ts`), the ESLint rule `no-unscoped-db-query`, the campaign check in `trpc.ts`, archived campaigns, and what the web app keeps after a campaign switch or a new sign-in.

Method: the rules were listed first. Each was followed from the user action to the query or the message, and back to the page. Three kinds of context were compared: the campaign that an Admin selected, the campaign that a restricted Editor or Viewer is limited to, and the campaign of the record itself. Each suspicion was checked against the code, the existing specs, the help articles, the December repair report and the settled owner decisions. Twelve findings have a spec that fails today on the correct behaviour and has a passing control. Two are confirmed by reading only.

Result: no leak between workspaces was found, and no way for a restricted Editor or Viewer to read another campaign's records through the web app. Most findings share one cause: an Admin opens a record of campaign B by a link while campaign A is selected, and the page then uses A for everything around that record.

## 2. Business invariants checked

"Holds" means that the code was read and no counterexample was found. It does not mean that a new test was run for it.

| Invariant                                                                        | Where enforced                                                  | Result                                                                      |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Every database connection has a workspace, or is explicitly across workspaces    | `tenant-context.ts`, `base.repo.ts`, row policies               | Holds                                                                       |
| A public link sets the workspace of its own record                               | `request-scope.ts` `bindRequestTenant`                          | Holds                                                                       |
| A job runs in the workspace of its payload                                       | `B/lib/jobs/worker.ts`                                          | Holds                                                                       |
| A restricted Editor or Viewer cannot name another campaign                       | `apps/backend/src/trpc.ts` near 385                             | Holds                                                                       |
| A restricted Editor or Viewer cannot open another campaign's record by id        | `base.repo.ts` `campaignPin()`, email access checks             | Holds                                                                       |
| An export job uses the campaign limit of the user who asked for it               | `B/jobs/handlers/export.handlers.ts` `resolveExportCampaignPin` | Holds                                                                       |
| A reply to an email leaves through the mailbox of that email's campaign          | nowhere                                                         | **Fails: A04-1**                                                            |
| An editor page offers the related records of the campaign of the record it edits | nowhere                                                         | **Fails: A04-2, A04-3**                                                     |
| A page that sends the selected campaign gets only that campaign's records        | repositories, `campaignScope()`                                 | **Fails for events: A04-4**                                                 |
| A dashboard count agrees with the page that it opens                             | `B/modules/dashboard`                                           | **Fails for Admins: A04-5**                                                 |
| Archiving a campaign takes its work out of use                                   | `CampaignsController.archive`, checks at each entry             | **Fails for the dashboard card, turfs and join links: A04-6, A04-7, A04-8** |
| Each mailbox connection belongs to one campaign, and staff can tell which one    | `oauth-state` carries the campaign; the page does not name it   | **Storage holds, page fails: A04-9**                                        |
| An email counts as answered only when its own campaign answered it               | `dashboard.repo.ts`, `dashboard-stats.service.ts`               | **Fails: A04-10**                                                           |
| A list name is unique per campaign                                               | `uq_lists_tenant_campaign_name`                                 | **Creation by an Admin is stricter: A04-11**                                |
| A page waits for the campaign before it asks for campaign data                   | `selectedCampaignId()`                                          | **Fails on some pages: A04-12**                                             |
| A campaign newsletter goes to that campaign's subscribers only                   | `buildRecipientQuery`                                           | Holds                                                                       |
| An unsubscribe from a newsletter changes only that campaign                      | signed unsubscribe link                                         | Holds                                                                       |
| Gifts, limits and pledges use the campaign that was paid                         | `resolveGiftCampaign`, donation repositories                    | Holds                                                                       |
| Nothing kept in the browser passes to another account                            | session end loads a new document, `account-scoped-storage`      | Holds                                                                       |

## 3. Findings

### A04-1 - An Admin's reply to an email of another campaign is sent from the selected campaign's mailbox

- Severity: P1. Status: reproduced. Previously known: no.
- Where: `F/experiences/emails/services/emails-service.ts:127-129,246,260-262`; `F/experiences/emails/ui/email-client/email-client.ts:146-190`; `B/modules/emails/routes/emails-api.route.ts` (send handler, about 790-900).
- What happens: The inbox opens the email from the link, but it ignores the email's `campaign_id`. Reply, reply all, forward and saved drafts carry the selected campaign instead. The constituent gets the answer from the wrong organization address, for example an office case answered by the election campaign. The server accepts this without a warning. It cannot match the original in that mailbox, so the reply is not part of the conversation, the original is not marked as replied, and the copy is stored in the other campaign's Sent folder. If the selected campaign has no mailbox, sending fails with "No email dispatch method configured".
- Trigger: An Admin or Owner with campaign A selected opens a link to an email of campaign B and replies. The link is `/inbox?email=<id>`. It is in the assignment notice and email, the mention notice, the Emails tab of a person, the overdue page, the activity feed and tasks made from an email.
- Evidence: `campaignId()` in the service reads only `activeCampaignId()`. `loadEmailData` copies the email's fields but not its campaign. The composer does not show a From address, so the Admin cannot see the difference.
- Attempts to disprove: Neither the page nor the server switches the campaign or compares it with the original email. A restricted Editor cannot reach this, because the server refuses to show the email. An Admin can, and Admins receive these notices.
- Reproduction: `F/experiences/emails/ui/email-client/reply-campaign.audit04.spec.ts`. Output: `AssertionError: expected '1' to be '2'`. The control, an email of the selected campaign, passes.
- Suggested regression test: the same spec, plus a server test that a reply naming an original of another campaign is refused or uses that campaign.
- Direction of repair: Use the campaign of the original email for replies, forwards and their drafts. Have the server take the campaign from the original email when one is given. Show the From address.

### A04-2 - The newsletter editor shows and offers the lists of the wrong campaign

- Severity: P2. Status: reproduced. Previously known: no.
- Where: `F/experiences/newsletters/ui/newsletter-add.state.ts:155-164`; `F/experiences/lists/services/lists-service.ts:59-62`; `B/modules/newsletters/controller.ts:352-368`; `B/modules/newsletters/repositories/newsletters.repo.ts:245`. The donation page editor loads its lists in the same way: `F/experiences/fundraising/ui/fundraising-form.ts:423`.
- What happens: The editor loads the lists of the selected campaign, not those of the newsletter's campaign. The lists already chosen show as "List" and the audience shows 0 people. The picker offers lists of the selected campaign. The server accepts them, because it checks the workspace and the kind of list but not the campaign. The sending query still requires a subscription in the newsletter's campaign, so nobody outside that campaign is emailed, but the audience can be much smaller than intended.
- Trigger: An Admin with campaign A selected opens the notice "Scheduled newsletter not sent" of campaign B, or an activity entry about a newsletter of B.
- Evidence: `B/jobs/handlers/newsletter.handlers.ts:849` builds the link to `/newsletters/:id/edit` without a campaign.
- Attempts to disprove: The Newsletters page itself lists only the selected campaign, so the ordinary path is correct. The links above are ordinary actions too, and the page shows no warning.
- Reproduction: `F/experiences/newsletters/ui/other-campaign-lists.audit04.spec.ts`. Output: `AssertionError: expected { chosen: 'List', people: +0, …(1) } to deeply equal { chosen: 'Election supporters', …(2) }`. The control passes. The donation page editor and the server part were confirmed by reading.
- Suggested regression test: the same spec, plus a server test for a list of another campaign.
- Direction of repair: Load the lists for the newsletter's own `campaign_id`, and refuse a list of another campaign on the server.

### A04-3 - The automation editor says "Saved choice not found" for valid choices of another campaign

- Severity: P2. Status: reproduced. Previously known: no.
- Where: `F/experiences/workflows/ui/workflow-form.ts:215-218,858-866`; `workflow-form.html:178,232,398`.
- What happens: Automations belong to the whole workspace, but the pickers for lists, forms and events load only the selected campaign's records. A saved trigger or "add to list" step that uses another campaign shows "Saved choice not found. Choose again." The choice still exists and the automation still runs. A person who follows the message changes a working automation to another campaign's list or form. The date trigger offers the dates of all campaigns but the lists of only one.
- Trigger: An Admin opens an automation that was made while another campaign was selected. A restricted Editor who may edit automations sees the same message.
- Evidence: The message depends only on the loaded options. It was added by an earlier repair (dcaaab206) for deleted records, and it does not separate "deleted" from "in another campaign".
- Attempts to disprove: The server runs the automation correctly, so the message is false. No text on the page explains the campaign limit.
- Reproduction: `F/experiences/workflows/ui/other-campaign-target.audit04.spec.ts`. Output: `AssertionError: expected [ …(2) ] to not include 'Saved choice not found. Choose again.'`. The control passes.
- Suggested regression test: the same spec.
- Direction of repair: Load the choices of all campaigns for Admins, with the campaign name. For a restricted Editor, say that the choice belongs to another campaign.

### A04-4 - The Events page of an Admin shows the events of every campaign

- Severity: P2. Status: reproduced. Previously known: no. The repair report states that campaign listing was repaired; for events the repair is incomplete.
- Where: `B/modules/events/repositories/events.repo.ts:39,53`; `F/experiences/events/services/events-frontend-service.ts:50-54`.
- What happens: The page sends the selected campaign with every request, but the query uses `campaignPin()`, which reads only the limit of a restricted member and ignores the campaign that was asked for. An Admin sees the events of all campaigns together. The rows do not name a campaign. A new event is still filed under the selected campaign.
- Trigger: An Admin in a workspace with two campaigns opens Events.
- Evidence: The comment in the web app says "the events pages show the active context's events". Lists, forms and newsletters use `campaignScope(options)` for the same input (`lists.repo.ts:53`, `web-forms.repo.ts:40`, `newsletters.repo.ts:124`).
- Attempts to disprove: The donations pages also show all campaigns to Admins, but they do not send a campaign. The help article "Campaigns and contexts" does not say that Events shows all campaigns.
- Reproduction: `B/modules/events/selected-campaign.audit04.spec.ts`. Output: `AssertionError: expected [ 'Town hall', 'Rally' ] to deeply equal [ 'Rally' ]`. The control, a restricted Editor, passes.
- Suggested regression test: the same spec.
- Direction of repair: Use `campaignScope(options)`. If all campaigns are wanted, stop sending the campaign and show its name in each row.

### A04-5 - Dashboard counts of an Admin include every campaign, but the pages that they open show one

- Severity: P2. Status: reproduced for unassigned emails; the other counts were confirmed by reading. Previously known: no.
- Where: `B/modules/dashboard/controller.ts:198,207`; `B/modules/dashboard/repositories/dashboard.repo.ts:148-159,174-187`; `F/experiences/summary/summary.html:11,28,124,151,164,311,324`.
- What happens: For an Admin, the dashboard counts open and unassigned emails of all campaigns, and takes the draft newsletter and turf coverage from all campaigns, archived ones included. The links open the inbox and the Newsletters page, which show only the selected campaign. The Admin reads "3 unassigned" and finds one. Nothing says that the other two are in another campaign.
- Trigger: An Admin of a workspace with two connected mailboxes opens the dashboard and clicks a count.
- Evidence: The help article says "Click a count to open the corresponding records." (`libs/common/src/lib/help/articles/getting-started.ts:339`).
- Attempts to disprove: An existing spec (`B/modules/dashboard/controller.spec.ts:516-518`) uses as its control that an unrestricted user gets another campaign's draft. Reading all campaigns may therefore be intended. The defect is that the count and the opened page disagree.
- Reproduction: `B/modules/dashboard/selected-campaign.audit04.spec.ts`, "counts as many unassigned emails as the inbox that the count opens". Output: `AssertionError: expected 3 to be 1`.
- Suggested regression test: the same spec.
- Direction of repair: Send the selected campaign to the dashboard, or show the counts per campaign and open the right one.

### A04-6 - After an archive, the archived campaign's newsletter becomes the "ready to send" card

- Severity: P3. Status: reproduced. Previously known: no. Caused by the interaction with a recent repair.
- Where: `B/modules/dashboard/repositories/dashboard.repo.ts:174-187`; `B/lib/scheduled-newsletters.ts:26-39`.
- What happens: Archiving returns scheduled newsletters to draft and sets their edit time to now. The dashboard card takes the draft that was edited last and does not leave out archived campaigns. It offers a newsletter that cannot be sent, in place of the current draft.
- Trigger: An Admin archives a campaign that has a scheduled newsletter, then opens the dashboard.
- Evidence: Neither query reads the status of the campaign. Sending from an archived campaign is refused.
- Attempts to disprove: The card changes back when another draft is edited, so the effect is temporary. Nobody is emailed.
- Reproduction: the same dashboard spec, "does not offer to send the newsletter of a campaign that was just archived". Output: `AssertionError: expected { id: '4', name: 'Vote today', …(1) } to match object { id: '3', name: 'June update' }`.
- Suggested regression test: the same spec.
- Direction of repair: Leave out drafts of archived campaigns.

### A04-7 - After an archive, a volunteer of that campaign can take turfs of every other campaign

- Severity: P2. Status: reproduced. Previously known: no.
- Where: `B/modules/canvassing/services/companion-turf.service.ts:394-408`.
- What happens: A volunteer who may choose turfs sees those of the campaign whose join link they used. When that campaign is archived, the code uses all active campaigns instead. The volunteer is offered the turfs of the other campaigns and can claim one, which shows the names and addresses of its voters. The same happens to a volunteer who was placed only on turfs of the archived campaign.
- Trigger: An Admin archives an election campaign while its volunteers may choose their own turfs. A volunteer opens the companion app again.
- Evidence: Line 406 uses the join campaign only when it is active; line 407 returns every active campaign. The comment in the companion session service says that the campaign is kept "so a poster for one campaign doesn't open the whole workspace".
- Attempts to disprove: A volunteer added by staff without a join campaign may see all active campaigns by design; this volunteer is not one of them. The help article tells staff to "review their access before archiving", but it states that volunteers lose access and does not say that they gain any. The setting that lets volunteers choose turfs must be on, for the workspace or the volunteer.
- Reproduction: `B/modules/companion-access/archived-campaign-link.audit04.spec.ts`, "does not offer its volunteer the turfs of the other campaigns after the archive". Output: `AssertionError: expected [ '4' ] to deeply equal []`. The control before the archive passes.
- Suggested regression test: the same spec, plus one for a volunteer placed on a turf.
- Direction of repair: When the volunteer has a join campaign or earlier placements and none is active, return no campaign.

### A04-8 - The volunteer join link of an archived campaign still takes sign-ups

- Severity: P3. Status: reproduced. Previously known: no.
- Where: `B/modules/companion-access/services/companion-access-lookups.service.ts:70-78`; `B/modules/companion-access/services/join.service.ts:89-180,204`; `B/modules/campaigns/controller.ts` (`archive`).
- What happens: The link and its QR code stay active. A visitor gets a verification code by email or text message, a person can be created, and an approval request reaches staff, all for a finished campaign. Forms, event pages and donation pages of the same campaign are closed.
- Trigger: Somebody scans an old poster after the campaign was archived.
- Evidence: The check reads only the status and the expiry date of the code. A code has no expiry date by default, and archiving does not change the codes.
- Attempts to disprove: The help article lists what an archive stops and says that shift sign-ups stay open. It does not mention join links in either group. Staff can revoke the code by hand, and approval is still needed.
- Reproduction: the same companion spec, "takes no sign-up after the archive". Output: `AssertionError: expected 1 to be +0`.
- Suggested regression test: the same spec.
- Direction of repair: Refuse a code while its campaign is archived, so that it works again after the campaign is unarchived.

### A04-9 - Mailbox settings do not say which campaign they change

- Severity: P2. Status: reproduced (the page does not name the campaign); the wrong connection that follows was confirmed by reading. Previously known: no.
- Where: `F/experiences/settings/google-sync/google-sync-settings.ts:27` and `.html`; `F/experiences/settings/ms-sync/ms-sync-settings.ts:27` and `.html`; `B/modules/emails/services/mailbox-reconnect.ts:41,87-125`.
- What happens: The notice "Reconnect a mailbox" names campaign B and links to the email settings. That page shows the mailbox of the selected campaign A and does not name a campaign. If A has a mailbox, the page says that it is connected and offers no way to repair B. If A has none, the page offers to connect one. The Admin then signs in with B's account, B's mailbox is stored under A, and B's mail is imported into A's inbox. The mailbox of B stays broken.
- Trigger: A mailbox permission of campaign B ends. An Admin with campaign A selected follows the notice.
- Evidence: The link carries no campaign, and the page reads `activeCampaignId()`. The help article says that the settings show "Reconnect this mailbox" (`libs/common/src/lib/help/articles/outreach.ts:521`).
- Attempts to disprove: The help says to check the active context before connecting a mailbox, but neither the notice nor the page repeats this. The connection itself is stored under the campaign that the signed state names, so the storage is consistent. The Admin can disconnect again, but the imported mail stays in A until then.
- Reproduction: `F/experiences/settings/mailbox-campaign.audit04.spec.ts`. Output, for Google and for Microsoft: `AssertionError: expected ' Connect your Google Suite account to…' to contain 'Riverside office'`.
- Suggested regression test: the same spec, plus one that the link of the notice opens the settings of the named campaign.
- Direction of repair: Name the campaign on the page, and carry the campaign in the link.

### A04-10 - Mail from one campaign counts as the first response of another

- Severity: P3. Status: reproduced for the overdue list; the response-time statistics were confirmed by reading. Previously known: no.
- Where: `B/modules/dashboard/repositories/dashboard.repo.ts:76-84`; `B/modules/dashboard/dashboard-stats.service.ts:146-155`.
- What happens: The candidate emails are limited to the campaign, but the sent mail that is compared with them is not. When the election campaign writes to a person, that person's unanswered office email leaves the overdue list. The average first-response time counts it as answered.
- Trigger: A person writes to the office. Staff of the election campaign later send that person any one-to-one email.
- Evidence: The `sent` part of both queries has only the workspace and the folder as conditions.
- Attempts to disprove: Matching by address is documented as an estimate, but the documentation speaks about a reply to the same person, not about another campaign. The inbox itself still shows the email as open.
- Reproduction: the dashboard spec, "stays overdue when only the election campaign wrote to its sender". Output: `AssertionError: expected [] to deeply equal [ '8' ]`.
- Suggested regression test: the same spec, plus one for the statistics.
- Direction of repair: Add the campaign to both sides and compare per campaign and address.

### A04-11 - An Admin cannot use a list name that only another campaign uses

- Severity: P3. Status: reproduced. Previously known: no.
- Where: `B/modules/lists/services/lists.service.ts:293-299`.
- What happens: Creating the list is refused with "A list with this name already exists." The Lists page shows only the selected campaign, so the Admin cannot find that list. An Editor of the same campaign may create it.
- Trigger: An Admin selects the election campaign and creates a list "Volunteers" while the office has a list with that name.
- Evidence: For an Admin there is no limit to one campaign, so the check covers the whole workspace. The unique index `uq_lists_tenant_campaign_name` is per campaign. Renaming a list to the same name is allowed.
- Attempts to disprove: The comment above the check explains the narrow check for restricted members and gives no reason for the wide one for Admins.
- Reproduction: the dashboard spec file, "lets an Admin use a name that only another campaign uses, as an Editor may". Output: `promise rejected "TRPCError: A list with this name already exists."`.
- Suggested regression test: the same spec.
- Direction of repair: Check the name in the campaign that the new list will belong to.

### A04-12 - Pages opened directly ask for campaign data before the campaign is known

- Severity: P3. Status: reproduced for the Issues page; person and household pages were confirmed by reading. Previously known: no. A related open item of the repair report names other methods.
- Where: `F/experiences/tags/ui/issues-admin.ts:65,98-101`; `B/modules/tags/repositories/tags.repo.ts:327`; `F/experiences/households/ui/household-view.ts:231,296`; `F/experiences/persons/ui/person-view.ts:263,438`.
- What happens: After a reload, the Issues page asks for the "Top riding" column without a campaign. The server then chooses a map of the workspace by itself, which can be another campaign's map. The heading uses the word of the selected campaign. On a person or household page the badge that says whether the address is in the seat area is missing.
- Trigger: Reload the page, or open it from a bookmark.
- Evidence: `ensureLoaded()` is started but not awaited before the load, and the page does not load again when the campaign arrives.
- Attempts to disprove: When the user arrives from another page the campaign is known and the result is correct. The later request does not happen by itself.
- Reproduction: `F/experiences/tags/ui/issues-page-opened-directly.audit04.spec.ts`. Output: `AssertionError: expected [ 'issue', null ] to deeply equal [ 'issue', '2' ]`. The control passes.
- Suggested regression test: the same spec.
- Direction of repair: Use `selectedCampaignId()` before these requests, as the lists and events services do.

### A04-13 - A link to a form of another campaign says that the form no longer exists

- Severity: P3. Status: code-confirmed. Previously known: no.
- Where: `F/experiences/forms/ui/forms-page.ts:420-437`; `F/experiences/activity/ui/activity-feed.ts` (form link, about 588).
- What happens: The page looks for the form among the forms of the selected campaign. When it is not there, the page opens the first form instead and says "That form no longer exists. Showing your forms instead." The form exists and can be public.
- Trigger: An Admin follows an activity entry about a form of another campaign.
- Evidence: `reconcileUrlWithLoadedForms` compares the id only with the loaded rows and does not ask the server.
- Attempts to disprove: Restricted members do not get this link. For an Admin nothing else on the page corrects the message.
- Reproduction: none; read only.
- Suggested regression test: open `/forms/<id>` with a form that the list does not contain but the server returns.
- Direction of repair: Ask for the form by id first, and say which campaign it belongs to.

### A04-14 - After a new campaign assignment, an open app refuses everything until it is reloaded

- Severity: P3. Status: code-confirmed. Previously known: no.
- Where: `F/services/campaign-context.service.ts:150-180`; `apps/backend/src/trpc.ts:385`.
- What happens: The web app loads the campaign once. When an Admin moves an Editor to another campaign, or archives the Editor's campaign, the open app keeps sending the old campaign. The server refuses each request with "You can only work in your assigned campaign." The message does not say that a reload solves it. A form that was being filled in cannot be saved.
- Trigger: An Admin changes the campaign of an Editor, or archives it, while the Editor works.
- Evidence: `refresh()` is called only from the campaign settings pages, which Editors cannot open.
- Attempts to disprove: The refusal itself is correct, and no data goes to the wrong campaign. No handler for this error loads the context again.
- Reproduction: none; read only.
- Suggested regression test: answer one request with this refusal and expect the context to load again.
- Direction of repair: Load the campaign context again after this refusal, and tell the user that the assignment changed.

## 4. Rejected suspicions

| Suspicion                                                                                       | Reason for rejection                                                                                                             |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| An Editor can send lists of another campaign with a newsletter                                  | It needs a crafted request. The page offers only the Editor's own campaign.                                                      |
| Automations use the subscriptions of all campaigns                                              | Documented in `automation-consent.ts`; automations belong to the workspace.                                                      |
| Copying support levels leaves existing rows unchanged                                           | Documented behaviour of carry-over.                                                                                              |
| One confirmation link confirms pending rows of all campaigns                                    | Documented behaviour.                                                                                                            |
| `persons.campaign_id` and `households.campaign_id` are not used as a filter                     | They only record where the row came from.                                                                                        |
| A smart list can use another campaign's facts                                                   | The stored definition keeps its own campaign.                                                                                    |
| The recipient query uses the selected campaign                                                  | It uses the newsletter's campaign.                                                                                               |
| Resend or duplicate works in an archived campaign                                               | Refused.                                                                                                                         |
| An archive during a send or a public submission is missed                                       | The archive locks the campaign, and those transactions check it again.                                                           |
| Export jobs lose the campaign                                                                   | The job works out the limit of the requesting user again.                                                                        |
| Mailbox sync jobs lose the campaign                                                             | Each payload names the campaign, and each token belongs to one.                                                                  |
| Email comments, drafts, attachments and assignment skip the campaign                            | Each checks the email's campaign, including the REST routes.                                                                     |
| Files, teams and activity show other campaigns' records to Editors                              | The names are hidden, and files are checked per campaign.                                                                        |
| Mention notices reach people who cannot open the record                                         | They go only to people who can open that campaign.                                                                               |
| Two browser tabs with different campaigns mix data                                              | Each request names its campaign.                                                                                                 |
| Data stays on screen after another user signs in                                                | Every end of a session loads a new document, and the refresh refuses another account's token.                                    |
| A companion link of one workspace works with a session of another                               | The two are compared and the request is refused.                                                                                 |
| Emails stay assigned to a user who moved to another campaign                                    | The same general design as for deactivated users; they can be reassigned.                                                        |
| A user can be assigned to a campaign in the moment of its archive                               | A window of milliseconds; it is repaired by assigning again.                                                                     |
| The Donations page shows all campaigns to an Admin                                              | The page and its dashboard tile agree, and the page does not send a campaign.                                                    |
| The word for a boundary in the coverage report is of the wrong campaign                         | `isAuthed` sets the campaign that the report uses.                                                                               |
| Queries without a workspace condition, found by a search for the blind spots of the ESLint rule | Those opened look up a unique credential or Stripe id, use the id of an already checked row, or are subqueries of a limited row. |

Items already open in the repair report and not repeated as findings: an Admin import into a list of another campaign, turfs and coverage of all campaigns for Admins, reminder emails for events of an archived campaign, staff pages that do not say "closed", manual sync during a campaign switch, two campaign switches at nearly the same time, and the office as the campaign of every new person.

## 5. Coverage ledger

| Area                                                                 | Depth        | Note                                                               |
| -------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------ |
| Workspace scope code, `base.repo.ts`, `trpc.ts` checks, REST sign-in | Full read    |                                                                    |
| ESLint rule blind spots                                              | Partial      | Search for split queries and raw SQL; most hits were read, not all |
| Campaigns module, campaign context service                           | Full read    |                                                                    |
| Lists, newsletters (controller and repositories)                     | Full read    |                                                                    |
| Emails: controller, access checks, repositories, send route          | Full read    | Sync internals only for the campaign                               |
| Dashboard and scheduled newsletters                                  | Full read    |                                                                    |
| Export job, unsubscribe route                                        | Full read    |                                                                    |
| Session end and stored data in the browser                           | Full read    |                                                                    |
| Mailbox settings pages                                               | Full read    |                                                                    |
| Companion access: join, session, lookups                             | Full read    |                                                                    |
| Persons, households, activity, tags and issues                       | Partial      | Campaign paths and grids                                           |
| Forms, events, donations, canvassing, deliveries                     | Partial      | Campaign paths only                                                |
| Automations, notifications, imports, user administration             | Partial      | Campaign handling only                                             |
| Zapier, volunteer events, tasks, teams, files, boundaries            | Skimmed      |                                                                    |
| Companion web app, website, edge workers, billing, demo data         | Not examined |                                                                    |

## 6. Not examined and limits

- No browser was used. Page findings rest on component tests and on reading the code.
- No real mailbox was used. For A04-1 the campaign in the request was tested; what the mailbox providers then do was read in the code.
- The merge of campaign facts when two people are merged was left to the agent for that area.
- The campaign handling in the mobile companion screens was not read; only its server side was.
- The policies on the database tables were read. They were not tested again, because existing specs cover them.
- Only the new specs and one existing spec (`B/lib/selected-campaign.spec.ts`, 18 tests, all pass) were run, not whole suites.
