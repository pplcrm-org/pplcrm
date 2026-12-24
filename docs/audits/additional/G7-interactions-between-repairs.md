# G7: Interactions between repairs

Commit examined: 6cc9539ea. Database slot: 26.

## 1. Scope and method

The owner decisions and repaired rules of the December 2026 repair were taken one at a time. For each rule the other paths that write or read the same data were searched and read, to see whether each of them follows the rule and not only the repaired one. Suspicions were tested against a real Postgres database.

Reproduction specs (they assert the correct behaviour, so they fail today; each file also has controls that pass), all under `apps/backend/src/app/`:

| Spec                                                                             | Result             |
| -------------------------------------------------------------------------------- | ------------------ |
| `modules/households/repositories/merge-do-not-contact-residents.auditG7.spec.ts` | 2 failed, 2 passed |
| `jobs/handlers/excluded-smart-list-label.auditG7.spec.ts`                        | 1 failed, 2 passed |
| `modules/newsletters/issue-becomes-tag.auditG7.spec.ts`                          | 1 failed, 2 passed |
| `modules/canvassing/added-at-door-tag.auditG7.spec.ts`                           | 2 failed, 1 passed |

Nothing was run against production or the network. No application code was changed. "By reading" below means that no test was run for the statement.

## 2. Business invariants checked

| Invariant                                                                                 | Where enforced                                                                          | Result                                                                                                                      |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Archiving a campaign closes its form, donation and event pages, and nothing of it is sent | `campaigns.repo.ts` `holdWritable` / `assertWritable`, public submission and event code | Holds by reading, except what A04-6, A04-7 and A04-8 already report                                                         |
| A do-not-contact household is not visited and gets no delivery                            | `turfs.repo.ts` 292, 311; `delivery-requests.repo.ts` 307, 353, 428                     | Holds by reading                                                                                                            |
| A do-not-contact household covers everyone who lives there                                | `companion-side-effects.service.ts` `markHouseholdDoNotContact`                         | Fails for a household merge (G7-1)                                                                                          |
| A do-not-contact person gets no newsletter and no automation email                        | `newsletters.repo.ts` `buildRecipientQuery`, `automation-consent.ts`                    | Holds by reading                                                                                                            |
| All gifts of a workspace are in one currency, and totals never add two currencies         | `gift-currency.ts`, `workspace-currency.ts`                                             | Holds by reading                                                                                                            |
| A gift over the contribution limit is refused                                             | `donations.service.ts` `checkEligibility`                                               | Holds by reading for the public page, staff checkout, monthly gifts and donor portal; a merged donor's gifts count together |
| A volunteer has one open shift                                                            | unique index, `ensureOpenShift`, person merge                                           | Holds by reading                                                                                                            |
| A consent date is the date on which the consent was given                                 | `campaign-subscriptions.repo.ts`, donor portal, door survey, merges                     | Holds by reading, see section 4 for two limits                                                                              |
| A door result counts at the time when it was recorded                                     | `companion-results.service.ts`, `companion-side-effects.service.ts`                     | Holds by reading                                                                                                            |
| A name stands for a tag or for an issue, and never changes from one to the other          | `newsletter-audience.ts` (delete only)                                                  | Fails when a tag is created (G7-3)                                                                                          |
| Tag names are stored in lower case                                                        | `tags.repo.ts` `addOrGet`                                                               | Fails for the door tag (G7-4)                                                                                               |
| Nothing that an unfinished newsletter excludes can disappear unnoticed                    | `newsletter-audience.ts`                                                                | Fails for a tag or issue used by an excluded smart list (G7-2)                                                              |
| Dates use the workspace time zone                                                         | many pages                                                                              | Only sampled; A14 covers it                                                                                                 |

## 3. Findings

### G7-1: Merging a do-not-contact household with its duplicate leaves the duplicate's residents open to email, letters and calls

- Severity: P2. Status: reproduced. Previously known: no.
- Location: `apps/backend/src/app/modules/households/repositories/households-merge.repo.ts:160-170` (household mark is carried over) and `:297-305` (`reassignResidents` changes only the household).
- What happens: the merge keeps the household's do-not-contact mark, with the comment "Both records are the same home, so it stays do-not-contact when either was". The people who were stored at the unmarked record keep `do_not_contact = false`. Newsletters and automations decide by person, so these people are still emailed. This happens whichever record is kept.
- Trigger: one address is stored twice, with some residents on each record. A canvasser records "Do not contact" for the household on one record. Staff then merge the two records.
- Evidence: Help Center, `engagement.ts:828`: the answer "covers the address and everyone who lives there". `contacts.ts:176`: "Everyone who lived there at that time is marked do-not-contact as well, so letters, emails and calls to them stop too." `markHouseholdDoNotContact` marks the household and its residents together, "because letters, emails and calls are decided by person".
- Failure output: `AssertionError: expected [ 'Other' ] to deeply equal []` in both directions.
- Attempts to disprove: the newsletter query, `automation-consent.ts` and the delivery code were searched for a read of the household mark that would cover these people; the two email senders read only the person's mark. The merge code was read to its end for a later step that marks people; there is none. The Help Center says that people who move in later are not marked unless a canvasser adds them, but a merge does not describe a move: the code itself says that both records are the same home. The existing merge spec checks only the household's mark.
- Limit: the household page shows the mark, and staff can mark each person by hand. Turfs and deliveries leave the address out correctly.
- Reproduction: `merge-do-not-contact-residents.auditG7.spec.ts`.
- Suggested regression test: the two failing cases of that spec.
- Suggested repair direction: when either household is marked, mark the people who come from the unmarked record in the same transaction. The owner should confirm that a person whose own mark staff had removed on the marked record stays unmarked.

### G7-2: Deleting a tag that an excluded smart list looks for sends the newsletter to the excluded people

- Severity: P2. Status: reproduced. Previously known: no.
- Location: `apps/backend/src/app/lib/newsletter-audience.ts:115-170` (`assertLabelsNotExcluded` reads only `newsletters.segments`); `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:143-160`; `apps/backend/src/app/jobs/handlers/newsletter.handlers.ts:162`.
- What happens: deleting a tag or issue is refused while an unfinished newsletter excludes it by name, and deleting a list is refused while a newsletter excludes the list. When the newsletter excludes a smart list whose rule names the tag, the deletion is accepted. The send job first works out the smart list again. No person has the tag any more, so the list is empty, and the people who were to be left out are mailed.
- Trigger: a smart list "Press" has the rule "tag is journalist". A scheduled newsletter includes everybody and excludes "Press". Someone deletes the tag "journalist" on the Tags page. The newsletter is then sent.
- Evidence: the reason given in the code for the two existing refusals ("without the list, the people on it would be mailed") applies unchanged. Help Center `outreach.ts:124`: if something that was excluded no longer exists, "the newsletter is not sent until you remove it from the audience".
- Failure output: `AssertionError: expected [ Array(2) ] to not include 'joe@example.com'`.
- Attempts to disprove: the delete dialog (`tag-admin-actions.ts:73-90`) was read; it gives the number of people with the tag and does not mention lists or newsletters. The real send job was run, with only the mail provider, the plan guard and the content score replaced. One control shows that the same newsletter leaves the person out while the tag exists; another shows that the refusal works for a tag that is excluded by name.
- Limit: the author can notice a higher recipient number on the newsletter before it is sent. Emails that were sent cannot be taken back.
- Reproduction: `excluded-smart-list-label.auditG7.spec.ts`.
- Suggested regression test: the failing case, for a tag and for an issue.
- Suggested repair direction: in `assertLabelsNotExcluded` also read the rules of the smart lists that unfinished newsletters exclude, and refuse the deletion when a rule names the tag or issue.

### G7-3: The first use of a tag with an issue's name sends a scheduled newsletter to other people

- Severity: P2. Status: reproduced. Previously known: yes. The repair report lists it as open for a tag that staff create or rename. New here: it is reproduced through the service function that the Zapier route also uses, so no staff member needs to open the Tags page.
- Location: `apps/backend/src/app/modules/newsletters/repositories/newsletters.repo.ts:455-485`; `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:84-107` (`addOrGet` has no check); callers `apps/backend/src/app/modules/zapier/zapier-inbound.route.ts:216` and `apps/backend/src/app/modules/web-forms/services/public-submission.writes.ts:275-289`.
- What happens: a newsletter stores the name "housing" without saying whether it is a tag or an issue. While only an issue has that name, the newsletter goes to the people with the issue. As soon as a tag "housing" exists, the same stored name means the tag. The newsletter then goes to the people with the tag, and the people with the issue get nothing.
- Trigger: a newsletter that includes the issue "housing" is scheduled. Before the send, a person gets the tag "housing" from a Zap, from staff on the person page, or from a bulk tag. By reading, a form whose target tag does not exist yet does the same at its first submission.
- Evidence: the deletion of a tag is refused for the same change of meaning in the other direction (`newsletter-audience.ts`, "the stored name would then mean the issue, and the newsletter would go to other people").
- Failure output: `AssertionError: expected [ 'tom' ] to deeply equal [ 'ivy' ]`.
- Attempts to disprove: the rule "a tag wins when the names are equal" is documented and was not questioned. The defect is that a newsletter that was already scheduled changes its meaning without a message. Before the repair the people with the issue would still have received it, together with the people with the tag.
- Reproduction: `issue-becomes-tag.auditG7.spec.ts`.
- Suggested regression test: the failing case.
- Suggested repair direction: store the type with each name in the newsletter's audience.

### G7-4: The tag "Added at door" cannot be removed from a person, and using it by hand creates a second tag

- Severity: P3. Status: reproduced. Previously known: no. The tag is older than the repair.
- Location: `apps/backend/src/app/modules/canvassing/services/companion-results.service.ts:25`, `:543`, `:601-640`; compared with `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:84-107` and `:287-296`.
- What happens: every other path stores a tag name in lower case and looks it up in lower case. A person added by a canvasser gets the tag "Added at door", stored with a capital letter. Removing the tag on the person page, or through Zapier, looks for "added at door", finds nothing and reports no error, so the person still has the tag. Giving the tag to somebody on a person page or in bulk creates a second tag, "added at door".
- Trigger: a canvasser adds a person at a door; staff later remove the tag on the person page.
- Evidence and failure output: `AssertionError: expected [ 'Added at door' ] to deeply equal []`, and `expected [ 'added at door', 'Added at door' ] to have a length of 1 but got 2`.
- Attempts to disprove: a control removes another tag from the same person with the same call. The person page (`person-form.ts:648-668`) shows an error only when the call fails, and it does not fail. Smart list rules compare without regard to capital letters, so lists find both tags. Staff can work around it: a merge or a deletion on the Tags page uses the id.
- Reproduction: `added-at-door-tag.auditG7.spec.ts`.
- Suggested regression test: the two failing cases.
- Suggested repair direction: attach the tag through `TagsRepo.addOrGet` inside the transaction, and change the stored names in a migration that joins the two tags where both exist.

## 4. Rejected suspicions

- Saving "subscribed" again on a person replaces the consent date with today. A comment in `campaigns/controller.ts` says that the row then records that staff confirmed it, so it is intended.
- A late SendGrid unsubscribe event uses the time of arrival, not of the event. A wrong result needs two records of the same opt-out and a new subscription between them. In the ordinary delayed case the database still says "subscribed", so there is no newer consent to protect. No realistic sequence was found.
- A person who is moved or imported into a do-not-contact household is not marked. The Help Center states that only people whom a canvasser adds later get the mark.
- Merging two people keeps "pending" over "subscribed". This follows the documented rule that the stricter state wins.
- Newsletters do not check whether the address is the second address of a do-not-contact person. The documented exception for a recipient who has subscribed covers every newsletter recipient.
- Newsletters of an archived campaign could be sent through resume, duplicate or a queued schedule. Each of these paths checks the campaign again.
- Monthly gifts of an archived campaign continue. The Help Center states this.
- A gift that staff record by hand is not checked against the limit, two checkouts opened at the same moment can both pass, and reminders for events of an archived campaign are still sent. The repair report records all three as known.
- Public volunteer sign-up pages stay open after an archive. The Help Center states this; shifts do not belong to a campaign.
- Merging or renaming a tag leaves old names in stored definitions. Forms, newsletters, lists and automation steps are all updated in the same transaction.

## 5. Coverage

| Area                                    | Depth     | Note                                                           |
| --------------------------------------- | --------- | -------------------------------------------------------------- |
| Household merge                         | full read | Tested                                                         |
| Person merge                            | partial   | Shifts, consent, gifts, lists, marks                           |
| Tags: create, rename, merge, delete     | full read | Tested in part                                                 |
| Newsletter audience and recipient query | full read | Tested                                                         |
| Newsletter send job                     | partial   | Start of the job and the list refresh                          |
| Automation consent and jobs             | partial   | Consent file read fully; scans and tag/list steps              |
| Do not contact in turfs and deliveries  | partial   | Queries and controller read, not tested                        |
| Archive of a campaign                   | partial   | Read across modules, not tested                                |
| Contribution limit and currency         | partial   | Every caller of the check found by search and read; not tested |
| Shifts                                  | full read | Not tested                                                     |
| Consent dates and recorded times        | partial   | All writers of the subscription row read                       |
| Workspace time zone                     | skimmed   | See A14                                                        |
| Frontend                                | skimmed   | Tag delete dialog, person tag removal, donation sums           |

## 6. Not examined and limits

- Two repairs acting at the same moment (races between an archive and a send, or a merge and a door result) were read only, not tested.
- SMS and phone features for do-not-contact people were not searched beyond the paths named above.
- The demo workspace seed was not checked against these rules.
- The browser was not used. Statements about pages come from the code.
