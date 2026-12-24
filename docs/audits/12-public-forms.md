# 12 - Public forms, events and registration

Audited commit: 6cc9539ea. Date: 2026-12-23. No existing file was changed.

## 1. Scope and method

Scope: `modules/web-forms`, `modules/events`, `modules/volunteer-events`, the submission side of the public donation pages, `lib/public-*.ts`, the public pages `/f`, `/e`, `/v`, `/volunteer` and `/d`, the form, event, shift and donation page editors, the embed snippets and `infra/pplforms-edge`.

Method: the rules were listed first. Each submission was then followed from the browser through the edge worker and the route to the stored rows, jobs and emails. Every suspicion was checked against the code, the existing specs, the December repair report and the settled owner decisions. All seven findings have a spec with a passing control. Finding numbers in the specs are the ones used here.

There was no network and no browser. Statements about a page come from its code or from the HTML that the server returns.

Result: no P0 or P1 defect was found. There are three P2 and four P3.

The product has no paid registration (ticket prices are information, as the Help Center says), no waitlist, no self-service cancellation or change of a registration, and no calendar files. Those items of the brief have no code to audit.

## 2. Business invariants checked

"Holds" means that the code was read and no counterexample was found. It does not mean that a new test was run for it.

| Invariant                                                                            | Where enforced                                              | Result                                                                  |
| ------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ----------------------------------------------------------------------- |
| A submission reaches only the workspace of its own address                           | edge worker forces `?t=`, `lib/public-tenant.ts`            | Holds                                                                   |
| One email address is one person, also when two submissions of a form arrive together | `insertPerson` with `ON CONFLICT` in the web forms repo     | Holds for forms. Open item in the repair report for events and sign-ups |
| A visitor cannot overwrite or move an existing person                                | `linkExistingPerson`, `rsvpPublic`, `signupVolunteerPublic` | Holds                                                                   |
| A required field is required on the server as well                                   | `assertRequiredFieldsPresent`, `readPublicEventAnswers`     | Holds for forms, events and shifts; see section 4 for donation pages    |
| An event or shift never takes more people than its capacity                          | `lockEvent` before the count, in one transaction            | Holds                                                                   |
| A cancelled registration frees its seat and can come back                            | `EventsRepo.addRegistration`, `takePlace`                   | Holds                                                                   |
| Each person gets at most one reminder for one start time                             | `lib/jobs/reminder-jobs.ts`                                 | Holds                                                                   |
| A person and everything written for them is saved whole or not at all                | one transaction in each public service                      | Holds; a swallowed database error inside it is an open item             |
| Draft, archived and closed forms take nothing                                        | `loadPublishedForm`, `assertCampaignOpen`                   | Holds                                                                   |
| Consent is stored for the campaign of the form only, and an unsubscribe is kept      | `recordFormConsent`                                         | Holds; the advice shown is wrong: **A12-6**                             |
| A person who submits joins the lists chosen on the form and stays there              | `addToTargetLists`                                          | **Fails for smart lists and household lists: A12-1**                    |
| An eligible donor can give on the public donation page                               | `checkEligibility`, `renderFormHtml`                        | **Fails by country and by spelling of the province: A12-2, A12-3**      |
| The Help Center states the residence rule that the server applies                    | `engagement.ts`, `donations.service.ts`                     | **Fails: A12-4**                                                        |
| A page that shows a form accepts it                                                  | `getPublicFormBySlug` and `submitFormPublic`                | **Fails after a move to the Free plan: A12-5**                          |
| The check-in time belongs to someone who is checked in                               | `EventsController.changeRegistration`                       | **Fails for "No show" and "Cancelled": A12-7**                          |
| Thank-you email and staff alert of a donation wait for the payment                   | held job, `releaseHeldFormMail`                             | Holds                                                                   |
| Event times are the workspace's clock in the editor, on the page and in emails       | `typed-times.ts`, `publicWorkspaceTimeZone`                 | Holds                                                                   |

## 3. Findings

### A12-1 A form can add its responses to a smart list or a household list, and the people are then lost from it

- Severity: P2. Status: reproduced. Previously known: no.
- Where: `apps/frontend/src/app/experiences/forms/ui/forms-page.ts:453`, `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.ts:426`, `apps/backend/src/app/modules/web-forms/repositories/web-forms.repo.ts:132`, `apps/backend/src/app/modules/lists/controller.ts:234`
- What happens: "Add responses to a list" shows every list, including the two built-in smart lists "All Subscribers" and "All Volunteers", smart lists made by staff, and lists of households. The server accepts any list of the workspace. On a smart list, each visitor is added by hand and the automation "joined a list" starts. The next refresh deletes all members and writes only those who match the rules, so the visitor is gone. On a household list the row is stored in the table for people, and the list never shows it.
- Trigger: Staff choose "All Volunteers" (or any smart list) under Audience on a form or a donation page. Visitors submit. The list is refreshed when it is read and more than a day old, and always before a newsletter to it is sent.
- Evidence: the automation step "Add to list" and the CSV import both refuse these two kinds of list, and the comment in `workflows.handlers.ts` gives the reason: "hand-adding a row would be overwritten by the next refresh". Forms have no such check in the page or on the server.
- Attempts to disprove: `saveScannedMembers` keeps no hand-added rows. The chosen list gets no label "smart" on the form. A visitor stays only if they match the rules for another reason. Nothing warns staff: the form shows the list as chosen and the Responses tab is complete, which is also the way to recover.
- Reproduction: `apps/backend/src/app/modules/web-forms/form-target-list-kind.audit12.spec.ts`. Output: `expected { saved: 'saved', stillOnTheList: +0 } to not deeply equal { saved: 'saved', stillOnTheList: +0 }`. The control with a static list passes.
- Suggested regression test: the same spec, and a page test that the pickers offer only static lists of people.
- Direction of repair: filter both pickers as the automation editor does (`!is_dynamic && object === 'people'`), and refuse other lists in `syncTargetLists`.

### A12-2 The donation page offers four countries, so a workspace that accepts donors only from another country can receive no online gift

- Severity: P2. Status: reproduced. Previously known: no.
- Where: `apps/backend/src/app/modules/web-forms/routes/web-forms-public.route.ts:1108`, `apps/frontend/src/app/experiences/fundraising/ui/fundraising-form.ts:188`, `apps/frontend/src/app/experiences/settings/donations/parts/donations-residency-card.ts:48`, `apps/frontend/src/app/experiences/events/ui/public-event.ts:60`
- What happens: the required country field of the donation page and of its embed code has the choices Canada, United States, United Kingdom and Australia. Stripe onboarding accepts 19 countries, and the residence settings offer 11, among them New Zealand, France, Germany, India, Italy, Spain and the Netherlands. If such a workspace restricts donors to its own country, every choice on its page is refused. Without the restriction, a donor there must choose a wrong country, and that country is stored with the gift.
- Trigger: An administrator restricts donors to New Zealand. A donor in New Zealand opens the donation page.
- Evidence: the spec gives once with every country that the page offers. All four are refused.
- Attempts to disprove: the options are fixed text and do not depend on the settings. The country of the card or of the billing address is not used for the check, which runs before the payment page opens. The only ways round are an own form that posts to the API, or removing the restriction. Severity is P2 because Canada, the United States, the United Kingdom and Australia work.
- Reproduction: `apps/backend/src/app/modules/web-forms/routes/donation-page-countries.audit12.spec.ts`. Output: `expected { …(4) } to match object { NZ: 'saved' }`, with `"Donor must reside in one of the allowed countries: NZ."` for AU, CA, GB and US. The control with Canada passes.
- Suggested regression test: the same spec for every country that the residence settings offer.
- Direction of repair: one shared list of countries for the settings, the donation page, the embed code and the event page. With a restriction, offer the allowed countries.

### A12-3 A donor who writes the name of the province instead of its code is refused

- Severity: P2. Status: reproduced. Previously known: no.
- Where: `apps/backend/src/app/modules/donations/services/donations.service.ts:140`, `apps/backend/src/app/modules/web-forms/routes/web-forms-public.route.ts:1123`
- What happens: "State / Province" is a free text field. With donors restricted to Ontario, a donor in Ontario who writes "Ontario" is told "Donor must reside in one of the allowed provinces/states: ON." The gift is not started.
- Trigger: the residence restriction is on with at least one province or state (the settings page proposes Ontario), and a donor writes the name.
- Evidence: `regionCodeMatchesState` compares the text with the code only. The country has the matching correction: `normalizeCountryCode` turns "Canada" into "CA", and its comment says that comparing a name with a list of codes "refused every such donor".
- Attempts to disprove: the field has the hint "E.g. ON or NY" and the message contains the code, so a careful donor can try again. That is why this is not P1. No code between the page and the check changes the text. For Germany, France and India the donor would have to know codes such as "BY".
- Reproduction: `apps/backend/src/app/modules/web-forms/donor-province-name.audit12.spec.ts`, "accepts a donor in Ontario who writes "Ontario"". Output: `Expected: "saved"`, `Received: "Donor must reside in one of the allowed provinces/states: ON."` The control accepts "ON" and refuses "QC".
- Suggested regression test: the same spec with a name in every list of regions, in upper and lower case.
- Direction of repair: turn a known name into its code with the shared region lists before the comparison, or offer a choice of regions for the countries that have a list.

### A12-4 The Help Center states the opposite of the residence rule for a second allowed country

- Severity: P3. Status: reproduced. Previously known: no. The rule itself is known and deliberate (REVIEW6, and a test in `donations/controller.spec.ts`); the Help Center text was not in any report.
- Where: `libs/common/src/lib/help/articles/engagement.ts:91`, `apps/backend/src/app/modules/donations/services/donations.service.ts:451`
- What happens: the article says "Allowing Canada and Ontario alongside the United Kingdom accepts every UK donor". The server refuses every UK donor with "Donor must reside in one of the allowed provinces/states: ON."
- Trigger: An administrator follows the article and allows Canada, Ontario and the United Kingdom.
- Evidence: a donor whose country has no region on the list is refused on purpose; the comment above the check says so.
- Attempts to disprove: the settings card does not mention the rule, so the article is the only explanation an administrator has.
- Reproduction: `donor-province-name.audit12.spec.ts`, "accepts a UK donor when Canada (Ontario) and the UK are allowed, as the Help Center states". Same received message as A12-3.
- Suggested regression test: keep the test for the rule that the owner chooses, and remove the other.
- Direction of repair: the owner decides which of the two is right. If the server is right, correct the article and say it on the settings card.

### A12-5 After a move to the Free plan a published form still opens, then refuses the visitor with a message for staff

- Severity: P3. Status: reproduced. Previously known: no.
- Where: `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:223`, `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:687`, `apps/backend/src/app/lib/plan-gate.ts:31`
- What happens: the page of the form opens as usual. After the visitor has filled it in, the answer is "Forms requires the Grassroots plan or higher. Upgrade on the Billing page to unlock it." The answers are not saved. The donation page does the same.
- Trigger: a workspace with published forms moves to Free, or its subscription ends. A visitor submits a form.
- Evidence: the plan is checked on submission only. The refusal on submission is deliberate; showing the form as open and showing the public a message about the workspace's billing are not consistent with the "closed" page that exists for archived forms.
- Attempts to disprove: administrators are warned before a downgrade, but the visitor is not. The route passes the message of a 403 to the visitor unchanged.
- Reproduction: `apps/backend/src/app/modules/web-forms/downgraded-form.audit12.spec.ts`. Output: `expected { page: 'open', …(1) } to not deeply equal { page: 'open', …(1) }`. The control on a paid plan passes.
- Suggested regression test: the same spec, and one for the donation page.
- Direction of repair: answer `closed` in `getPublicFormBySlug` and on `/d/:slug` when the plan has no forms, and use visitor text on submission.

### A12-6 A confirmation link tells someone who unsubscribed to sign up again, but signing up again does nothing

- Severity: P3. Status: reproduced. Previously known: no. The message was added by the recent repair.
- Where: `apps/backend/src/app/modules/web-forms/services/public-submission.service.ts:613`, `apps/backend/src/app/modules/web-forms/services/public-submission.writes.ts:212`
- What happens: with double opt-in, a person who confirmed and later unsubscribed opens the old link and reads "To receive these emails, sign up again." They submit the form again and see the thank-you page. No confirmation link is sent and they stay unsubscribed. Neither they nor staff are told.
- Trigger: the old link is opened within its seven days, after an unsubscribe.
- Evidence: `recordFormConsent` sends a link only for a new or a pending subscription. Keeping "unsubscribed" on a repeated submission is a deliberate protection, because anyone can type an address. The advice does not fit that rule.
- Attempts to disprove: staff can subscribe the person again on their profile. The advice is right for the other case it covers, an address that no person has any more.
- Reproduction: `apps/backend/src/app/modules/web-forms/sign-up-again.audit12.spec.ts`. Output: `expected 1 to be 2`. The control, a person who has not confirmed yet, gets a second link.
- Suggested regression test: the same spec.
- Direction of repair: with double opt-in, send the link to an unsubscribed person as well and let the click subscribe them, which proves that the address is theirs. Otherwise tell them to contact the organization.

### A12-7 The check-in time stays when a wrong check-in is changed to "No show" or "Cancelled"

- Severity: P3. Status: reproduced. Previously known: no.
- Where: `apps/backend/src/app/modules/events/controller.ts:634`
- What happens: the attendee list, the person's Events tab and the attendee CSV show a check-in time for someone marked "No show".
- Trigger: Staff press "Check in" for the wrong person, then choose "No show" in the status list.
- Evidence: the time is removed only when the status goes back to "Registered".
- Attempts to disprove: attendance counts use the status, so they are right. Choosing "Registered" first and "No show" after it removes the time.
- Reproduction: `apps/backend/src/app/modules/events/check-in-time.audit12.spec.ts`. Output: `expected { status: 'no_show', …(1) } to deeply equal { status: 'no_show', …(1) }`, with a stored `checked_in_at` where null was expected. The control with "Registered" passes.
- Suggested regression test: the same spec.
- Direction of repair: remove the time whenever the new status is not "attended".

## 4. Rejected suspicions

- 30 donation checkouts an hour for one workspace can stop real donors during an appeal: deliberate protection against card testing, stated in the Help Center, and the donor is told that nothing was charged. The owner may want to review the number, since the page now also has a bot check.
- 30 form submissions an hour, and 5 a minute, from one internet address, against 60 an hour for events: the visitor gets a clear message, nothing is lost silently, and the hourly limit is documented. At a venue with one shared address a sign-up form reaches it sooner than an event page.
- The iframe embed is blocked by `frame-ancestors 'none'`: that header is on the API only. The iframe loads the `/f` page from the pplforms host, whose worker and app set no such header. Donation pages have no iframe code.
- The embed code of a donation page has no bot check, so it is refused: the server answers with a page that carries the donor's answers and runs the check.
- `form-action 'self'` stops the redirect to Stripe: the page submits with a script and then changes the address itself.
- Required "mobile" and "notes" of a donation page are not checked on the server: the hosted page marks them required, and the embed code leaves them out. Only a hand-made request can omit them.
- Households made by a form are never looked up on the map: `HouseholdRepo.add` queues the lookup.
- The generic delete of a form removes a published form with its responses: no page calls it. All delete buttons use the guarded `deleteDraft`.
- Double submission creates two people or two gifts: the insert decides who is first; a second checkout is only an unpaid page.
- A field removed from the form while a visitor fills it: its answer is dropped as documented. A field made required meanwhile is refused with its name, and the typed answers stay on the page.
- Lowering the capacity below the number of registrations: nobody is removed and nobody else can register.
- Merging two people registered for the same event: `merge-status-rows.ts` keeps one row with the stronger status and the earlier check-in.
- Saving one roster row loses hours typed in another: `showRoster` keeps typed values.
- Volunteer sign-ups file new people under an archived campaign: the setting that is read names the office, which sign-up creates and no code changes.
- A public registration is missing from the event's Activity tab: registrations added by staff are stored under the registration as well, so the tab is consistent.

Known open items of the repair report were seen again and not counted: the missing `ON CONFLICT` for a new person who registers for two events at the same moment, and a database error inside an announcement that leaves the transaction unusable.

## 5. Coverage ledger

| Area                                                                                | Depth     | Note                                       |
| ----------------------------------------------------------------------------------- | --------- | ------------------------------------------ |
| `modules/web-forms` controller, services, repositories, routes, turnstile           | full read | Style sheet text of the HTML pages skimmed |
| `modules/events` controller, repositories, routes                                   | full read |                                            |
| `modules/volunteer-events` controller, repositories, routes                         | full read |                                            |
| `lib/public-*.ts`, `reminder-jobs.ts`, `edge-visitor.ts`, `durable-rate-limiter.ts` | full read |                                            |
| Notification handlers for forms, events and shifts                                  | full read |                                            |
| `submitted-address.ts` and its subscriber                                           | full read |                                            |
| Donation submission: eligibility and both checkouts                                 | full read | Recording of payments belongs to audit 03  |
| Public pages `/f`, `/e`, `/v`, `/volunteer`                                         | full read | Code only, not in a browser                |
| Forms page, form view, donation page editor                                         | full read | Donation page template partial             |
| Event form and view, shift form and view                                            | full read | Shift form template partial                |
| `infra/pplforms-edge`                                                               | full read |                                            |
| Smart list refresh                                                                  | partial   | Only what happens to members               |
| Merge of registrations, shifts and submissions                                      | partial   | The functions for these tables             |
| Repair diff for the scope                                                           | partial   | Backend and editors read; specs skimmed    |
| Events and shifts grids                                                             | skimmed   | Audit 10 covers the grid                   |

## 6. Not examined and limits

- No page was opened in a browser, so layout, focus and screen readers were not checked.
- Turnstile and Stripe were not called. The behaviour of the Stripe payment page is taken from the code that opens it.
- The deployed Cloudflare configuration was not seen; only the worker source and `wrangler.toml` were read.
- Behaviour under load, and lock order between a merge of people and a registration at the same moment, were reasoned about and not tested.
- The API with a workspace key was read, not tested.
