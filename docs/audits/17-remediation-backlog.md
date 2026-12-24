# Remediation backlog

What is left after the repairs on branch `fix/audit-2026-12-23`: 28 open findings and 5 that are partly
repaired. No open finding is a P1. Details of each one are in `16-verified-findings.md`.

The rule for the repairs was: P1 repair; P2 repair unless it needs a redesign or is risky; P3 repair if easy.

## Recommended order

### 1. Check with the real providers

These four need a test message or a real reply. No code can be judged before that.

| Finding    | What to check                                                                                                                         | If it is true                                                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A06-9 (P2) | Click the footer link of a real newsletter. Look whether SendGrid adds the address to its own unsubscribe list for the whole account. | People who leave one campaign stop getting mail of all campaigns. That would be a P1. Use pplCRM's own unsubscribe address, and count unsubscribes there. |
| A06-6 (P2) | Send an inbox email with an inserted picture through Gmail and through Microsoft.                                                     | Convert inserted pictures to inline parts when sending.                                                                                                   |
| G2-2 (P2)  | Read real geocoding replies for wrong house numbers.                                                                                  | Store "not found" for replies that name only the town. `partial_match` alone is too strict. `geocode_cache` keeps old answers.                            |
| G5-2 (P3)  | Open `/api/geo-rates` on the live website.                                                                                            | Run the Pages deploy step in `apps/website`, and check that no shared cache stores the visitor's country.                                                 |

### 2. Repairs that need a decision by the owner

| Finding                   | Question                                                                                        | Recommendation                                                                                                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A05-1 (P2)                | What happens to webhooks when an API key is revoked?                                            | List the webhooks beside the keys, with a Remove button. Deleting them with the key would stop live Zaps when a key is replaced.                                          |
| A14-3 (P2), A14-9, A14-12 | Which time zone gives the tax year and date of a gift? Today it is Toronto for every workspace. | The zone of the workspace, stored with each issued receipt. Repair the three together. Gifts typed by hand are stored at 12:00 UTC, which is the next day in New Zealand. |
| A10-1 (P2, partly)        | May the People search become slower, to find people by one tag while another tag is filtered?   | Yes, if about 360 ms instead of 230 ms at 100,000 people is acceptable. The figure is an estimate.                                                                        |
| G3-3 (P2, partly)         | Should "Save draft" be refused when a colleague changed and scheduled the newsletter meanwhile? | Yes, if the message also covers the case in which the colleague only scheduled it.                                                                                        |
| G5-5 (P3)                 | Approve new text for the privacy policy, which does not name two transfers of data.             | Approve it before launch.                                                                                                                                                 |
| A14-8 (P3)                | How are ten-digit numbers outside North America read?                                           | Use the country of the workspace. About nine callers have to pass it.                                                                                                     |
| G8-4 (P3, partly)         | Should the newsletter page show how many subscribed people the choice reaches?                  | Keep the present wording for now.                                                                                                                                         |
| G3-6 (P3, partly)         | Should very large imports (over 20,000 rows) remember renamed tags?                             | Leave it. Merging the two tags corrects it.                                                                                                                               |
| A04-14 (P3, partly)       | May an open page change its campaign by itself after a new assignment?                          | Leave it. Unsaved text of the old campaign would need a rule first.                                                                                                       |

### 3. Repairs that change the database or a stored format

| Finding    | What it needs                                                                                              | Depends on                                                                                                                          |
| ---------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| G7-3 (P2)  | `newsletters.segments` stores names without saying tag or issue. Store the type as well.                   | The composer, sending, duplicating, resending, renaming, merging and deletion checks read this format. Old rows must stay readable. |
| A05-3 (P2) | A lasting id for each automation step, so that a new order does not repeat a step.                         | A migration of `workflow_runs`.                                                                                                     |
| A11-2 (P3) | A small table that says which record replaced a merged one, so that phones can send their waiting results. | Remove its rows with the workspace.                                                                                                 |
| A06-8 (P3) | A column that tells a spam complaint from an unsubscribe in the rows that are kept.                        | None.                                                                                                                               |
| G1-7 (P3)  | A shared id for sessions made from one sign-in.                                                            | Changes to renewal, sign-out and the session list.                                                                                  |

### 4. Other repairs

| Finding           | What it needs                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A11-3 (P3)        | One rule for counting corrected surveys. The field report now counts each door once (repaired separately); conversations and support answers still count each row. |
| A11-4 (P3)        | Progress of a delivery outing from the requests as well as from results.                                                                                           |
| A01-4 (P3)        | Store a household address edit in one transaction.                                                                                                                 |
| A05-8 (P3)        | Announce a changed person from every place that changes one, only when a value changed. Otherwise a Zap can start itself.                                          |
| A10-6 (P3)        | A date filter for donations. Do it after A14-3.                                                                                                                    |
| A09-7, A15-4 (P3) | A "could not be loaded" state in the shared page loader instead of "nothing here yet".                                                                             |
| A14-13 (P3)       | One shared way to show dates and times, in about 77 places.                                                                                                        |

### 5. Tests that are missing

| Finding | What it needs                                                              |
| ------- | -------------------------------------------------------------------------- |
| A15-6   | The permission matrix should fail when a new procedure has no admin check. |
| A15-7   | Tests for the scheduled jobs that no test runs.                            |
| A15-8   | One common test of saving and leaving for all edit forms.                  |
| A15-9   | Coverage limits that count files without any test.                         |
| A15-10  | Browser tests for the phone app, imports, merges and card payments.        |

## Points noticed while repairing, not judged as findings

- Two imports that name the same new company at the same moment can each create it.
- Renaming a tag while another tag is merged into it can leave the old name in forms.
- Turf cutting follows a line through the area, so the doors of one turf are not always next to each other. A
  better order needs a redesign.
- The list of reasons after an import holds at most 500 rows and does not say when it is not complete.
- After a resident moves to another household, the phone can show "Not visited" for a door that was tried.
- A form, event or volunteer page can report success when a trigger of an automation failed in the database
  at the very end. Nobody found a way to cause it.
- If two people change the same field of a record, the last save wins.

## Dependencies between the repairs that are done

- Migration `2026-12-25-sending-resumed-at` has to run before the new backend starts.
- Release the backend before, or together with, the frontend. The team form no longer sends an unchanged
  name, and the old backend refuses that.
- Address keys are written in a new form. Until the nightly job `recompute_address_fingerprints` has run
  once, old and new keys differ and the same address can be created twice.
- Support has to set `sending_resumed_at` in the same statement that lifts a sending pause.
