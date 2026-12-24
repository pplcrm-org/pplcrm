# Audit 07: REST, tRPC, Zod and shared models

State of the code: commit 6cc9539ea.

## 1. Scope and method

Scope: the shared schemas in `libs/common/src/lib/schemas`, all tRPC routers, the Fastify REST routes, the Kysely models compared with the database, and the clients of these in `apps/frontend`, `apps/companion` and the edge workers.

Method:

- Read the schemas, the routers and most REST routes, and the client code that calls them. Section 5 says how deep each area was read.
- Compared by script (TypeScript compiler API) the argument type of all 422 client `.query` and `.mutate` calls with the input type of the procedure, and the hand-written result casts with the inferred result types.
- Compared by script every column of `kysely.models.ts` with the columns of a migrated database: missing columns, nullability and base type.
- Compared the database check constraints with the Zod enums by reading.
- Wrote five specs for the suspicions that could be run. Each contains a control that passes and at least one test that fails today.

## 2. Business invariants checked

| Invariant                                                             | Where enforced                                           | Result                                                                                                                                                         |
| --------------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A field the client sends is known to the schema                       | Zod input objects                                        | Holds for all typed calls. Calls typed `any` were read by hand: events, shifts and donation pages hold; the activity and companies calls were only partly read |
| A partial update does not reset fields it leaves out                  | `Update*Obj`; defaults declared again without `.default` | Holds                                                                                                                                                          |
| An emptied field clears the stored value                              | `optionalIdSchema`, `removableDate`, `emptyToNull`       | Holds where checked (tasks, teams, people, join codes, delivery requests, events)                                                                              |
| Zod enums equal the database check constraints                        | check constraints                                        | Holds for tasks, turfs, knocks, deliveries, people, facts, jurisdictions, forms, events, receipts and connections                                              |
| The Kysely models match the database columns                          | `kysely.models.ts`                                       | Columns and nullability match. Six `bigint` columns are typed `number` although the driver returns text; no wrong calculation follows from it                  |
| Calendar dates reach the client without moving a day                  | `dateColumnString`, `withDateText`                       | Holds for campaigns, donation periods, the pledge list and the donor portal                                                                                    |
| A caller limited to one campaign is refused only for another campaign | `collectCampaignIds` in `trpc.ts`                        | Broken, A07-1                                                                                                                                                  |
| Every signed-in person may manage their own account                   | `VIEWER_ALLOWED_MUTATIONS` in `trpc.ts`                  | Broken for Viewers, A07-2                                                                                                                                      |
| A server limit is known to the client, or its refusal is explained    | forms use the shared schemas                             | Broken for inbox attachments and recipients (A07-3, A07-4) and one form field (A07-7)                                                                          |
| Text shown to the public is labelled as public                        | the editors                                              | Broken for donation pages, A07-5                                                                                                                               |

## 3. Findings

### A07-1 An Editor cannot save a smart list whose rule contains the word "campaign"

- **Severity / status:** P2, reproduced. Not previously known.
- **Where:** `apps/backend/src/trpc.ts:233` (`collectCampaignIds`), `apps/backend/src/trpc.ts:383`, `apps/frontend/src/app/experiences/lists/ui/list-form.ts:730`
- **What happens:** For callers limited to one campaign, the server looks for campaign ids in the request. Below depth 4 it stops looking at keys and tests whether the remaining JSON text contains the letters "ampaign". List rules are at that depth, so a rule value such as the tag "Campaign volunteer" is treated as a foreign campaign id. The save is refused with "You can only work in your assigned campaign." Admins and Owners are not affected.
- **Trigger:** An Editor builds a smart list with the rule tag = "Campaign volunteer" and presses Save. The match count on the same page works.
- **Evidence:** The spec sends the same request with and without the word.
- **Attempts to disprove:** The check runs on the raw input, before Zod. No caller moves the rules to a shallower place. The comment on the function describes an id that was not looked at; it does not intend to refuse values.
- **Reproduction:** `apps/backend/src/app/lib/campaign-word-in-rules.audit07.spec.ts`: 1 failed, 1 passed. `promise rejected "TRPCError: You can only work in your assigned campaign." instead of resolving`, thrown at `src/trpc.ts:383`.
- **Regression test:** the same spec, plus nested filter groups and the conditions of an automation.
- **Repair:** Look for the real key names at every depth, without recursion limits, and drop the text test.

### A07-2 A Viewer is refused changes to their own account that the app offers them

- **Severity / status:** P2, reproduced for three procedures; the others are confirmed by reading. Not previously known.
- **Where:** `apps/backend/src/trpc.ts:269`, `apps/backend/src/trpc.ts:357`, `apps/frontend/src/app/layout/navbar/navbar.ts:334`, `apps/frontend/src/app/layout/navbar/navbar.ts:352`, `apps/frontend/src/app/auth/signin-page/signin-page.ts:342`, `apps/frontend/src/app/experiences/settings/personal-settings-dialog/personal-settings-dialog.ts:271`, `apps/frontend/src/app/experiences/profile/profile-page.ts:337`, `apps/frontend/src/app/layout/tour/tour.service.ts:187`
- **What happens:** Viewers may call only the mutations in a short list. These actions on their own account are not in it and end with "Viewers are not allowed to make changes.":
  - marking one or all notifications as read, so the number on the bell never goes down;
  - skipping the passkey question at sign-in. The refusal is not shown and nothing is stored, so the question returns at every password sign-in. Setting up a passkey there is refused too;
  - the notification switches in Personal settings. They flip back, so a Viewer cannot turn off mention emails;
  - uploading or removing their picture, and storing the progress of the tour.
- **Trigger:** A Viewer opens a notification, or signs in with a password, or switches off an email notification.
- **Evidence:** The comment above the list says it holds "the viewer acting on their own account rather than on workspace data", which describes these actions as well.
- **Attempts to disprove:** The name and email fields are disabled on purpose for Viewers; the controls above are not. Viewers do receive mention notifications and emails (`mentions-util.ts`). The help articles describe these settings for everybody.
- **Reproduction:** `apps/backend/src/app/lib/viewer-own-account.audit07.spec.ts`: 3 failed, 1 passed. `TRPCError: Viewers are not allowed to make changes.` at `src/trpc.ts:357`.
- **Regression test:** the same spec, and the role matrix spec.
- **Repair:** Add the own-account mutations to the list. For `updateUserProfile`, allow a Viewer only their own notification preferences.

### A07-3 An inbox email with more than 10 attachments can never be sent, and nothing says why

- **Severity / status:** P3, reproduced. Not previously known.
- **Where:** `apps/backend/src/fastify.server.ts:106`, `apps/backend/src/app/modules/emails/routes/emails-api.route.ts:784`, `apps/frontend/src/app/experiences/emails/ui/email-compose/email-compose.ts:446`, `apps/frontend/src/app/experiences/emails/services/store/email-actions.store.ts:334`
- **What happens:** The server accepts at most 10 files in one request. The composer accepts any number and only knows the size limit. The answer is 413 with a general text, and the composer shows "Could not send the email. Please try again." Trying again always fails. The message stays open, so nothing is lost.
- **Trigger:** A staff member attaches 11 small photos to a reply and presses Send.
- **Attempts to disprove:** The route translates only the "file too large" error. The composer has no count check, and the help article names no limit.
- **Reproduction:** `apps/backend/src/app/modules/emails/routes/many-attachments.audit07.spec.ts`: 1 failed (11 files), 1 passed (10 files). `expected '413 {"status":"fail","data":{"code":"REQUEST_REFUSED"…' to match /No email dispatch method configured|…/i`.
- **Regression test:** the same spec, and a composer test for the limit.
- **Repair:** Share one constant between route and composer, refuse the extra file in the composer with its reason, and translate the file-count error in the route.

### A07-4 The composer hides the server's reason when a send is refused as invalid

- **Severity / status:** P3, reproduced. Not previously known.
- **Where:** `apps/backend/src/app/modules/emails/routes/emails-api.route.ts:182`, `apps/backend/src/app/plugins/jsend-error-handler.plugin.ts:47`, `apps/frontend/src/app/services/api/user-message.ts:151`, `apps/frontend/src/app/experiences/emails/services/store/email-actions.store.ts:334`
- **What happens:** A `BadRequestError` thrown in the send route is answered in the JSend "fail" shape. The client shows the text of the "error" shape only. With more than 100 addresses in one field, the server's sentence naming the field and the limit is replaced by "Could not send the email. Please try again."
- **Trigger:** A staff member pastes 101 addresses in Bcc and presses Send.
- **Attempts to disprove:** The composer checks the form of each address but not their number. Refusals the route writes itself use the "error" shape and are shown, which is the control.
- **Reproduction:** `apps/frontend/src/app/experiences/emails/services/send-refusal.audit07.spec.ts`: 1 failed, 1 passed. `expected 'Could not send the email. Please try again.' to be 'The "bcc" field must be a list of up to 100 email addresses.'`
- **Regression test:** the same spec.
- **Repair:** Let `getUserErrorMessage` show the message of a JSend "fail" answer, and check the number of recipients in the composer.

### A07-5 The donation page editor calls the description an internal note, but donors can read it

- **Severity / status:** P2, reproduced (the label) and confirmed by reading (the public page). Not previously known.
- **Where:** `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.html:152`, `apps/backend/src/app/modules/web-forms/routes/web-forms-public.route.ts:608`, `apps/backend/src/app/modules/web-forms/routes/web-forms-public.route.ts:999`
- **What happens:** The empty Description field shows "Internal note about this donation page...". The stored text is printed under the title of the public page `/d/:slug`. A staff member who believes the field publishes a private remark.
- **Trigger:** A staff member creates a donation page, types a remark for colleagues in Description and publishes it.
- **Attempts to disprove:** The route prints the description for every published donation page and nothing removes it. The preview beside the form does show the text, which reduces the risk but contradicts the field.
- **Reproduction:** `apps/frontend/src/app/experiences/fundraising/ui/public-description.audit07.spec.ts`, "does not call the public text an internal note": `expected 'Internal note about this donation page...' not to match /internal/i`.
- **Regression test:** the same spec.
- **Repair:** Change the hint to say that donors see this text.

### A07-6 Volunteers on one wifi address can reach the canvassing request limit

- **Severity / status:** P3, confirmed by reading; not run with many phones. Not previously known.
- **Where:** `apps/backend/src/app/modules/canvassing/routes/canvass-public.route.ts:32`, `apps/backend/src/app/modules/companion-access/routes/companion-public.route.ts:38`, `apps/companion/src/app/canvass/canvass-list.ts:37`, `apps/companion/src/app/canvass/canvass-store.ts:460`
- **What happens:** The canvassing routes allow 120 requests a minute for one address. An open phone sends about two a minute (refresh and location), plus those for opening the turf and sending results. About 50 to 60 phones on one address use the whole limit, and the rest get 429: their turf opens late and results wait on the phone. The sign-in routes of the same app were raised to 300 for exactly this reason: "Everyone at a launch on one venue's wifi shares an address … This fits about 100 phones."
- **Trigger:** A launch where about 60 volunteers open their turf on the venue's wifi.
- **Attempts to disprove:** Results are not lost: the phone keeps them and tries again after 5, 15, 30 and 60 seconds. This is why the severity is P3. The client calls 429 "the per-device rate limit", but the counter is per address.
- **Reproduction:** none. The numbers are computed from the constants.
- **Regression test:** 100 phones at the normal rate from one address are all answered.
- **Repair:** Count per device session, or raise the limit to fit the same number of phones as the sign-in routes.

### A07-7 A donation page description over 500 characters is refused without a reason

- **Severity / status:** P3, reproduced. Not previously known.
- **Where:** `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.html:148`, `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.ts:336`, `libs/common/src/lib/schemas/web-forms.schema.ts:72`
- **What happens:** Saving says "Check the highlighted fields before saving.", but the description is not highlighted and shows no error. Name and redirect address do. The user is not told which field or limit is meant.
- **Trigger:** A staff member pastes a 600-character description and presses Save.
- **Attempts to disprove:** The field has no character limit or counter. The other forms use the shared text area, which shows its errors.
- **Reproduction:** `apps/frontend/src/app/experiences/fundraising/ui/public-description.audit07.spec.ts`, "says what is wrong with a description that is too long": the page text does not contain "is too long". The control with a long name passes.
- **Regression test:** the same spec.
- **Repair:** Show the errors of this field as for the name, or use the shared text area.

## 4. Rejected suspicions

- Task, team, join code and delivery inputs that accept `''` for an id: turned into null before the database.
- `from_email` sent as `''`: the composer sends null.
- A stored `date` shown one day early: converted to text in the campaign, period, pledge list and portal reads. The person's pledge read sends an instant, but no page shows that date.
- `bigint` sizes arriving as text: every use converts them or divides, which converts them.
- Do-not-contact check failing on addresses with a display name: the composer sends bare addresses.
- Long values in tasks made from an email: the dialog validates with the shared schema and shows the error.
- Donor portal, public form, public event and companion client types: match what the server returns.
- Google and Microsoft sync casts, domain id type, Zapier field names: no effect or matching.
- Large read inputs in the address: the client can send queries as POST.
- Redrawing an area outline above the 1 MiB request limit: needs an outline of more than about 25,000 points. Too rare to report.
- Newsletter templates above 500,000 characters: already listed as open in the repair report.
- Gifts above the `integer` limit: the schema records this as an open product decision.

## 5. Coverage ledger

| Area                                                                                       | Depth   | Note                                                                      |
| ------------------------------------------------------------------------------------------ | ------- | ------------------------------------------------------------------------- |
| Shared Zod schemas                                                                         | full    | All non-spec files read                                                   |
| tRPC routers and `trpc.ts`                                                                 | full    | First part of the emails router skimmed; sync routers read as a diff      |
| Client calls against input types                                                           | full    | By script, 422 calls; untyped calls by hand                               |
| Result types and casts                                                                     | partial | By script; results of generic controllers are typed `{}` and were sampled |
| Kysely models against the database                                                         | full    | By script on a migrated database                                          |
| Check constraints against enums                                                            | full    | By reading                                                                |
| Public forms, events, volunteer events, donor portal, companion, canvassing, Zapier routes | full    | With their clients                                                        |
| File, export, import, newsletter image and unsubscribe routes                              | full    |                                                                           |
| Inbox REST routes                                                                          | partial | The provider dispatch part of the send route was not read                 |
| Edge workers                                                                               | partial | `go-edge` and `pplforms-edge` read; `uptime-edge` not                     |
| Provider webhooks                                                                          | skimmed | Limits and status handling only                                           |
| Frontend forms                                                                             | partial | Those with untyped data or without the shared schema                      |

## 6. Not examined and limits

- Not read: the Google and Microsoft callback routes, the tenant approval route, the Stripe billing and donation webhooks, `infra/uptime-edge`.
- Server lists cut at a fixed length were listed by search but not checked page by page for a notice.
- No browser and no running server were used. No whole test suite, build or lint was run.
- The local database is Postgres 18; production is 16.
