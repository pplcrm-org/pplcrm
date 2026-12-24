# 03 - Stripe billing, donations and financial reconciliation

Audited commit: 6cc9539ea. Date: 2026-12-23. No existing file was changed.

## 1. Scope and method

Scope: `modules/billing`, `modules/donations` (with receipts), `modules/donor-portal`, the webhook worker, Stripe event order, refunds, application fees, receipt jobs, workspace currency, plan quantity logic, the shared money, plan and donation helpers, and the frontend pages that read or show amounts.

Method: the business rules were listed first. Each money flow was then followed from the user action or Stripe event to the stored row, the document and the page. Every suspicion was checked against the code, the existing specs, the December repair report and the settled owner decisions. Findings 1 to 5 have a spec with a passing control. Finding 6 is shown by the absence of any caller.

There was no network. Statements about Stripe come from the type documentation in the installed `stripe` package, or are marked as not verified. Nothing was tested against a Stripe sandbox.

Result: no P0 or P1 defect was found. There is one P2 and five P3.

## 2. Business invariants checked

"Holds" means that the code was read and no counterexample was found. It does not mean that a new test was run for it.

| Invariant                                                                               | Where enforced                                                         | Result                                                               |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- |
| One Stripe payment creates one gift, whatever the number or order of events             | `lib/jobs/webhook-worker.ts`, unique payment ids in the donations repo | Holds                                                                |
| An older Stripe event never replaces newer state                                        | `lib/jobs/stripe-event-order.ts`                                       | Holds                                                                |
| The amount kept equals the gift less refunds and lost disputes                          | generated column `kept_amount`, `lib/jobs/stripe-refunds.ts`           | Holds                                                                |
| A failed refund restores the amount once                                                | `stripe-refunds.ts`                                                    | Holds                                                                |
| The platform fee is returned once per refunded part                                     | `jobs/handlers/application-fee.handlers.ts`                            | Holds; a fee is not taken back after a failed refund (recorded risk) |
| A public gift over the contribution limit is refused                                    | `donation-guards.ts`, `donations.service.ts`                           | Holds; two open checkouts can pass together (recorded risk)          |
| All gifts of a workspace use one currency, with two decimals                            | `lib/workspace-currency.ts`, `gift-currency.ts`                        | Holds                                                                |
| Tax receipt numbers have no gaps and are never reused                                   | locked counter row in the issuing transaction                          | Holds                                                                |
| One gift has at most one live tax receipt                                               | live-receipt check under the counter lock                              | Holds                                                                |
| A replacement receipt carries the corrected donor details                               | `receipt-cancellation.service.ts`                                      | **Fails for per-gift receipts with a stored address: A03-1**         |
| A cancelled receipt is recognisable as cancelled                                        | receipt PDF, `receipts.handlers.ts`                                    | **Fails for the PDF: A03-2**                                         |
| Every donor with a successful gift in the year gets a document, or the run says why not | `year-end-statements.service.ts`                                       | **Fails for a donor without a name: A03-3**                          |
| A donor who repairs a failed monthly gift is charged again                              | donor portal `confirmCardUpdate`                                       | **Fails when the subscription is `unpaid`: A03-4**                   |
| The billing page states whether the plan renews                                         | `billing/controller.ts` `getBillingDetails`                            | **Fails for a date stored only in `cancel_at`: A03-5**               |
| A financial setting has the effect that its page states                                 | donations settings                                                     | **Fails for tax credit tiers: A03-6**                                |
| One paid subscription per workspace                                                     | `billing-webhook.service.ts` `settleTwoSubscriptions`                  | Holds                                                                |
| The billed size follows the subscriber count, and a size paid for stays usable          | `paid-quantity.ts`, `usage-limits.ts`                                  | Holds                                                                |
| Year boundaries use the receipt time zone                                               | `donation-time.ts`, `receipts.repo.ts`                                 | Holds                                                                |

## 3. Findings

### A03-1 - "Cancel and replace" prints the old, wrong address again on a per-gift tax receipt

- Severity: P2. Status: reproduced. Previously known: no.
- Where: `apps/backend/src/app/modules/donations/receipts/services/receipt-cancellation.service.ts:107-110`, `apps/backend/src/app/modules/donations/receipts/services/receipt-lookups.service.ts:59`
- What happens: The replacement of a per-gift receipt takes the donor's address from the gift row first. The household is used only when the gift has no address. Online checkout and the Record donation dialog both store an address on the gift, so almost every gift has one. The replacement therefore repeats the wrong address. It uses a new number, and the first receipt is cancelled. Repeating the action gives the same result.
- Trigger: A donor reports a wrong address on a tax receipt. Staff correct the household, open the gift, choose to cancel and replace the receipt, and enter a reason. The example text in that dialog is "e.g. Wrong donor address" (`apps/frontend/src/app/experiences/donations/ui/donation-view.ts:182`).
- Evidence: The comment on `reissueReceipt` (line 61) says that it re-takes the donor details because a wrong name or address is the usual reason to replace a receipt. For receipts that cover several gifts, `resolveDonorForGifts` reads the household first "so correcting it corrects a reissued receipt", and an existing spec checks that. The per-gift path does not do this. The donor name is read from the person, so a corrected name does work.
- Attempts to disprove: No code changes the address of a stored gift. A gift with an official receipt, issued or cancelled, cannot be deleted and entered again. The comment on `resolveDonor` gives the gift address priority for a first receipt, but nothing says that a replacement should keep a wrong address. There is a way round it: cancel the receipt without replacing it, then issue a whole-year receipt for the donor, which reads the household. The page does not mention it, and this is why the severity is P2.
- Reproduction: `apps/backend/src/app/modules/donations/receipts/receipt-corrections.audit03.spec.ts`, "A03-1: a gift that stored its address prints the corrected address on the replacement". Output: `AssertionError: expected '12 Maple Ave' to be '21 Elm St'`. The control, a gift without its own address, passes.
- Suggested regression test: the same spec.
- Direction of repair: When replacing a receipt, read the household first and use the gift address only when the household has none. Leave the order for a first receipt as it is.

### A03-2 - A cancelled receipt downloads as a valid receipt

- Severity: P3. Status: reproduced. Previously known: no.
- Where: `apps/backend/src/app/jobs/handlers/receipts.handlers.ts:211` and the comment at line 266; `apps/backend/src/app/lib/pdf/receipt-pdf.ts:57,88,183`
- What happens: The PDF is drawn once, shortly after issue. Cancelling the receipt does not draw it again. Staff who download the cancelled receipt get the original PDF, without the CANCELLED mark and without the reason. The mark appears only when the receipt was cancelled before its first PDF was made.
- Trigger: Staff cancel a receipt, or a refund cancels it. Later somebody presses the download button of that receipt on the gift page or the Receipts & statements page.
- Evidence: `ensureReceiptFile` returns at once when the row has a file. The comment in `renderAndDeliverReceipt` says that a cancelled document stays downloadable, stamped CANCELLED. The PDF code has an input for exactly this case ("Set when re-downloading a cancelled receipt"). The help article says that the old receipt is kept forever, marked cancelled.
- Attempts to disprove: No job is queued on cancellation. `retryReceiptPdf` refuses when a file exists. The download route streams the stored file. The donor page does not offer cancelled receipts, so only staff are affected, and the list shows the cancelled status. This is why the severity is P3.
- Reproduction: same spec file, "A03-2: a receipt cancelled after its PDF was stored downloads as cancelled". Output: expected `"cancelledReason": "Wrong amount"`, received `"cancelledReason": null`. The control, cancelled before the first PDF, passes.
- Suggested regression test: the same spec, plus one for an acknowledgement cancelled by a refund.
- Direction of repair: Queue a new drawing when a receipt with a file is cancelled, and point the row at the new file. The file must have a new id, because the download can be cached for a long time.

### A03-3 - The year-end run gives no document to a donor without a name

- Severity: P3. Status: reproduced. Previously known: no.
- Where: `apps/backend/src/app/modules/donations/receipts/services/year-end-statements.service.ts:98`, `apps/backend/src/app/modules/donations/receipts/services/receipt-issuance.service.ts:290`, `apps/frontend/src/app/experiences/donations/ui/donation-receipts-page.ts:205`
- What happens: A person can be stored with only an email address or a phone number. In a workspace without official receipts, the run skips this donor and counts nothing: the run reads as completed with no failure. In a workspace with official receipts, the run counts one failure with the internal message "Person not found", in this run and in every later one, and it does not fall back to a giving summary.
- Trigger: Staff record a cash gift for a contact who has only an email address, then run year-end.
- Evidence: The confirmation text says "Every donor with a successful gift in [year] gets one document". The Record donation dialog accepts a person without a name (`record-donation-dialog.ts:300` shows the email instead).
- Attempts to disprove: The public giving page asks for a name, so the case needs a gift entered by staff, or a name removed later. The immediate donation receipt is skipped for the same donor with a logged reason, so staff do not see it there either. Refusing an official receipt without a name is correct. Not reporting the donor is the defect.
- Reproduction: same spec file, the two tests named "A03-3". Output without a regime: `generated_count` expected 1, received 0, with `failed_count` 0. Output with official receipts: `failed_count` expected 0, received 1. The two controls with a named donor pass.
- Suggested regression test: the same spec, adapted to the chosen outcome.
- Direction of repair: Write the giving summary with the email address or phone number in place of the name, or count the donor and list the person so that staff can add a name. With official receipts, treat a missing name like a missing address, so that the donor gets the summary.

### A03-4 - A donor with an unpaid monthly gift is told that a new card fixes it, but nothing is charged again

- Severity: P3. Status: code-confirmed. Our side is reproduced with a fake Stripe client. The Stripe rule comes from its type documentation. Previously known: no.
- Where: `apps/backend/src/app/modules/donor-portal/controller.ts:534-543`, `apps/backend/src/app/modules/donor-portal/pledge-change-mail.ts:26`, `apps/frontend/src/app/experiences/donations/portal/donor-pledge-card.ts:55`, `apps/backend/src/app/modules/donations/stripe-connect.ts:284`
- What happens: For a gift in the state `unpaid`, the giving page says "The last payment didn't go through. Updating your card usually fixes this." The donor enters a new card. The server sets it as the default card and sends an email that says "Your next payment will use the new card." Stripe does not collect an `unpaid` subscription again until an invoice is reopened and paid. The code never does that, so the monthly gift stays stopped.
- Trigger: All Stripe retries fail, and the failed-payment setting that applies to the subscription is "mark as unpaid". The donor then updates the card on the giving page.
- Evidence: `node_modules/stripe/cjs/resources/Subscriptions.d.ts:259-261` says that no later invoices are attempted for an `unpaid` subscription, and that the closed invoices can be reopened and paid after new payment details. The sentence stands in the paragraph about subscriptions paid by sent invoice, but it is worded for the status `unpaid` in general; a sandbox check should confirm it for automatic card payments. Two comments in our code contradict each other: `stripe-connect.ts:284` says that `unpaid` starts charging again after a card update, and `repositories/pledges.repo.ts:6` says that Stripe stops trying at `unpaid`.
- Attempts to disprove: No other code pays or reopens a donor invoice. With the setting "cancel the subscription" the state does not occur, and the donor must start a new gift. That dependency is why the severity is P3. `past_due` works, because Stripe is still retrying.
- Reproduction: `apps/backend/src/app/modules/donor-portal/unpaid-card-update.audit03.spec.ts`, "A03-4: an unpaid gift is charged again when the donor was told that the next payment uses the new card". Output: `AssertionError: expected { told: true, charged: false } to not deeply equal { told: true, charged: false }`. The `past_due` control passes.
- Suggested regression test: the same spec, plus a check of the state in a Stripe sandbox.
- Direction of repair: For an `unpaid` gift, finalise and pay the latest invoice with the new card, after a clear statement of the amount, or offer to start a new monthly gift. Do not collect several old months without asking. Correct the comment and the count in `stripe-connect.ts`.

### A03-5 - The billing page can say "Renews automatically" for a plan that will end

- Severity: P3. Status: suspected. Our half is reproduced. The Stripe half was not verified. Previously known: no.
- Where: `apps/backend/src/app/modules/billing/controller.ts:101`, also lines 169 and 380; `apps/frontend/src/app/experiences/settings/billing/billing-settings.html:84`
- What happens: The page decides whether a cancellation is planned from `cancel_at_period_end` only. Stripe can also store a planned cancellation in `cancel_at`. The page then says "Renews automatically on [date]" and has no Resume button. The plan ends on that date and the workspace moves to Free. `resumeSubscription` and `switchPlan` clear only `cancel_at_period_end`, so after a plan change the plan can still end.
- Trigger: The owner opens "Invoices & payment method" and cancels in the Stripe portal, or an operator sets a cancellation date in the Stripe dashboard.
- Evidence: `cancel_at` is not read anywhere in the backend or the frontend. The installed type documentation describes it as the future date on which the subscription is cancelled automatically.
- Not verified: My understanding is that the portal sets `cancel_at` and leaves `cancel_at_period_end` false for subscriptions with flexible billing, which recent API versions use by default. This needs one check in a sandbox. If the portal is configured without cancellation, only the dashboard case is left.
- Attempts to disprove: The in-app cancellation uses `cancel_at_period_end` and is shown correctly. The webhook for the end of the subscription moves the workspace to Free correctly. Only the page and the two updates are wrong.
- Reproduction: `apps/backend/src/app/modules/billing/cancel-date.audit03.spec.ts`, "A03-5: a cancellation stored only as cancel_at is shown". Output: `AssertionError: expected false to be true`. The control passes.
- Suggested regression test: the same spec, and one that resuming clears both fields.
- Direction of repair: Treat a future `cancel_at` as a planned cancellation, show that date, and clear the field that is set when resuming or changing plan.

### A03-6 - Tax credit tiers have no effect, although the page says that credits are computed automatically

- Severity: P3. Status: code-confirmed. Previously known: no.
- Where: `apps/frontend/src/app/experiences/settings/donations/parts/donations-tiers-card.html:7-8`, `apps/backend/src/app/modules/donations/controller.ts:370`, `apps/frontend/src/app/experiences/settings/donations/donations-settings.state.ts:112`
- What happens: Workspace, Donations has a card "Tax credit tiers". It says "Tax credits are computed automatically based on cumulative donations inside a calendar year." Staff can add brackets, save them and read a summary. No page, receipt, statement, email or export shows a credit. The saved setting is read only by the settings page.
- Trigger: An administrator enters the tiers and expects the credit on a gift, a receipt or the giving page.
- Evidence: A search for the setting `donations.tax_credit_tiers` finds only the settings page and its spec. `calculateTaxCredit` in the donations controller is called only from its spec.
- Attempts to disprove: The Alberta receipt prints "Eligible for tax credit", but it takes this from the receipt regime and does not use the tiers. No review document lists the card as unfinished.
- Reproduction: none. The defect is a missing use, and a spec would have to choose where the credit appears.
- Suggested regression test: after a decision, a spec for the place that shows the credit, or a check that the card is gone.
- Direction of repair: Owner decision: remove the card and the unused function, or show an estimate in a named place. Until then, remove the sentence that says that credits are computed.

## 4. Rejected suspicions

| Suspicion                                                                                                                                                                                                                                                      | Reason for rejecting                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Duplicate or reordered checkout, invoice, refund and dispute events change totals                                                                                                                                                                              | Unique payment ids, row locks and the event-order guard cover each order that was traced                                      |
| An invoice in the layout of 2026-06-24.dahlia loses its payment or subscription id                                                                                                                                                                             | `stripe-invoice-shape.ts` reads the new layout and falls back to a Stripe request                                             |
| A donor account event reaches the plan billing handler                                                                                                                                                                                                         | The events are routed by connected account                                                                                    |
| The application fee is returned twice                                                                                                                                                                                                                          | Queued once per refund part with an idempotency key                                                                           |
| A refund arrives while a receipt is being issued                                                                                                                                                                                                               | The gifts are checked again inside the issuing transaction                                                                    |
| Gaps in receipt numbers after a refused issue or replacement                                                                                                                                                                                                   | The number is taken after all checks, in the same transaction                                                                 |
| Two replacements of one receipt at the same moment                                                                                                                                                                                                             | The counter lock and the live-receipt check refuse the second                                                                 |
| Zero-decimal currencies give amounts 100 times too large                                                                                                                                                                                                       | Only CAD, USD, GBP, EUR, AUD and NZD are allowed                                                                              |
| Two currencies in one receipt or limit                                                                                                                                                                                                                         | The currency is locked while gifts exist, and mixed documents are refused                                                     |
| A staff monthly checkout confirms with an amount that is not a number                                                                                                                                                                                          | No page calls that checkout. The public form uses another success address                                                     |
| A gift recorded by staff is not checked against the limit                                                                                                                                                                                                      | Recorded and deliberate: the money was already received                                                                       |
| Two open checkouts pass the limit together; the hour of a renewal in the limit; the fee after a failed refund; unit price credit after a portal plan change; a list that shrinks after the last daily check; a pledge cancellation notice that is not repeated | Recorded risks in the repair report                                                                                           |
| The year-end run can cover an unfinished year                                                                                                                                                                                                                  | The page offers only the last five finished years                                                                             |
| A late or second checkout leaves two paid subscriptions                                                                                                                                                                                                        | `settleTwoSubscriptions` reads both from Stripe and cancels one                                                               |
| A checkout with an unknown price stores the Free plan                                                                                                                                                                                                          | The checkout uses the configured price, so it is always recognised unless the configuration changes between payment and event |
| The success page can create gifts from its address                                                                                                                                                                                                             | It writes only when mock payments are explicitly enabled                                                                      |
| Disconnecting Stripe while monthly gifts are charged                                                                                                                                                                                                           | It is refused while a gift can still be charged                                                                               |
| Two amount changes on the giving page at once                                                                                                                                                                                                                  | One change at a time per gift, checked against the limit                                                                      |
| Sample gifts keep real receipt numbers in use                                                                                                                                                                                                                  | Sample documents are removed and the counters are worked out again, as decided                                                |
| Merging two donors duplicates or loses gifts, or cancels tax receipts                                                                                                                                                                                          | Gifts and receipts are moved; summaries are cancelled and written by the next run                                             |

## 5. Coverage ledger

| Area                                                                                                                       | Depth     | Note                                                         |
| -------------------------------------------------------------------------------------------------------------------------- | --------- | ------------------------------------------------------------ |
| `lib/jobs/webhook-worker.ts`, `stripe-event-order.ts`, `stripe-refunds.ts`, invoice shape, event owner, retry and requeue  | full read |                                                              |
| Application fee queue and handlers                                                                                         | full read |                                                              |
| `modules/donations`: services, controller, router, connect, currency, time, guards, processor, webhook route, repositories | full read |                                                              |
| `modules/donations/receipts` and `jobs/handlers/receipts.handlers.ts`                                                      | full read | 8 new tests                                                  |
| `modules/donor-portal`                                                                                                     | full read | 2 new tests                                                  |
| `modules/billing`: controller, webhook service, quantity, sync, usage limits, inbox purge, repositories                    | full read | 2 new tests                                                  |
| Shared money, currency, plans, donation schemas, receipt regime types                                                      | full read |                                                              |
| Public giving form: limit check and checkout                                                                               | partial   | the donation path only                                       |
| Merging people                                                                                                             | partial   | gifts, pledges and receipts only                             |
| Automations: donation trigger and donation goal                                                                            | partial   | the donation parts only                                      |
| Sample data: gifts and receipts                                                                                            | skimmed   |                                                              |
| Frontend: donation pages, giving portal, person donations tab, billing page                                                | partial   | amounts, texts and actions                                   |
| Frontend: donations settings cards                                                                                         | partial   | amounts, limits and tiers                                    |
| Receipt PDF layout                                                                                                         | skimmed   | cancelled mark and tax credit line only                      |
| Exports and dashboard donation totals                                                                                      | partial   | the queries were compared with the ledger; no export was run |

## 6. Not examined and limits

- No request was sent to Stripe. The state after failed retries on connected accounts, the fields that the billing portal sets on cancellation, tax on plan invoices and the portal configuration need a check in a sandbox.
- The existing suites were not run. Only the three new spec files were run: 12 tests, 6 passing controls and 6 failing reproductions.
- The appearance of receipts was not checked visually, and their legal text was not reviewed.
- The website price claims and the edge Workers were not examined.
- Concurrency was judged from locks, unique indexes and existing specs. No new concurrency test was written.
