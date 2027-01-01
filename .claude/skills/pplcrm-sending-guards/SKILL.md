---
name: pplcrm-sending-guards
description: "The anti-abuse layer around outbound email and plan enforcement: pre-send gates in send-guards.ts, the newsletter preflight score, bounce/complaint tripwires, the per-tenant hourly send cap, and the plan and Campaign add-on gate (plan-gate.ts + GATED_FEATURES). USE WHEN a send is blocked/paused/suspended, a 'Deliverability score N' error blocks a send, a tenant hit 'requires the Grassroots plan', changing plan feature gates or send caps/tripwire/preflight thresholds, un-pausing a tenant, or touching newsletter_send_log / newsletter_content_checks / tenants.sending_paused_at / phone verification. EXAMPLES: 'why can't this free tenant send', 'why is this newsletter blocked at score 42', 'gate the new module to Movement'."
---

# Sending guards & plan enforcement (anti-abuse layer)

Added 2026-07-14 to stop free-tier signups being used for spam. Two subsystems: **send guards**
(newsletter sending) and **plan gates** (`GATED_FEATURES` enforcement).

## Which pipe is which — read this first

pplCRM has **two** outbound mail pipes and they have **separate** guards. Everything under
"Send guards" below applies to the SendGrid newsletter/automation pipe ONLY.

| Pipe         | Carries                                                        | Guarded by                             |
| ------------ | -------------------------------------------------------------- | -------------------------------------- |
| **SendGrid** | newsletters, automations                                       | `send-guards.ts` — this document       |
| **Postmark** | transactional mail (confirmations, reminders, invites, alerts) | `lib/mail/transactional-send-guard.ts` |

Until 2026-07-27 the Postmark pipe had **no** guards at all, which made it a usable spam relay
(audit finding C5 — `docs/security/abuse-threat-report-2026-07-27.md`). It now classifies every
message by audience and gates accordingly:

- `account` — security mail to a login (password reset, verification, invites). **Never gated**:
  a suspended tenant's owner still has to be able to sign in and read notices. Account mail that staff
  cause for **somebody else** (invitation, resend, password reset for a colleague, a changed address) is
  limited where it is requested: `assertStaffAccountMailAllowed` (`lib/staff-account-mail-limit.ts`), 30 an
  hour and 100 a day per workspace and 3 an hour per address. Sender verification emails: 20 a day per
  workspace. A new path of this kind needs the same call. A person's own requests are never counted there.
- `staff` — internal notices to the tenant's own users. Gated on suspension, capped 500/h.
- `contact` — audience-facing mail (event confirmations, form autoresponders, volunteer mail).
  Gated on suspension AND `sending_paused_at` AND demo mode (`demo_mode_at` set, reason
  `demo_mode`, added 2026-08-10 — demo workspaces gate as Movement for features, and the seeded
  example.com contacts must never be mailed), capped 200/h. The demo block applies to **unpaid**
  workspaces only: a workspace whose stored plan is a purchasable one and whose demo data is still
  in place is a paying customer, and its donation acknowledgements and tax receipts are `contact`
  mail that must go out.

The default is `contact` — the most restricted — so a new call site that forgets to classify
itself fails safe. A module that sends exclusively one kind declares it once:
`new TransactionalEmailService({ defaultAudience: 'account' })`.

**Always pass `tenant_id`.** Postmark round-trips it to the bounce webhook; without it a
complaint cannot be attributed and no tripwire fires. That is precisely how the C5 abuse stayed
invisible.

**A blocked send is dropped in the job worker, never retried (2026-08-02).** The gate throws
`TransactionalSendBlockedError`; the suspension and pause conditions behind it do not clear
inside a retry window, so a retry only burns the job's attempts and dead-letters it. One
exception (2026-08-04): donation-receipt documents blocked by the **hourly cap** specifically
are re-queued by `receipts.handlers.ts` every 20 minutes for up to 24 hours from `issued_at`,
because a tax receipt must eventually reach the donor; suspension/pause blocks are still dropped. The
shared helper is **`lib/mail/send-or-drop.ts` → `sendMailOrDrop(mailService, message, context)`**:
it logs a warning and returns false on a refusal, and rethrows everything else so a genuine
delivery failure still retries. It takes the service as an argument rather than being a method on
`TransactionalEmailService`, because dropping is right for a background job and wrong for a
request path, and because each job keeps its own `defaultAudience`. Callers: the handlers in
`jobs/handlers/notifications.handlers.ts` (via a one-line local binding), `import.handlers.ts`
and `export.handlers.ts`. `receipts.handlers.ts` predates it and catches the error inline.

**The hourly cap is the one refusal that ends by itself, so mail to supporters waits for it
instead of being dropped.** `sendMailOrPostpone(mailService, message, context, until)` in the same
file throws a `JobPostponedError` (`lib/jobs/job-errors.ts`) on a `rate_capped` refusal, and the
worker runs the same job again at the refusal's `retryAt` (20 minutes when it has none); after
`until` the message is dropped. It is only for a job that sends one message and has done nothing
else that must not be repeated. Callers: the shift reminder, event confirmation, event reminder and
subscription confirmation handlers in `notifications.handlers.ts`, and the giving-page link in
`donor-portal.handlers.ts`
(`MAX_MAIL_WAIT_MS` = 24 hours is the usual limit). Queued mail gets the same through three
`enqueueMail` options that travel in the `send-transactional-email` payload: `retryCappedUntil`
(hourly cap only → postponed as above), `retryBlockedUntil` (hourly cap **or** a sending pause →
a new job every 20 minutes, `BLOCKED_MAIL_RETRY_MS`, until that time; a new job so that waiting
does not use up the attempts kept for real failures) and `send_before` (the fan-out's
`sendBefore`: a message whose moment has passed is not sent at all). Without any of them a refused
message is dropped. `sendsContactMail(tenantId)` in the guard answers "is mail to this workspace's
supporters being sent at all", for a public page that is about to promise an email.

Two consequences worth knowing: `handleSendTransactionalEmail` drops it too, so every
`enqueueMail()` caller inherits the behaviour; and the form-submission handlers **fan out one job
per message** (`fanOutMessages`, a single multi-row insert into `background_jobs`) instead of
sending the audience-facing confirmation and the staff alert inline in sequence. Before that, a
`contact`-blocked confirmation suppressed the `staff` alert the gate would have permitted under
its own higher cap, and a staff-side failure re-sent the confirmation to a member of the public on
every retry.

**A gate refusal was never able to fail the import or export job**, contrary to what an earlier
revision of this file said: both already wrapped their notification email in a catch-all. What
changed for them is classification — a deliberate refusal is now a warning rather than an error —
and that all three of these staff messages (import summary, export-ready notice, @mention) now
carry `tenant_id`. They had none, so the gate had no tenant to check and skipped them entirely,
and Postmark could not attribute a bounce on them to any workspace.

**@mention delivery is per-recipient.** `processMentions` (`lib/mail/mentions-util.ts`) stores
everything in one transaction: the bell entries, and the emails as one queued job per person
(`enqueueMail`). A failure there leaves nothing behind, so the caller can try again without a
second notice, and a mail provider that does not answer holds up, and repeats, one person's email
only. The query filters `deleted_at is null` and `deactivated_at is null`, so a tombstoned or
deactivated account is never addressed, and a notice about a record in a campaign goes only to
people who can open that campaign.

**Build email HTML with the `html` tagged template** (`lib/html-escape.ts`), which escapes
interpolations by default. These messages carry tenant-controlled strings and go out over the
platform's own DKIM-signed domain.

## Send guards — `apps/backend/src/app/modules/newsletters/send-guards.ts`

All constants (caps, rates, messages) live at the top of that file. Enforcement points:

1. **Pre-send** — `assertTenantMaySendNewsletter(db, tenantId, plannedRecipients)` in
   `sendNewsletter` (`modules/newsletters/services/newsletter-send.service.ts`; the controller
   method of the same name only delegates). The order in the code, so that the most actionable
   message wins: suspended → paused → payment hold → Free subscriber cap → default From address →
   Reply-to on the shared domain → organization address → phone → warm-up cap → monthly allowance.
   The checks:
   - `tenants.suspended_at` set → FORBIDDEN (suspended accounts also can't sign in — auth checks
     the same column).
   - `tenants.sending_paused_at` set → FORBIDDEN (tripwire pause).
   - Default From address not sendable → PRECONDITION_FAILED (`hasVerifiedSendingDomain`, which
     applies the shared rule in `lib/mail/from-address-policy.ts` described under 1c). Sendable =
     the `communications.default_from_email` setting's domain appears in the
     `communications.verified_domains` setting with `status: 'verified'` (the Settings → Domains
     whitelabel flow writes that), **or** the address is this tenant's own address on the shared
     platform sending domain. On that shared-domain path a `communications.reply_to` is required
     too (`needsReplyToForSharedDomain` → `REPLY_TO_REQUIRED_MESSAGE`): the From address alone does
     not identify the organization, and a reply would otherwise land with pplCRM.
     Domain verification is available on EVERY plan including
     Free — it's what keeps free-tier mail out of spam, and it's deliberately NOT plan-gated.
     Credential resolution (`settings/services/verified-domains.service.ts`
     `resolveWhitelabelCredentials`) mirrors the
     send path: a tenant-owned SendGrid key wins; otherwise the domain auth + link branding are
     created on the PLATFORM key at the parent level and associated (SendGrid
     `/whitelabel/{domains,links}/{id}/subuser`) with the subuser the tenant sends through (their
     whitelabel subuser, or `SENDGRID_FREE_TIER_SUBUSER` on Free). In platform-key mode a domain
     will not reach `status: 'verified'` until that association succeeds (retried on every verify
     click, tracked as `subuserAssociated` on the entry) — perfect DNS with a failed association
     would still send unsigned mail. **Link branding is also required** for verified status
     (`isVerified = spf && dkim && linkBranded && subuserOk`), because click tracking is on
     unconditionally (`lib/mail/newsletter-mail.service.ts`) — an unbranded domain ships `sendgrid.net`
     links on a shared, blocklist-exposed click domain. Its label is caller-chosen
     (`linkSubdomain` on the entry, `DEFAULT_LINK_SUBDOMAIN = 'email'` from `libs/common/src/lib/dns-label.ts`)
     because `email.<domain>` is often already in use; `settings.setLinkSubdomain` moves it after
     the fact by recreating only the link branding, leaving a validated DKIM setup intact. Before
     2026-07-26 the label was hardcoded and a collision locked that tenant out of sending with no
     workaround. What stays paid-only is unrelated to this: custom WEB
     domains (serving pages on the org's own domain instead of `*.pplforms.com`) — not
     implemented yet, and not part of the Domains settings flow.
   - `organization.address` setting empty → PRECONDITION_FAILED (`hasOrganizationAddress` →
     `ORG_ADDRESS_MISSING_MESSAGE`): the server-appended footer must carry the organization's postal
     address (CAN-SPAM/CASL).
   - `tenants.sending_phone_verified_at` null → PRECONDITION_FAILED, on **every plan**
     (`phoneVerificationRequired()` returns true unconditionally since 2026-07-25 — a shared
     platform sending domain means one abusive workspace hurts all of them, so paying is not the
     barrier). Phone verification lives in `settings/services/sender-verification.service.ts`
     (`requestPhoneVerification` /
     `confirmPhoneVerification`, Twilio SMS via `lib/sms`, code hash stored on the tenant row —
     deliberately NOT in settings, whose snapshot is client-readable). The number must be in Canada or
     the US (`textableNumber`). Requesting a code needs a
     settled plan, which since 2026-08-15 means the demo data must be gone first (see the
     demo/plan gate section below). UI: Workspace → Communications → "Sending phone
     verification", and step 4 of the go-live wizard.
   - Free plan and subscriber count (people subscribed in a campaign that is not archived) > 1,000 (the live count via
     `countEmailableSubscribers`, checked against `exceededSubscriberCap`) → PRECONDITION_FAILED
     (added 2026-08-01). Free only, by decision — paid tiers over their top bracket stay
     billed-at-max + warned, never blocked. The composer mirrors it via `sendQuota`'s
     `subscriberCapBlock` (Send now disabled + error card). Known accepted limitation: unsubscribing
     people can duck the live count, but total volume stays bounded by the monthly
     allowance. Stated in EULA §8 + security page.
   - Free plan and tenant younger than 7 days → warm-up cap: ≤100 emails per rolling 24h
     (`warmupDailyCap`, summed from `newsletter_send_log`).
   - Monthly plan email allowance exceeded → TOO_MANY_REQUESTS with the exact numbers and reset
     date. The allowance is `monthlyEmailCap(plan, quantity)`, where the quantity is
     `tenants.subscription_quantity`, or the higher size already paid for until the renewal when
     the list has shrunk (`allowanceQuantity` in `modules/billing/paid-quantity.ts`, read in
     `loadSendingTenant`) =
     `emailsPerSubscriber` × the billed bracket's subscriber cap (2× Free, 6× Grassroots,
     8× Movement; enterprise uncapped), metered from `newsletter_send_log` over `sendWindow()` —
     the billing cycle stepped monthly back from `subscription_ends_at` (so annual still resets
     monthly), or the UTC calendar month for free tenants. This is the plan meter (added
     2026-07-18): sending N emails requires being billed like an N-sized audience, which closes
     the "buy the lowest bracket, import a huge list, blast, cancel" hole. It works because
     upward bracket syncs are invoiced prorated IMMEDIATELY on both intervals
     (`subscription-sync.ts` `always_invoice`), so `subscription_quantity` is always paid-for.
     The composer surfaces it (newsletters.sendQuota query → "Monthly allowance" row + warning
     on Review & send; shortfall disables "Send now" but not scheduling).
   - Paid plan and `subscription_status` in `past_due`/`unpaid` → PRECONDITION_FAILED payment
     hold (`hasPaymentHold`, checked inside `assertTenantSendingNotBlocked`, so it also blocks
     test sends and stops in-flight sends per batch in the worker). This is the enforcement
     backstop for the immediate proration invoice: a declined card holds sending until the
     payment method is fixed on Workspace → Billing. Free/enterprise never hold. The status is
     written by the `customer.subscription.updated` Stripe webhook; clears automatically when
     Stripe retries succeed (status back to `active`).
     1b. **Content gate (newsletter preflight)** — `newsletterPreflight.assertNewsletterContentSendable(db,
tenantId, newsletterRow)` (`modules/newsletters/preflight.service.ts`), called in
     `sendNewsletter` after `assertTenantMaySendNewsletter` (only the size check on attached files
     sits between them). The worker scores the stored content again before the first batch
     (`handleSendNewsletter`): a refusal there puts the newsletter back to draft and tells the
     sender (`notifyNewsletterReturnedToDraft`), a temporary error lets the job retry. A
     deliverability score 0–100 is assembled from explainable deductions: the shared deterministic
     lint (`libs/common/src/lib/preflight-lint.ts` — subject patterns, base64/oversize HTML,
     shortener/raw-IP/anchor-mismatch links, image-only bodies, and unfinished content: links to
     `#`/empty/example.com/bare social home pages (`placeholder-links`) and built-in template
     prompts left in the text (`template-prompts-left`, prompt list in
     `libs/common/src/lib/newsletter-template-prompts.ts`, kept in step with the frontend
     templates by `newsletter-templates.spec.ts`); each unfinished-content finding alone drops the
     score below 50) plus a Claude content review
     (`@anthropic-ai/sdk`, `messages.parse` + `zodOutputFormat(AiPreflightVerdictObj)`, model
     `env.anthropicModel` default claude-opus-4-8). Bands live in
     `libs/common/src/lib/schemas/content-check.schema.ts`: `PREFLIGHT_GOOD = 80`,
     `PREFLIGHT_BLOCK = 50`; `score < 50` → PRECONDITION_FAILED ("Deliverability score N — fix the
     items flagged…") on every plan. Results cache in `newsletter_content_checks` keyed
     `(tenant_id, content_hash)` (sha256 over raw subject/html/plainText via `preflightHashInput`) —
     the composer's interactive `newsletters.runPreflight` (lint + Postmark spamcheck + AI, rate
     limited 30/h/tenant) usually pre-populates it, so the send-time gate is a cache hit.
     **Fail-open:** `ANTHROPIC_API_KEY` unset or the API erroring skips the AI layer (lint still
     scores); the Postmark spamcheck runs ONLY in the interactive check, never the send gate (keeps
     tests network-free). AI verdicts `scam_or_phishing` / `pure_commercial_marketing` (confidence
     ≥0.6) carry a 90-point deduction — blocked by construction. Fundraising/auctions/events are
     explicitly allowed in the prompt. **Every check includes the AI review** — the send gate and
     interactive checks alike, on every plan (deliberate 2026-07-17 decision, reversing a brief
     risk-scoped design: the pre-send threat the AI uniquely stops is a compromised established
     account blasting clean-linked phishing through shared sending infrastructure, and that risk
     grows with tenure and list size; per-check cost is cents and marketing states the always-on
     claim). `PreflightResult.aiStatus`: 'reviewed' | 'unavailable' (key unset/API error,
     fail-open) | 'not_required' (only the composer's local quick check). Composer UI: score
     gauge + findings card on Review & send, "Check deliverability" next to Send test email.
     **Automations use the same score for `send_email` steps only** (they go to contacts;
     `notify_team` is an in-app notification for a user and is not checked). Two places:
     - `WorkflowsController.saveSteps` (automation active) and `setStatus('active')` refuse with
       `automationEmailProblemQuick` (`lib/mail/automation-email-check.ts`): cached result or lint
       only, no AI call. `update()` deliberately does not check, because the editor calls it before
       `saveSteps` and the stored steps are the old ones at that moment.
     - `handleProcessDripWorkflows` runs the full check (`newsletterPreflight.automationEmailProblem`)
       before opening the enrollment transaction, on the stored content, never the personalised one,
       so one email costs one AI review. A blocked email records one `failed` run with the reason and
       the enrollment stays at the step and retries hourly; it sends once the content is corrected.
     - "Send a test to yourself" for one step (`newsletters.sendAutomationTest` →
       `modules/newsletters/automation-test-email.ts`) runs no score. It refuses in demo mode, an
       unfinished step, and a blocked workspace (`assertTenantSendingNotBlocked`), shares the
       20-an-hour counter of newsletter test emails, and always goes to the caller's own account
       address — the input has no recipient, or it would mail any content to any stranger.
       1c. **Sender gate (this newsletter's own From address)** — in `sendNewsletter`,
       directly after the content gate. Distinct from the tenant-default check in step 1: that one
       reads `communications.default_from_email`; this one reads the `from_email` stored on THIS
       newsletter (set in the composer, nullable). A null `from_email` is exempt — the send falls
       back to the tenant default already checked in step 1. A non-null one is validated by the
       shared rule in `apps/backend/src/app/lib/mail/from-address-policy.ts`
       (`isSendableFromAddress`/`loadFromAddressPolicy`): sendable only if its domain is a
       `communications.verified_domains` entry with `status: 'verified'`, or it equals this tenant's
       own address on the shared platform sending domain (`isOwnSharedSendingAddress`, keyed off
       `tenants.slug` — never just the domain, since the platform domain is shared across tenants).
       The workspace's **former** addresses (`tenants.former_slugs`) count as its own too, so a
       newsletter whose stored `from_email` was made from an earlier slug still sends; a change of
       address also rewrites the default and the drafts/scheduled newsletters (see `pplcrm-forms`,
       "The workspace's address").
       Fails → FORBIDDEN with `unsendableFromAddressMessage` (names the domain to verify, or offers
       switching to the pplCRM address with this one as Reply-to). The settings save path
       (`settings/controller.ts`) enforces the identical rule on `communications.default_from_email`,
       so an address that saves as the workspace default is guaranteed to pass this check too.
       Single-address ("click the link we emailed you", `communications.verified_emails`) verification
       is deliberately NOT sufficient on its own here — it proves ownership, not DMARC alignment, which
       is a property of the domain. The composer's From picker (`newsletter-add.ts` `fromOptions`, whose rules are
       `sendableFromAddresses` in `newsletter-add.helpers.ts`)
       offers exactly the addresses this gate accepts, so a value that saves is a value that sends;
       it can be legitimately empty (domain verified but no qualifying address configured yet, or
       nothing verified at all) — the composer does not require a choice in that case and simply
       sends from the workspace default. The newsletters LIST page (`newsletters-page.ts`) does not
       duplicate any of this: it disabled Send on "no click-verified sender" until 2026-08-08, which
       was wrong once a verified domain alone became sufficient — that client-side check was removed
       rather than re-implemented, so a blocked send is now reported by this gate's FORBIDDEN error
       (surfaced as a toast), not by a pre-disabled button.
2. **Per batch, in the worker** — `handleSendNewsletter` (`jobs/handlers/newsletter.handlers.ts`)
   re-loads the tenant every batch:
   - Paused/suspended or on a payment hold mid-send → newsletter `status = 'paused'`
     (`pauseNewsletterSend`), resume point saved in `newsletters.send_offset` + `send_cursor`, job
     ends. A later re-send resumes from there instead of double-sending (`sendNewsletter` handles
     `status === 'paused'`). A send job that fails for good pauses the newsletter the same way
     (`pauseNewsletterAfterFailedJob`).
   - `remainingSendAllowance` (hourly cap per plan + warm-up cap + monthly plan allowance)
     trims each batch; at 0 it enqueues a continuation job (+15 min) and frees the worker slot.
     The same continuation mechanism (`deferRemainderOfSend`) also fires after 10 batches in one
     execution with `run_at = now` — pool fairness, not rate limiting.
   - **At-most-once batches (2026-07-24 decision):** the advanced keyset cursor is claimed into
     the job payload BEFORE the SendGrid call, so a crash mid-batch skips that batch on retry
     rather than re-sending up to 500 duplicates (duplicates feed the spam tripwires; gaps don't).
     Flip side: metering stays post-send, so a crashed batch goes unmetered (caps permissive by
     ≤1 batch) and `delivered_count` is best-effort — real numbers come from the webhook events.
   - Every delivered batch inserts a `newsletter_send_log` row — that table IS the meter; it is
     pruned (32 days, `SEND_LOG_RETENTION_DAYS`) inside the per-tenant loop of `pruneNewsletterEvents`.
3. **Tripwires, in the SendGrid webhook** — `applyEngagementTripwires` runs after each aggregate
   recompute (`newsletters-webhook.route.ts`). On sends ≥20 recipients: hard-bounce rate >5% →
   `pauseTenantSending`; spam-complaint rate >1% → `suspendTenant` (sets `suspended_at`, blocks
   sign-in, deletes every open session of the workspace, records the sending pause as well,
   pending human review). Both log `[abuse-tripwire]` errors via Pino, and both are idempotent.
   While a newsletter is still being sent (or is paused part-way) the rate is taken over the
   emails **sent so far**, not the whole audience — the hourly caps spread a large send over
   hours, and a rate over the whole audience would pause it only after most of a bad list was
   mailed. Once it is fully sent the rate is over the whole audience.
   **A pause is never silent:** in the transaction that records it, `notifySendingPaused`
   (`modules/newsletters/pause-notifications.ts`) writes a bell entry and an email to the
   newsletter's creator and every Owner and Admin, each person once per pause. There is no
   notification preference for it. The same file tells people about a newsletter stopped part-way
   (`notifyNewsletterPaused`) and one put back to draft (`notifyNewsletterReturnedToDraft`).
   **Automation sends are covered too (2026-07-19):** `applyAutomationTripwires` (same file as the
   newsletter one, same thresholds/min-sample via `evaluateTripwires`) runs from the webhook for
   every tenant whose automation events included a bounce/complaint. Because automation emails are
   one-recipient sends spread over time, the sample is a rolling 7-day window
   (`AUTOMATION_TRIPWIRE_WINDOW_DAYS`): delivered sends from `newsletter_send_log`
   (`source='automation'`) vs hard bounces / spam complaints the webhook stamps onto
   `workflow_runs.bounced_at` / `spam_reported_at` (soft `blocked` bounces never stamp). Pause reason strings: `automation_hard_bounce_rate` /
   `automation_spam_complaint_rate`.

4. **Import list-quality tripwire (2026-07-24)** — the contact-import background job verifies the
   imported email list in-house (no third-party service) and pauses sending on an egregious
   bad-email rate. `runImportEmailVerification` (`jobs/handlers/import-verification.ts`) runs
   inside `handleImportCsvJob` for **persons imports only**, after `processImportRows` and before the
   completion email, fail-open (a thrown check never fails the import). A long import runs as
   several jobs; each run checks its own rows and merges its numbers into the stored summary. It uses
   `EmailVerifierService` (`lib/mail/email-verifier.service.ts`): per unique domain an MX→A/AAAA
   DNS lookup (`node:dns/promises`, injectable resolver for tests, cached, ≤10 concurrent, 5s/lookup,
   2-min whole-import budget) — **only** ENOTFOUND/ENODATA on MX+A+AAAA is `dead`; timeouts/SERVFAIL
   are `unknown` → treated valid. Dead-domain + disposable (`isDisposableEmail`) addresses get an
   `email_suppressions` row with **`reason: 'invalid'`** (one of the four values `chk_esup_reason`
   allows; the sendability + automation consent checks are reason-agnostic so suppression is automatic). The address STAYS on the person.
   Typo domains (gmial.com) and role accounts (info@) are **report-only, never suppressed/rewritten**.
   Constants at top of `email-verifier.service.ts`: `IMPORT_TRIPWIRE_MIN_EMAILS=100`,
   `IMPORT_BAD_EMAIL_WARN_RATE=0.08` (warn: `logger.warn` + report caution), `IMPORT_BAD_EMAIL_PAUSE_RATE=0.20`
   (pause: `pauseTenantSending(db, tenantId, 'import_bad_email_rate:{import_id}')` + `[abuse-tripwire]`
   error). Looser than the 5% bounce band on purpose — no-MX is a weaker signal than a real bounce.
   The per-import summary (counts + typo suspects + tripwire) is stored on `data_imports.email_verification`
   (jsonb) and rendered into the import-completion email. Pure logic (`evaluateImportListQuality`,
   `classifyEmails`, `classifyDomainError`) is unit-tested in `email-verifier.service.spec.ts` — no DNS.

**To un-pause / un-suspend** (support action, no UI), in ONE statement:

```sql
UPDATE tenants
SET sending_paused_at = NULL, sending_paused_reason = NULL, suspended_at = NULL, sending_resumed_at = now()
WHERE id = <tenant id>;
```

`sending_resumed_at` is required. The bounce and complaint tripwires count only events stored after
it. Without it they count the reviewed bounces again, and the next open or delivery of the same
newsletter pauses the workspace once more. New bounces after that time still count. A paused
newsletter is then re-sent from the UI and resumes at its `send_offset`.

**Website claims:** the 5% bounce / 1% complaint tripwires, the **import list-quality pause + DNS/disposable
suppression on import** (EULA §8, security page — both updated 2026-07-24), the warm-up cap, the
verified-domain requirement and the enforced monthly allowance (2×/6×/8× multipliers on the
security page; "enforced at send time" in EULA §8) are quoted verbatim on the marketing site
(EULA §8, security page, FAQ). The preflight is also stated publicly: the "below 50 cannot send" threshold (security page,
EULA §8 bullet, help articles) and Anthropic in the privacy policy's subprocessor list + the
US-processing residency exception. If you change `PREFLIGHT_BLOCK`, the AI provider, or what the
AI receives, update those pages in the same change — see the `pplcrm-website-claims` skill for
the full registry.

**Reputation isolation:** free-tier sends on the platform SendGrid key default to the
`SENDGRID_FREE_TIER_SUBUSER` env subuser (tenant whitelabel subuser or tenant-owned API key wins).

**Postmark side:** transactional sends attach `Metadata.tenant_id`; the
`/api/postmark/webhook` route (`modules/mail/routes/postmark-webhook.route.ts`, auth =
`X-Postmark-Webhook-Token` header matching `POSTMARK_WEBHOOK_TOKEN`) writes hard bounces /
complaints into `email_suppressions`.

**Signup:** disposable-email domains are rejected in `auth/services/sign-up.service.ts signUp` via
`lib/mail/disposable-email-domains.ts` (curated Set — extend it, don't replace with a huge list).

**Automation emails obey the same layer (2026-07-18; tightened 2026-07-19):** the drip worker
(`handleProcessDripWorkflows`) first applies the **plan gate at processing time** — a tenant whose
plan lacks the `automations` feature (below Grassroots; `planAllowsFeature`) has its due
enrollments deferred an hour (nothing sends, nothing advances, nothing deleted — behaves like
paused, logged once per tenant per tick as `[plan-gate]`), so a downgrade actually stops running
automations. The same deferral holds an **unpaid** workspace in demo mode (`automationsRunFor`); a
paying workspace that has not yet removed its demo data keeps running. The workflow `send_email` step then checks the step's engagement condition
(`config.send_condition`, evaluated against the previous email run's `opened_at`/`clicked_at` —
unmet → `skipped` run), consent via `modules/workflows/automation-consent.ts` (suppressed / DNC /
unsubscribed from the organization or from all campaigns → run recorded as `skipped`, not failed), checks
`assertTenantSendingNotBlocked` (blocked → enrollment deferred 1h, not advanced), the identity
gates — `hasVerifiedSendingDomain`, phone verification on every plan (`needsPhoneVerification` →
`AUTOMATION_PHONE_UNVERIFIED_MESSAGE`) and, for an automation whose `message_class` is
`marketing`, the organization's mailing address (`hasOrganizationAddress`; `relationship` mail
does not need it); any missing → failed run with the fix named — and the
allowance: `remainingSendAllowance` minus the tenant's enqueued-but-unsent `send-automation-email`
jobs (in-flight accounting). **Quota is metered on actual delivery, not enqueue:** the delivery
handler (`automation-mail.handlers.ts`) writes the `newsletter_send_log` row
(`source='automation'`, `newsletter_id NULL`) after SendGrid accepts the send, gated by the job
payload's `meterOnSend` flag (legacy flagless jobs were metered at enqueue; a job that exhausts
its retries consumes nothing). `sentEmailsSince` (and therefore the warm-up/hourly/monthly caps)
includes automation volume automatically. Send-log retention is 32 days
(`SEND_LOG_RETENTION_DAYS`, newsletter.handlers.ts) so the meter outlives a 31-day billing cycle. **Delivery is SendGrid, not Postmark** (Postmark = pplCRM-to-user mail only): the
step inserts its `workflow_runs` row first, then enqueues `send-automation-email`
(`jobs/handlers/automation-mail.handlers.ts`) which resolves the tenant's sending identity
(same settings keys + free-tier subuser as newsletters) and sends with
`custom_args.workflow_run_id`; the SendGrid event webhook
(`modules/newsletters/routes/newsletters-webhook.route.ts` → `applyAutomationEvent`) stamps
`opened_at`/`clicked_at` back onto the run (click also stamps open — MPP makes opens noisy) and
writes bounce/complaint suppressions. Workflow-level `exit_conditions` (jsonb string[] —
donated / opened_any_email / clicked_any_email) end an enrollment early (`status='exited'`,
run row `step_kind='exit'`). Automation emails carry a per-recipient HMAC unsubscribe link
(`modules/newsletters/unsubscribe-token.ts` → public `/api/unsubscribe/:token`; GET shows a page, POST
stores the organization-wide opt-out) in a server-appended footer (`buildAutomationFooter`). Newsletters
use the same link, one per recipient. The link is on the workspace's own public address
(`publicApiUrl(slug, '/api/unsubscribe/<token>')` in `lib/public-tenant.ts` →
`https://<slug>.pplforms.com/api/unsubscribe/...`, through the pplforms Worker's `/api/*` proxy; the
API address where no real public domain is configured). Callers load the slug with
`findWorkspaceSlug` (`lib/workspace-address.ts`), once per send chunk. **Open and click trackers are
SendGrid's**, on the link branding of the sending domain; they do not follow the slug, and cannot
without replacing SendGrid's tracking with our own redirect and pixel. SendGrid's own subscription tracking is off for every send, including
tests: its list is shared by all tenants on one SendGrid account. Unsubscribe links carry
`clicktracking=off`, so that an unsubscribe is not counted as a click. See `pplcrm-campaigns`.

**Scheduled newsletters:** `process_scheduled_newsletters` (5-min cron,
`jobs/handlers/newsletter.handlers.ts`) fires `status='scheduled'` rows through
`sendNewsletter`, so guards + preflight run at fire time; refusals revert to draft + notify. A temporary error
leaves the row scheduled and the next run retries, for up to an hour past its send time.
A newsletter whose planned time is more than 6 hours past (`SCHEDULED_SEND_MAX_LATE_HOURS`) goes back to
draft with a notice, both here and when its job starts (`scheduledFor` in the payload). A send that has
begun or waits for a limit, and "Send now", are not affected.
Scheduling itself flows through generic CRUD add/update, so `NewslettersController.add/update`
validate server-side (`assertSchedulable`): setting `status='scheduled'` requires a non-null,
future `send_date` (BAD_REQUEST otherwise) — a NULL date would never match the cron's
`send_date <= now` and sit invisible forever. Updates that merely edit other fields of an
already-scheduled row are exempt from the future check (a just-arrived send time is about to fire).
(Recurring newsletters were removed entirely 2026-07-18 — first the auto-send mode, then the
whole feature: draft-per-cadence added little over "Schedule for later". The
`newsletter_schedules` table and `newsletters.schedule_id` no longer exist.)

**Resend to non-openers:** `newsletters.resendToNonOpeners` clones a sent newsletter
(`resend_of_id` link, partial unique index = one resend per original, new subject required and
must differ) and sends through the normal guarded path; `buildRecipientQuery` excludes anyone
with an open/click event on the original at send time. Apple MPP asymmetry: machine-opens make
Apple users look like openers, so the resend under-reaches rather than over-reaches.

## Plan gates — `apps/backend/src/app/lib/plan-gate.ts`

`GATED_FEATURES` in `libs/common/src/lib/billing/plans.ts` says what each feature needs: forms/donations/automations/lists/volunteers (staff-side management: teams,
volunteer-events)/**api** → `grassroots`+; **inbox** (shared inbox / mailbox sync, Movement since
2026-12-30) → `movement`+; canvassing/deliveries/companions (companion-access) → the Campaign add-on; `boundaryMaps` → `movement`+ OR the Campaign add-on (`orCampaignAddon`, `isPlanOrAddonFeature`). `planFeatureGate(feature)` is a tRPC
middleware that blocks **mutations only** (reads stay open — disclosure over suppression);
gated routers rebind locally:

```ts
import { authProcedure as baseAuthProcedure, router } from '../../../trpc';
import { planFeatureGate } from '../../lib/plan-gate';
const authProcedure = baseAuthProcedure.use(planFeatureGate('forms'));
```

`createCrudRouter` accepts the gated procedure as its 4th argument. Gated routers today:
web-forms, donations (and `donations/receipts`, and the staff side of donor-portal, all on
`donations`), workflows, lists, canvassing, deliveries, companion-access, teams,
volunteer-events, and stall (sign-up sheets — needs **both** `companions` and `forms`). One
single procedure is gated by itself: `newsletters.sendAutomationTest` (`automations`).
Unknown/missing plan values fail closed to `free`.

**The Campaign add-on (2026-12-30).** Canvassing, deliveries and companion access are not in any
plan. They come with `CAMPAIGN_ADDON` ($99 a month, 5 seats, 10,000 address lookups a calendar month on top of the plan's: `addressLookupsPerMonth`), a separate monthly
Stripe subscription beside either paid plan (`billing/campaign-addon.ts`, `tenants.campaign_addon_*`). Check these
features with `workspaceAllowsFeature({ plan, demoModeAt, campaignAddon }, feature)` / `planFeatureGate(...)`, or
`workspaceHasFeature(user, feature)` in the frontend, never with `planAllowsFeature`, whose type refuses them.
Movement includes 5 staff seats and sells more at $20 a month (`billing/extra-seats.ts`): `requireSeat` refuses with the
price until the caller sends `confirm_extra_seat`.

**Demo mode gates as Movement (2026-08-10 operator decision):** every plan check that decides
FEATURE access resolves through `effectivePlanKey(subscription_plan, demo_mode_at)` from
`plans.ts` — a workspace whose seeded demo data is still in place gates as
`DEMO_MODE_EFFECTIVE_PLAN` (`movement`), so the whole product is demoable before a plan is
chosen; the stored plan takes over the moment the demo data is removed. Wired through
`hasPlanFeature` / `assertPlanFeature` (and therefore `planFeatureGate`, `submitFormPublic`),
`assertInboxAccess`, the geocode queue, and the frontend mirrors
(sidebar/email-client inbox locks, settings `isTierLocked`, imports geocoding note).
**The `api` feature is the exception** (`DEMO_EXCLUDED_FEATURES`): it always gates on the stored
plan, because data loaded through a key is not demo data and survives the demo exit — an unpaid
workspace could bulk-load a list during the demo and drop to Free with it. So when the feature
being gated is known, call `effectivePlanKeyForFeature(plan, demo_mode_at, feature)`, not
`effectivePlanKey`; `hasPlanFeature` and `tenantMayUseApi` (key issuance, `lookupTenantByApiKey`)
do. What the demo elevation
deliberately does NOT touch: the drip worker (checks the STORED plan **and** defers unpaid demo
workspaces outright — automations can be built in demo but never run: the seeded contacts are
example.com addresses that can only bounce), the transactional send guard (blocks `contact`
audience mail in an unpaid demo workspace, reason `demo_mode` — form confirmations/receipt emails/volunteer mail
are dropped by the job worker; `staff`/`account` mail still delivers), usage caps
(`importRowLimitFor`, subscriber/send caps stay on the stored plan), and everything
`assertNotDemoMode` blocks (see the demo-gate section below). Newsletter sending never gets
this far in demo — `sendNewsletter`/`sendTestEmail`/`resendToNonOpeners`/`sendAutomationTestEmail`
all call `assertNotDemoMode` first.

**The `inbox` gate is deliberately different (2026-08-01):** it blocks READS as well as mutations
(`inboxAccessGate`/`assertInboxAccess` in plan-gate.ts — a downgraded workspace loses inbox access
on day 0; its original demo exemption became the general `effectivePlanKey` rule above), and is
enforced in four places: the emails tRPC router (whole-router rebind), the emails REST routes
(send + attachment downloads), the google-sync/ms-sync routers (`getAuthUrl`/`syncNow`/`resetSync`
via `assertPlanFeature`; `disconnect` + `getConnectionStatus` stay open), and the sync
cron/handlers (`sync.handlers.ts` skips unentitled tenants at fan-out AND at run time). A
downgrade to Free also schedules a **30-day synced-mail purge** —
`tenants.inbox_purge_scheduled_at`, written only by `syncInboxPurgeSchedule`
(modules/billing/inbox-purge.ts, called from every `subscription_plan` write path), executed by
the `purge_downgraded_inboxes` daily cron (`jobs/handlers/inbox-purge.handlers.ts` →
`EmailIngesterService.purgeAllTenantEmails` + OAuth-token deletion). Upgrading clears the
schedule; the purge is unrecoverable (re-sync only backfills the initial window). Stated in the
privacy policy's retention list and the Help Center.

**In-app cancellation (2026-08-01):** `billing.cancelSubscription` (period-end cancel; mock mode
cancels immediately) + `billing.resumeSubscription`; `getBillingDetails` exposes
`cancelAtPeriodEnd` (read live from Stripe). The billing page's "Downgrade to Free" button shows
the education dialog first; landing on Free sends the downgrade education email
(`sendDowngradeEducationEmail` in billing/services/billing-webhook.service.ts) with real counts + the purge date.

**In-app plan/interval switching (2026-08-01):** `billing.switchPlan` updates the EXISTING live
subscription in place (`subscriptions.update`, `proration_behavior: 'always_invoice'`, quantity
recomputed from the real emailable-subscriber count, clears `cancel_at_period_end`).
`createCheckoutSession` now REFUSES while a subscription is live — Checkout always creates a new
subscription and nothing cancels the old one, so "switching" through it double-billed. The
billing page's plan cards call switchPlan when subscribed (confirm dialog first: paid downgrades
list the gated features that turn off, danger variant); the current plan's card doubles as the
monthly↔annual interval switch when the toggle points at the other interval. Mock mode delegates
to `activateMockPlan`. Ops intent: Stripe billing-portal plan switching is to be disabled once
this ships, leaving the portal for invoices/payment methods only.

**Staff seats are enforced on the way down too** (`modules/billing/staff-seats.ts`).
`countStaffSeats` counts every login that is not deactivated or deleted, pending invitations
included, sample teammates of the demo data excluded. `assertStaffFitPlan` refuses a move to a
plan with fewer seats than are in use (cancel, checkout, `switchPlan`, select Free) until the
extra users are deactivated or deleted. `assertSeatAvailable` guards inviting and reactivating,
and applies the Free limit as soon as a cancellation is scheduled. When a paid plan ends in
Stripe (`unpaid` or cancelled there) with more users than Free includes, nobody could be asked
first, so only owners may sign in until the plan is restored or the users fit
(`assertNotHeldForOwners` at sign-in, `endSessionsHeldForOwners` signs the others out) — see
`pplcrm-beta-approval`.

**Two gates are NOT tRPC middleware, because the traffic they protect is public (2026-07-27):**

- **`api`** — enforced in `lib/validate-api-key.ts` `lookupTenantByApiKey()`, the single chokepoint
  every keyed request resolves through (Zapier inbound + the server-side form/RSVP/volunteer-signup
  submits). A plan miss returns `null`, which callers surface as the same generic "Invalid API key"
  as an unknown key — saying "this workspace is on the free plan" would leak billing status to an
  unauthenticated caller. Gating only key ISSUANCE (`createApiKey` in
  `settings/services/api-keys.service.ts`, which also
  calls `assertPlanFeature`) would leave every already-issued key working forever, so a downgrade
  would not actually revoke API access.
  The check itself is `tenantMayUseApi()` in `lib/api-access.ts` (plan and suspension). It also runs in
  `queueZapierTriggers`, so webhooks are not called while the workspace may not use the API. The one
  request that skips it is `DELETE /api/zapier/subscribe/:id`, so that a Zap can still be switched off.
- **`forms`** — enforced in `submitFormPublic` (`web-forms/services/public-submission.service.ts`;
  the controller delegates), not on the route, so the keyless
  embed (`?t=`) and the keyed server-side submit are covered by one check. The two are answered
  differently: a keyed submit belongs to staff and gets the "requires the Grassroots plan" error;
  a visitor is told the form is closed, as its page says. Before this, the
  web-forms router gated authoring only: a downgraded tenant could not edit a form, but every
  already-embedded form kept quietly accepting submissions.

Both mean **spec tenants must seed `subscription_plan: 'grassroots'`** to exercise form submission
or keyed requests at all — the baseline seed is Free, so omitting it fails with "requires the
Grassroots plan". `BillingController.getDowngradeImpact()` backs the billing page's pre-downgrade
warning (published forms, API keys, active automations) so the cut-off is announced rather than
discovered from a drop in signups.

**Workspace API keys hold two slots** (`workspace_api_keys.slot`, UNIQUE `(tenant_id, slot)`)
so rotation can overlap: create the second key,
move integrations across, revoke the first. There is no "regenerate" — replacing a key in place was
the outage. `listApiKeys`/`revokeApiKey` are deliberately NOT plan-gated: taking a credential out of
service must never require an upgrade.

## Demo gate vs plan gate — `apps/backend/src/app/modules/demo/demo-guard.ts`

Two guards, applied in a fixed order (reversed 2026-08-15): **remove the demo data first, choose a
plan second.**

| Guard                | Asks                                    | Blocks                                                                                                                                       |
| -------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `assertNotDemoMode`  | is the seeded demo data still in place? | sending newsletters, inviting teammates, mailbox sync (Google/MS), Stripe Connect, **and every billing mutation** (`billing/trpc.router.ts`) |
| `assertPlanSelected` | has the tenant settled on a plan?       | phone verification, sender-email verification, domain add/verify/delete (all in `settings/services/`)                                        |

`demo.exit` itself has **no** gate. It used to require a settled plan; that is gone, because
removing the demo data is what produces the clean workspace a plan is chosen for. Billing reads
(`getDetails`, `getUsage`, `getDowngradeImpact`) and `syncSubscription` stay open; every mutation
that could change what the workspace pays goes through `assertBillingOpen` in the billing router
and refuses with `DEMO_MODE_BILLING_BLOCKED_MESSAGE`.

Since 2026-08-10 demo mode also UNLOCKS the plan-tier feature gates (`effectivePlanKey`, see the
plan-gates section above) — demo mode locks the outward-facing surface while opening every
feature tier, so "in demo" means MORE features and LESS sending, never the reverse. That is also
why billing is closed during the demo: a demo workspace already has everything the top tier sells,
and its billed subscriber count would be a count of seeded sample people.

"Settled" = `hasSettledPlan(tenants.subscription_status)` from `plans.ts` — `active` or
`trialing`, which **includes Free**, since `billing.selectFree` writes `active`/`free`. A brand-new
tenant has a null status; that is what "hasn't decided" means. Don't re-inline `['active','trialing']`.

Because billing is closed during the demo, `assertPlanSelected` can only be satisfied after the
demo data is gone — so it reads `demo_mode_at` too and throws `PLAN_REQUIRED_IN_DEMO_MESSAGE`
("remove the demo data first") instead of pointing at a Billing page that would also refuse. The
frontend mirrors this: `settings-page.ts` has `isDemoLocked` (email-sync, donations, **billing** —
the section renders the explaining banner instead of the plan cards) and a separate `isPlanLocked`
(domains) whose banner branches on `isDemo()`, and the communications verification block keys off
`tenant_plan_selected` on the signed-in user — set in `sanitizeUser`, refreshed after any plan
change. The go-live wizard's `STEP_ORDER` is `demo, plan, organization, phone, sending, people,
team`, and its step numbers are derived from that array rather than typed into each panel.

## Test traps

- Any spec touching phone/email/domain verification must seed the tenant with
  `subscription_status: 'active'`, or it dies on `assertPlanSelected` rather than exercising the
  behaviour under test (see `createTestSeed` in `settings/controller.spec.ts`).
- Router specs that mock `BaseRepository.dbInstance` with one shared `executeTakeFirst` row must
  include `subscription_plan: 'movement'` in that row, or every mutation dies on the plan gate.
- DB-backed newsletter send tests must seed the tenant on a paid plan **and** the two settings
  rows (`communications.default_from_email` + a `verified` entry in
  `communications.verified_domains`) — see `createTestSeed` in `newsletters/controller.spec.ts`.
- Pure threshold/cap logic (`warmupDailyCap`, `evaluateTripwires`, `planKeyOf`) is unit-tested in
  `send-guards.spec.ts` — extend there, no DB needed.

## Env vars

`SENDGRID_FREE_TIER_SUBUSER` (free-pool subuser), `POSTMARK_WEBHOOK_TOKEN` (webhook auth), plus
the pre-existing `TWILIO_*` (SMS codes; dev-mocks when unset).

`ALLOW_MOCK_DOMAIN_VERIFICATION=true` — local-dev-only opt-in that lets Settings → Domains
auto-pass DNS verification when no valid SendGrid key (tenant-owned or platform
`SENDGRID_API_KEY`) is configured (set in `.env.test` for the
backend suite). Without it, domain verification fails closed: a missing/broken SendGrid key or a
SendGrid API outage leaves records unverified rather than silently opening the sending guards
(`settings/services/verified-domains.service.ts` `verifyVerifiedDomain`,
`lib/mail/sendgrid-whitelabel.service.ts` validate
fallbacks). Note domain `status: 'verified'` requires SPF + both DKIM records + link branding;
DMARC is recommended but optional and never blocks verification.
