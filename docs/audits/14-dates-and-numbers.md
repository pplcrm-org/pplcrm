# Audit 14: dates, time zones, text comparison and numbers

Base commit: 6cc9539ea. `BE` = `apps/backend/src/app`, `FE` = `apps/frontend/src/app`, `COMMON` = `libs/common/src/lib`.

## 1. Scope and method

- Read the shared helpers for time, money, phone numbers and CSV files, and every place in the server that cuts, groups or
  prints a date (found with a text search for `toISOString().slice`, `::date`, `to_char`, `current_date`, `getUTC…`,
  `getFullYear`, `toLocale…`). Read the same searches for the desktop app and the companion.
- The server runs with `TZ=UTC` (`apps/backend/Dockerfile:56`). The workspace zone is the setting `organization.timezone`.
- The rule used to judge pages is the owner decision "all pages use the workspace time zone, with a label". The comment in
  `FE/shared/services/date-format.service.ts` and the Help article on settings say the same.
- Eleven specs named `*.audit14.spec.ts` were written and run. Each contains at least one control that passes. The tests
  that describe the correct behaviour fail today.
- Newly traced: the time zone path of newsletters, the address keys, the task import dates, the phone helper, the deletion
  emails, the dashboard chart. The repaired paths for events, shifts, task due dates and contribution periods were read again.

## 2. Business invariants checked

| Invariant                                                                          | Where enforced                                                           | Result                                                          |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Midnight and wall-clock times are converted correctly when the clocks change       | `BE/lib/local-time.ts`, `COMMON/zoned-time.ts`                           | Holds (read)                                                    |
| A time typed on a page is a time in the workspace zone, and is shown with the zone | `FE/shared/typed-times.ts` for events and shifts                         | Holds there. Broken for newsletters: A14-1. Other pages: A14-13 |
| A due date is one calendar day everywhere                                          | `FE/experiences/tasks/services/task-due-date.ts`                         | Holds in the app. The daily email misses imported tasks: A14-7  |
| A date in an imported file is read day first                                       | `BE/modules/tasks/controller.ts`                                         | Broken for short years and dates with a time: A14-6             |
| Receipts, tax years and limit periods use one zone                                 | `BE/modules/donations/donation-time.ts`                                  | Holds, but the zone is always Toronto: A14-3                    |
| The gift day that staff type is the day everybody sees                             | `parseGiftDate`, `donations-grid.ts`                                     | Holds on receipts. Broken on pages in New Zealand: A14-9        |
| Working hours count in the workspace zone                                          | `COMMON/sla.ts`                                                          | Holds. An end before the start counts as zero: A14-5            |
| One address is one household                                                       | `BE/lib/address-normalize.ts`                                            | Broken for accents and postal codes: A14-2                      |
| Different addresses have different coordinates                                     | `BE/lib/gis/geocode-cache.ts`                                            | Broken for addresses in another alphabet: A14-4                 |
| A phone number is only changed to the international form when that is certain      | `COMMON/phone.ts`                                                        | Broken: A14-8                                                   |
| Money is held in whole cents and rounded once                                      | `COMMON/money.ts`, `donation-amount.ts`, `FE/shared/dollars-to-cents.ts` | Holds. All supported currencies have two decimals               |
| Record ids are not changed to numbers                                              | search for `Number(...id)` and `parseInt(...id)`                         | Holds in what was read (see Rejected)                           |

## 3. Findings

### A14-1 The send time of a newsletter is read and shown in the zone of the browser, and no zone is named

- **Severity:** P2. **Status:** reproduced. The missing label is in REVIEW8 (COM-19). That the time itself is in the wrong
  zone was not recorded there.
- **Where:** `FE/experiences/newsletters/ui/newsletter-add.helpers.ts:144` (`scheduledMoment`), `:156`, `:220`;
  `newsletter-add.ts:736`; `newsletter-detail.ts:768`; `newsletters-page.html:143`, `:145`, `:147`.
- **What happens:** "9:00" typed on the review step means 9:00 on the clock of that computer. The confirmation, the list and
  the report also use the clock of the computer that shows them. The app names no zone in any of these places. The newsletter
  is sent at a different hour than the workspace clock says, and two colleagues see two different times.
- **Trigger:** A staff member whose computer is in another zone than the workspace (travelling, or working in another
  province) schedules a newsletter.
- **Evidence:** Workspace in Vancouver, browser in Toronto: 9:00 on 1 March 2027 is stored as 14:00 UTC, which is 6:00 in
  Vancouver. The list shows "12:00 PM" for a newsletter that is sent at 9:00 in Vancouver.
- **Attempts to disprove:** Looked for a conversion on the server (the date arrives as an instant, so none is possible), and
  for a zone in the text of the confirmation, the review step and the toast. Events and shifts were repaired for the same
  fault; newsletters were not.
- **Reproduction:** `FE/experiences/newsletters/ui/newsletter-time-zone.audit14.spec.ts`. Failure:
  `expected '2027-03-01T14:00:00.000Z' to be '2027-03-01T17:00:00.000Z'`, and the list text does not contain
  `Mar 1, 9:00 AM`.
- **Regression test:** the same spec.
- **Direction of repair:** convert with the helpers that events use, format with `DateFormatService.formatDateTime`, and name
  the zone beside the time field.

### A14-2 The same address written with or without accents, or with or without the space in the postal code, makes two households

- **Severity:** P2. **Status:** reproduced. Not known before.
- **Where:** `BE/lib/address-normalize.ts:5` (`norm`); used by `BE/modules/households/submitted-address.ts:57`,
  `households.service.ts:135`, `households-import.stages.ts:139`, `persons-import.stages.ts:179`.
- **What happens:** The key that decides whether two addresses are the same replaces every character outside a to z and 0 to 9
  with a space. "Montréal" becomes "montr al" and "Montreal" stays "montreal". The postal code keeps its space, so
  "H2X 1Y4" and "H2X1Y4" differ too. The second spelling creates a second household. The search for duplicate households
  uses the same key, so it does not list the pair.
- **Trigger:** A file from another system is imported, or a visitor sends a web form, with the other spelling. Both are common
  in Quebec, and the second is common in all of Canada.
- **Evidence:** Keys `12 main street montr al qc h2x 1y4 ca` and `12 main street montreal qc h2x 1y4 ca`.
- **Attempts to disprove:** Looked for a change of the postal code before saving or importing: there is none. Looked for a
  second comparison in the duplicate search: `duplicate-maintenance.service.ts:241` groups by the same key. Staff can
  merge the two households by hand, so the damage is limited.
- **Reproduction:** `BE/modules/households/address-spelling.audit14.spec.ts` (tests 2 and 3). Failure:
  `expected '3' to be '2'` and `expected '5' to be '4'` (household ids).
- **Regression test:** the same spec.
- **Direction of repair:** remove accents the way `slugifyRecordName` does, remove spaces from the postal code, and recompute
  the stored keys (the job `recompute_address_fingerprints` exists).

### A14-3 The tax year, receipt date and limit period of a gift use Toronto time in every workspace

- **Severity:** P2. **Status:** reproduced. **Known:** REVIEW9 (PAY-3) advised a zone for each workspace, and
  `donation-time.ts` states the present behaviour.
- **Where:** `BE/modules/donations/donation-time.ts:13`; `BE/lib/pdf/pdf-common.ts:143`;
  `BE/modules/donations/repositories/periods.repo.ts:55`.
- **What happens:** In Vancouver, a gift between 21:00 and midnight on 31 December gets a receipt dated 1 January and counts
  in the next tax year and against the next year's limit. In St. John's, a gift in the first 90 minutes of 1 January is
  counted in the old year.
- **Trigger:** An online gift in those hours, in a workspace west or east of Toronto.
- **Evidence:** 22:30 on 31 December 2026 in Vancouver is not found among the gifts of 2026.
- **Attempts to disprove:** Every query and the receipt agree with each other, so there is no contradiction inside the product.
  Nothing reads the setting `organization.timezone`.
- **Reproduction:** `BE/modules/donations/workspace-zone.audit14.spec.ts`. Failure: `expected +0 to be 1` (Vancouver) and
  `expected 1 to be +0` (St. John's).
- **Regression test:** the same spec.
- **Direction of repair:** give the functions of `donation-time.ts` the workspace zone, and store the zone with each issued
  receipt so that a later change of the setting does not change old documents. The owner should confirm the rule first.

### A14-4 Two streets written in another alphabet get the coordinates of the first one

- **Severity:** P3. **Status:** reproduced at the cache. Not known before.
- **Where:** `BE/lib/address-normalize.ts:5`, `:102`; `BE/lib/gis/geocode-cache.ts:49`.
- **What happens:** Letters that are not a to z are removed from the key. For an address in Greek, Cyrillic or Arabic letters
  only the numbers remain. Two streets with the same house number and postal code share one cache entry, so the second
  household is placed on the first street. Such an address also has no household key, so it is never matched.
- **Trigger:** An address in those letters is saved. Greece is in the list of countries with a price for a subscription.
- **Evidence:** "Ερμού 10, 10563" and "Αιόλου 10, 10563" both have the key `10 10563` (without the country).
- **Attempts to disprove:** The cache is read by this key alone, for each workspace. The street is not compared afterwards.
- **Reproduction:** `BE/modules/households/address-spelling.audit14.spec.ts` (test 4). Failure:
  `expected { status: 'success', result: { …(4) } } to be null`.
- **Regression test:** the same spec.
- **Direction of repair:** keep all letters and digits (`\p{L}\p{N}`) after removing accents. Repair together with A14-2.

### A14-5 Working hours that end before they start make every task and email look new

- **Severity:** P3. **Status:** reproduced. Not known before.
- **Where:** `FE/experiences/settings/settings.config.ts:315`, `:322` (free text); `COMMON/schemas/settings.schema.ts:20`
  (any value is accepted); `COMMON/sla.ts:156`.
- **What happens:** With "9:00" and "5:00", or with an evening shift "18:00" to "02:00", the working time is always zero. No
  task or email ever passes its service level, and the automation for a missed service level never starts. The comment in the
  function says a wrong setting must not make work look "permanently fresh".
- **Trigger:** An administrator types the end of the day as "5:00" and saves. No message appears.
- **Evidence:** Four full days give 0 hours. The control with 09:00 to 17:00 gives 32.
- **Attempts to disprove:** Looked for a check in the settings page, the schema, the settings controller and
  `slaPolicyFrom`. There is none. Text such as "5 PM" is handled: elapsed time is used.
- **Reproduction:** `COMMON/sla-hours.audit14.spec.ts`. Failure: `expected 0 to be greater than 0` (two tests).
- **Regression test:** the same spec.
- **Direction of repair:** use time fields and refuse an end that is not after the start, or treat it as the next day.

### A14-6 The task import reads short or timed dates with the month first, and accepts numbers as dates

- **Severity:** P3. **Status:** reproduced. Not known before.
- **Where:** `BE/modules/tasks/controller.ts:103`.
- **What happens:** The import page says "YYYY-MM-DD or DD/MM/YYYY". Any other form goes to `new Date(text)`, which reads the
  month first. "05/06/26" and "05/06/2026 00:00" become 6 May instead of 5 June. "46150", the day number of a spreadsheet,
  becomes the year 46150, and "12" becomes a day in 2001. No row is reported.
- **Trigger:** A file saved by a spreadsheet program with a short date, or with date and time.
- **Evidence:** See the failures below. "05/06/2026" without a time is read correctly.
- **Attempts to disprove:** Looked for a check in the wizard before the upload: the text is sent unchanged. A day above 12
  gives an unreadable date and is reported, so only part of such a file is wrong, which is harder to notice.
- **Reproduction:** `BE/modules/tasks/import-due-date.audit14.spec.ts`. Failures: `expected '2026-05-06' not to be
'2026-05-06'` (twice), `expected '46150-01-01' not to match /^46150/`, `expected '2001-12-01' to be null`.
- **Regression test:** the same spec.
- **Direction of repair:** accept a two-digit year and a time after the date in the same day-first rule, and report everything
  else as unreadable.

### A14-7 The daily email about due tasks leaves out imported tasks on the day they are due

- **Severity:** P3. **Status:** reproduced. Not known before.
- **Where:** `BE/jobs/handlers/notifications.handlers.ts:763`; `BE/modules/tasks/controller.ts:54`, `:83`;
  `BE/lib/jobs/cron-registry.ts:23`.
- **What happens:** The task form stores a due day as midnight UTC, the import stores it as noon. The job lists tasks whose
  time has passed. If the job runs before 12:00 UTC (07:00 in Toronto in winter), a task from a file that is due today is not
  listed. It appears a day late. The hour of the job is not fixed: each run is planned 24 hours after the last one. For the
  same reason, a run in the Toronto evening (after 00:00 UTC) lists the tasks of tomorrow as "due or overdue".
- **Trigger:** Tasks from a file with due dates, and a daily job that runs in the night or early morning.
- **Evidence:** At 08:00 UTC on 23 December the email lists the task from the form and not the one from the file.
- **Attempts to disprove:** Looked for a comparison by calendar day and for the workspace zone in the query: neither is there.
  The printed date is correct for both.
- **Reproduction:** `BE/jobs/handlers/due-tasks-noon.audit14.spec.ts`. Failure: `expected [] to have a length of 1 but got +0`.
- **Regression test:** the same spec.
- **Direction of repair:** store midnight UTC in the import, and compare the calendar day with today in the workspace zone.

### A14-8 Phone numbers from other countries become North American numbers

- **Severity:** P3. **Status:** reproduced in the helper; the effect on a text message is read from the code.
- **Where:** `COMMON/phone.ts:31`. Used at `BE/modules/companion-access/services/access-session.service.ts:453`, `:666`,
  `join.service.ts:107`, `companion-access-lookups.service.ts:65`, `BE/modules/auth/services/profile.service.ts:368`,
  `BE/modules/settings/services/sender-verification.service.ts:53`.
- **What happens:** Every number with ten digits gets "+1". "0412 345 678" (Australia) becomes "+10412345678" and
  "06 12 34 56 78" (France) becomes "+10612345678". No North American number has an area code that starts with 0 or 1. The
  product then offers a code by text to that number. The code cannot arrive. A person without an email address in the record
  has no other way to get the code.
- **Trigger:** A volunteer in Australia or France, whose mobile number is stored the local way, opens a door link.
- **Evidence:** The comment of the function says it "only accepts numbers it can normalize unambiguously".
- **Attempts to disprove:** Looked for a check of the country of the workspace: none. No text was sent, so the answer of the
  provider was not seen.
- **Reproduction:** `COMMON/phone.audit14.spec.ts`. Failure: `expected '+10412345678' to be null`, `expected '+10612345678'
to be null`.
- **Regression test:** the same spec.
- **Direction of repair:** require 2 to 9 as the first digit of the area code and of the exchange.

### A14-9 A gift recorded by hand is shown one day late in New Zealand, and with an hour nobody typed

- **Severity:** P3. **Status:** reproduced. Not known before.
- **Where:** `BE/modules/donations/controller.ts:98`; `FE/experiences/donations/ui/donations-grid.ts:249`; also
  `donation-view.ts:151` and `FE/experiences/persons/ui/person-view.html:203`.
- **What happens:** The typed day is stored as 12:00 UTC. In New Zealand that is 00:00 or 01:00 of the next day, so the gift
  list, the gift page and the page of the person show the next day. In Toronto the list shows the right day with "07:00 AM".
- **Trigger:** Staff in New Zealand record a cheque. The New Zealand dollar is a supported gift currency.
- **Evidence:** 10 December 2026 is shown as "Dec 11, 2026, 01:00 AM".
- **Attempts to disprove:** The receipt prints the correct day, because it uses Toronto time. The comment of `parseGiftDate`
  says noon UTC is the right day "in every timezone the app formats in"; the pages use the browser zone, so this is not so.
- **Reproduction:** `FE/experiences/donations/ui/gift-day.audit14.spec.ts`. Failure: `expected 'Dec 11, 2026, 01:00 AM' to
contain 'Dec 10, 2026'` and `expected 'Dec 10, 2026, 07:00 AM' to be 'Dec 10, 2026'`.
- **Regression test:** the same spec.
- **Direction of repair:** show gift days with the same zone as the receipt, and leave out the hour for gifts recorded by hand.

### A14-10 The email about the deletion of a workspace gives a UTC time without saying so

- **Severity:** P3. **Status:** reproduced. Not known before.
- **Where:** `BE/modules/auth/services/lifecycle.service.ts:358` (workspace), `:282`, `:287` (own account).
- **What happens:** The email says "All data will be permanently removed on Saturday, January 23, 2027 at 3:00 AM". In a
  Toronto workspace the data can be removed from 22:00 on 22 January. The reader believes there are five more hours to
  cancel. The email for a personal account prints the day in the American order with numbers ("1/2/2027"), also in UTC.
- **Trigger:** An owner schedules the deletion of the workspace.
- **Evidence:** `toLocaleString('en-US', …)` without a zone on a server in UTC. The deletion job compares the same instant
  (`BE/jobs/handlers/deletions.handlers.ts:312`).
- **Attempts to disprove:** The same email also says "You have … days to cancel", which is right. The settings page shows the
  time of the browser. The damage needs somebody who waits until the last hours.
- **Reproduction:** `BE/modules/auth/deletion-date.audit14.spec.ts`. Failure: `expected 'Saturday, January 23, 2027 at
3:00 AM' to match /10:00\sPM|UTC|GMT/`.
- **Regression test:** the same spec.
- **Direction of repair:** print the date in the workspace zone with the name of the zone, and with the month as a word.

### A14-11 The dashboard chart counts people added in the evening on the next day

- **Severity:** P3. **Status:** reproduced. Not known before as a defect; the code comment says "UTC date".
- **Where:** `BE/modules/dashboard/repositories/dashboard.repo.ts:163`; `BE/modules/dashboard/controller.ts:188`;
  `FE/experiences/summary/summary.ts:564`.
- **What happens:** The chart of new contacts groups by UTC day. A person added at 21:00 in Toronto is counted on the next day.
- **Trigger:** A sign-up or an import in the evening.
- **Evidence:** Added at 21:00 on 20 December, counted on 21 December. The Help article says the zone "decides … which day a
  date belongs to across the app".
- **Attempts to disprove:** The page has no note about UTC. The total is right; only the day is wrong.
- **Reproduction:** `BE/modules/dashboard/growth-day.audit14.spec.ts`. Failure: `expected '2026-12-21' to be '2026-12-20'`.
- **Regression test:** the same spec.
- **Direction of repair:** group with the day bounds of `local-time.ts` in the workspace zone.

### A14-12 The list rules "days since the last gift, knock, open, event or shift" count UTC days

- **Severity:** P3. **Status:** code-confirmed. **Known:** listed as open in the report of the last repair.
- **Where:** `BE/lib/engagement-stats.ts:104`, `:137`, `:146`, `:155`, `:168`, `:189`.
- **What happens:** `current_date` and `::date` use the day of the database. After 19:00 in Toronto in winter each number is
  one higher than on the local calendar, and an evening event counts as one day later.
- **Trigger:** A list with "last gift 30 days ago or less" is read in the evening.
- **Evidence:** The rule "gave this year" in the same file already uses Toronto time.
- **Attempts to disprove:** No code sets a zone on the database connection. The zone of the production database was not checked.
- **Reproduction:** none written. **Suggested regression test:** a gift at 21:00 in Toronto, read at 20:00 the next day, is
  one day old.
- **Direction of repair:** pass today's date and the zone from the workspace.

### A14-13 Other pages show dates and times in the zone of the browser without a label

- **Severity:** P3. **Status:** code-confirmed. **Known:** the report of the last repair lists activity entries, gifts and
  emails on the page of a person as open. The places below were found in this audit.
- **Where:** `FE/experiences/activity/ui/activity-feed.ts:219`, `:353`; `activity-feed.html:223`;
  `record-activities.html:41`; `FE/experiences/emails/ui/email-header/email-header.html:12`;
  `emails/services/reply-builder.ts:105`; `emails/services/answer-marker.ts:60`; `donations/ui/donation-view.ts:151`;
  `donation-receipts-page.ts:153`; `pledges-grid.ts:108`; `summary/summary.ts:596`; `workflows/ui/workflow-form.html:679`;
  `tasks/ui/task-view.html:470`; `forms/ui/form-view.html:64`; `teams/ui/team-view.html:52`;
  `volunteer-access/ui/join-link-card.ts:229`; `settings/billing/billing-settings.html:75`;
  `settings/account/account-settings.html:103`; `layout/navbar/navbar.ts:375`.
- **What happens:** Two colleagues in different zones see different times, and near midnight different days, for the same
  entry. The activity page groups entries by the day of the browser.
- **Trigger:** A user whose computer is in another zone than the workspace opens one of these pages.
- **Evidence:** `| date` without a zone, or `toLocale…String` without `timeZone`.
- **Attempts to disprove:** There is no default zone for the date pipe in the application configuration. Pages that use
  `DateFormatService` are correct.
- **Reproduction:** none for each page; the mechanism is the one of A14-1. **Suggested regression test:** one search test that
  refuses the plain date pipe outside an allowed list.
- **Direction of repair:** use `DateFormatService` or one shared pipe everywhere.

### A14-14 Imported companies and households with accents get a damaged page address

- **Severity:** P3. **Status:** reproduced. Not known before.
- **Where:** `BE/lib/slug.ts:57`; the same fault in `BE/modules/boundaries/controller.ts:776` for boundary sets.
- **What happens:** "Épicerie Élite" gets the address "epicerie-elite" when added by hand and "picerie-lite" when imported.
  The comment of the function says both ways give the same text. The page opens, so only the address is wrong.
- **Trigger:** An import with French names. People are not affected; they have another kind of address.
- **Evidence:** The SQL text removes everything outside a to z without removing accents first.
- **Attempts to disprove:** Looked for a later correction: a rename makes a correct address, nothing else does.
- **Reproduction:** `BE/modules/households/address-spelling.audit14.spec.ts` (test 5). Failure:
  `expected 'picerie-lite' to be 'epicerie-elite'`.
- **Regression test:** the same spec.
- **Direction of repair:** make these addresses in code with `slugifyRecordName`, or remove accents in the SQL text.

### A14-15 The dashboard can show "1d 24h" and "60m"

- **Severity:** P3. **Status:** reproduced. Not known before.
- **Where:** `FE/experiences/summary/summary.ts:574`.
- **What happens:** The hours are rounded after the days are taken out, so 47.6 hours is "1d 24h" and 59.7 minutes is "60m".
- **Trigger:** An average response or closing time close to a whole day or hour.
- **Evidence:** Direct call of the function.
- **Attempts to disprove:** The server sends the average without rounding.
- **Reproduction:** `FE/experiences/summary/duration-text.audit14.spec.ts`. Failure: `expected '1d 24h' to be '2d 0h'` and
  `expected '60m' not to be '60m'`.
- **Regression test:** the same spec.
- **Direction of repair:** round to whole minutes or hours first, then divide.

## 4. Rejected suspicions

- The next payment day on the donor page is one day early: no. It is sent as a day without a time, and Angular reads that as a
  local date.
- Campaign start and end dates move by a day: no. They are sent as text.
- Clock changes break `local-time.ts`, the field report or the volunteer link expiry: no. The missing and the double hour are
  handled and described.
- The day before a contribution period ends is cut off: no. Both ends use the same Toronto range.
- Cents are lost when dollars are converted: no. The amount is rounded once to whole cents.
- A currency without cents is charged 100 times too much: no such currency is supported.
- "50,00" is read as 5000 on the giving page: no. The page refuses it with a message. A filter in a list does read it as
  5000.00, which changes no data.
- Exports have ambiguous dates: no. They are written in ISO form with "Z".
- Ids above 2^53 are damaged: `COMMON/schemas/join-codes.schema.ts:150` compares ids as numbers only when two times are equal,
  `BE/modules/auth/services/sign-up.service.ts:229` stores the id of the first campaign as a number. Ids come from a sequence
  and are far below the limit.
- A relative time never refreshes: no. The timer is cleared and set again.
- The newsletter chart drops the opens of the first hour: no. It starts at the full hour.
- The plan purge date in the downgrade email is wrong: it is a UTC day, and the purge is at least 30 days away. Too small.
- "Today" in the task list is the day of the browser: written down in the code and used by the task form in the same way.
- The service-level label rounds a target of 1.5 hours to "2h": only the label; the calculation uses 1.5.
- Birthdays: there is no such field.
- Calendar files: the product makes none. The two in the code are sample attachments.
- Old receipts change after a change of the zone: nothing reads the workspace zone for receipts (see A14-3).

Reported by others and not repeated here: A05-4 (the "date arrives" automation uses the UTC day), A10-6 (the date filter of
gifts compares text), A03-5 (the date a subscription ends).

## 5. Coverage ledger

| Area                                    | Depth   | Note                                                                                                                 |
| --------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| Shared time helpers, server and app     | full    | read in full; repaired code read again                                                                               |
| Donation dates, periods, receipt years  | full    | queries and printing; Vancouver and St. John's tested                                                                |
| Newsletter schedule and report dates    | full    |                                                                                                                      |
| Task due dates, import, daily email     | full    |                                                                                                                      |
| Working hours and service levels        | full    | server, dashboard and labels                                                                                         |
| Event and shift times                   | partial | repaired helpers read; the pages were not run                                                                        |
| Dashboard and engagement numbers by day | partial | the "days since" rules were read, not run                                                                            |
| Money, cents, percents                  | full    |                                                                                                                      |
| Phone helper                            | full    | callers read; no message sent                                                                                        |
| Postal codes and address keys           | full    |                                                                                                                      |
| Accents in search, sorting and names    | partial | search stays as it is by owner decision; sorting depends on the database collation, read in `infra/azure/main.bicep` |
| Import and export formats               | partial | tasks, people, households; export writers                                                                            |
| Dates on all other pages                | partial | found by search, about 60 places; not opened one by one                                                              |
| Companion app                           | skimmed | search for date and rounding code only                                                                               |
| Marketing website                       | none    |                                                                                                                      |

## 6. Not examined and limits

- No browser was used. Pages were checked with component tests.
- The zone and collation of the production database were not checked.
- The answers of Google (coordinates) and of the text message provider were not seen.
- The frontend test helper pretends a zone for `Date` methods only, so pages that use a bare `Intl.DateTimeFormat` were judged
  by reading.
- Sample data dates and the marketing website were left out.
