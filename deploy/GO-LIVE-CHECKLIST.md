# Go-Live Checklist (test/pipeline mode → real production)

**For the next agent.** The app is fully deployed and running in **test/pipeline mode** as of 2026-07-17.
Everything below is what to flip, verify, or harden when the owner is ready to accept real users, real
money, and real email/SMS. Nothing here is a code change unless noted — it's config, external-account
approvals, and secret swaps.

Companion docs: initial bring-up is in [`PROD-CHECKLIST.md`](./PROD-CHECKLIST.md); the hard-won
infra/deploy gotchas are in the memory file `cloudflare-edge-deploy-gotchas.md` (read it before touching
Cloudflare, wrangler, or the maps-key build).

---

## Owner's launch list (2026-12-19)

The tasks only the owner can do, or must decide, in the suggested order. The sections below hold the details.

**Does not work until done**

- [ ] 1. **Enable billing in Google Cloud** for the project that owns the browser maps key. Until then, maps in the
      live app show "This page can't load Google Maps correctly" (`BillingNotEnabledMapError`). See §6.
- [x] 2. **Set the passkey domain** to `pplcrm.com`. Done 2026-12-19 (§9).
- [x] 3. **Set the two yearly price IDs.** Done 2026-12-19 with the Stripe **test** prices. The live ones are part of
      item 15.
- [ ] 4. **Set `ANTHROPIC_API_KEY`** on the Container App if AI review of newsletters is wanted. Optional.
- [ ] 5. **Confirm that the six ready-made electoral maps are uploaded** to production storage, or upload them. See §8.

**Accounts and protection**

- [ ] 6. **Make the GitHub repository private**, with a payment method and a monthly budget for GitHub Actions. Then
      have an agent check that a release works and that production can still download its server image. See §10.
- [ ] 7. **Create the Cloudflare Turnstile widget** (bot check) and set its two keys. See §2.
- [ ] 8. **Switch Cloudflare Workers to the paid plan.** See §10.
- [ ] 9. **Move the database** to a larger server with second-region backups. See §10.
- [ ] 10. **Set a daily quota on the Google key** and spending alerts at each provider.
- [ ] 11. **Publish the Google sign-in consent screen**, so that people other than test users can connect Gmail. See §6.
- [ ] 12. **Change the password of the MacBook** that runs the website checks.
- [ ] 13. Optional: sign in the `pplcrm` GitHub account on the Mac, so that releases do not show a personal username.

**Payments**

- [ ] 14. **Run donations and subscriptions in the Stripe sandbox** together with an agent, and check what Stripe is set
      to do when a subscription payment keeps failing.
- [ ] 15. **Switch Stripe to live**: webhooks, the Stripe Tax address and Connect, then the one command in §2 for the
      keys and prices.

**Final checks**

- [ ] 16. **Try the volunteer app on real phones**, including an iPhone (Safari).
- [ ] 17. **Read the privacy policy's wording** on Turnstile and on visit counting.
- [ ] 18. **Delete all test data** in production before the first real user. Required (decided 2026-12-30). See §8.
- [ ] 19. **Send a test alert from the uptime checker** and confirm that one text and one email arrive. See §10.
- [ ] 20. **Publish the Zapier app. Required before launch** (decided 2026-12-31). The comparison page and the forms
      help article already say that customers can choose pplCRM in Zapier, which is not true until Zapier lists the
      app. Zapier reviews the app first, so start early. See §10.

**From the project review (added 2027-01-01)**

- [ ] 21. **In Twilio, leave only Canada and the United States on** under Geo permissions, and add a usage alert. See §5.
- [ ] 22. **Let the SendGrid key read bounces and spam reports.** Without it, missed ones cannot be recovered. See §4.
- [ ] 23. **Let the Stripe key read events.** Without it, missed payments cannot be recovered. See §2.
- [ ] 24. **Set `DB_POOL_MAX` to 11** on the Container App `pplcrm-api`. See §9.
- [ ] 25. **Add the line `# SMS_DAILY_LIMIT_ALL_WORKSPACES=1500`** to `.env.production.example`. See §9.
- [ ] 26. **Try files, an import and the boundary maps** on production. See §11, steps 7 to 9.
- [ ] 27. **Do one trial restore of the database**, with section 10 of [`PROD-CHECKLIST.md`](./PROD-CHECKLIST.md). See §10.

**Not decided:** whether to limit releases to two a day once the repository is private.

---

## 0. Current production topology (what's already live)

| Surface                         | Platform                 | Name / notes                                                                         |
| ------------------------------- | ------------------------ | ------------------------------------------------------------------------------------ |
| `pplcrm.com` (marketing)        | Cloudflare Pages         | project `pplcrm-website`, prod branch `main`                                         |
| `app.pplcrm.com` (CRM SPA)      | Cloudflare Pages         | project `pplcrm-app`, prod branch `main`                                             |
| `api.pplcrm.com` (backend)      | Azure Container App      | `pplcrm-api` in RG `pplcrm-cad-prod`, env `pplcrm-env`, **Canada Central**           |
| `go.pplcrm.com` (companion)     | Cloudflare Worker        | `go-edge` (infra/go-edge), route `go.pplcrm.com/*`                                   |
| `*.pplforms.com` (public forms) | Cloudflare Worker        | `pplforms-edge` (infra/pplforms-edge), route `*.pplforms.com/*`                      |
| Postgres                        | Azure PG Flexible Server | `pplcrm-pg`, **Burstable B1ms** (tiny — see §10)                                     |
| Object storage                  | Azure Blob               | account `pplcrmcadstorage`, container `uploads`                                      |
| Cloudflare account              | —                        | one account owns both zones + all Workers/Pages (id: `CLOUDFLARE_ACCOUNT_ID` secret) |

**CI/CD:** `.github/workflows/deploy.yml`, started by hand: Actions → Deploy → "Run workflow" on `main`, or
`gh workflow run deploy.yml --ref main`. A merge to `main` publishes nothing. A release takes about 15
minutes and contains everything merged since the last one, so a release every day or two keeps the cause
of a fault easy to find. It runs all tests, then: build 4 apps → migrations → backend image to
GHCR (`ghcr.io/pplcrm-org/pplcrm/backend`, **private**, pulled via PAT registry secret) → `az containerapp
update` → deploy 2 Pages + 2 Workers.

**Publishing a part:** choose it in the list "What to publish", or add for example `-f publish=website`.

| Choice                   | Publishes                                                                           |
| ------------------------ | ----------------------------------------------------------------------------------- |
| `everything` (default)   | All of the below                                                                    |
| `website`                | `pplcrm.com`. Runs only the website's tests, and no migrations                      |
| `front end`              | `app.pplcrm.com`, `*.pplforms.com` and `go.pplcrm.com`. No migrations               |
| `back end`               | Migrations, then `api.pplcrm.com`                                                   |
| `front end and back end` | Migrations, then `api.pplcrm.com`, then the three of the front end. Not the website |

- `front end` stops at once when `main` has code in `apps/backend` or `libs/common` that production does not
  run yet, because newer apps on an older back end can lose data. Choose `front end and back end` then.
- Wait for a release to finish before you start the next two. GitHub keeps only one run waiting, and a newer
  one cancels it.

**Backend runs one process** that also runs the in-process job worker + cron (transactional outbox in
`background_jobs`). Scale is currently **min 1 / max 1**, 0.5 CPU / 1 GiB.

---

## 1. How to change backend config in production

The Container App stores every `.env.production` line as a **Container App secret** (kebab-cased:
`STRIPE_SECRET_KEY` → secret `stripe-secret-key`) and each env var references it via `secretref`.

**To swap a value (e.g. test→live Stripe key):**

```bash
az containerapp secret set -n pplcrm-api -g pplcrm-cad-prod \
  --secrets stripe-secret-key="sk_live_..."
# then restart so the running revision picks it up:
az containerapp revision restart -n pplcrm-api -g pplcrm-cad-prod \
  --revision "$(az containerapp show -n pplcrm-api -g pplcrm-cad-prod --query properties.latestRevisionName -o tsv)"
```

Keep the local `.env.production` (gitignored) in sync so a future re-provision matches. **Gotcha:** values
containing `#` must be quoted in `.env.production` (Node `--env-file` truncates at `#`; the DB passwords are
already quoted). See the memory file.

**`ALLOW_MOCK_PAYMENTS` must remain ABSENT** in production — it would let forged payment data through.

**`VITE_GOOGLE_MAPS_API_KEY` is NOT a backend secret** — it's a **GitHub Actions secret** baked into the
frontend bundle at build (placeholder + inject step in `deploy.yml`). To change it:
`gh secret set VITE_GOOGLE_MAPS_API_KEY -R pplcrm-org/pplcrm` then re-run the pipeline (a rebuild is required;
there is no live env var to flip).

### GitHub Actions repository secrets (separate from Container App secrets)

These live in GitHub, not in the Container App. Set them with
`gh secret set <NAME> -R pplcrm-org/pplcrm`.

| Secret                                                | Used by            | Purpose                                                                    |
| ----------------------------------------------------- | ------------------ | -------------------------------------------------------------------------- |
| `AZURE_CREDENTIALS`                                   | both deploy flows  | Service-principal JSON for `azure/login`                                   |
| `VITE_GOOGLE_MAPS_API_KEY`                            | `deploy.yml`       | Browser maps key baked into the frontend bundle                            |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`       | `deploy.yml`       | Pages + Worker deploys                                                     |
| `PROD_DB_HOST/NAME/MIGRATION_USER/MIGRATION_PASSWORD` | `deploy.yml`       | The `migrate` job that applies pending migrations before the backend rolls |
| `OPS_ALERT_SMS_NUMBER` — **created 2026-08-02** ✓     | `deploy-infra.yml` | On-call mobile number for the Azure Monitor SMS alert receiver             |

- [x] **Create `OPS_ALERT_SMS_NUMBER` before the next infrastructure deploy — done 2026-08-02**
      (verified via `gh secret list`; the 2026-08-02 "Deploy infra (monitoring)" run succeeded).
      The on-call mobile number used to be committed in
      `infra/azure/canadacentral-monitoring.bicepparam`. It was removed from the working tree because
      it is personal contact data (it is still recoverable from git history — see the note at the end
      of this section). `.github/workflows/deploy-infra.yml` now reads it from this secret and
      **fails the whole job with an explicit error if the secret is unset or is not exactly 10
      digits**. Until someone sets it, every run of "Deploy infra (monitoring)" — whether triggered
      by a merge touching `infra/azure/` or by workflow_dispatch — will fail. That failure is
      intentional: deploying without the number would succeed and leave the `pplcrm-ops-ag` action
      group with email and Azure-app push only, and app push is unreliable for this subscription's
      guest (`#EXT#`) identity, so nobody would be woken by an outage.

      ```bash
      # 10 digits, no country code, no punctuation (the country code is the separate
      # opsAlertSmsCountryCode bicep parameter, default '1').
      gh secret set OPS_ALERT_SMS_NUMBER -R pplcrm-org/pplcrm
      gh workflow run "Deploy infra (monitoring)" -R pplcrm-org/pplcrm   # re-run after setting it
      ```

      To verify afterwards: the deployment output includes `smsAlertReceiverConfiguredOut`, which is
      `true` only when an SMS receiver was actually created. Portal → `pplcrm-ops-ag` → **Test action
      group** sends a real text.

> **These values remain in git history, and `pplcrm-org/pplcrm` is a PUBLIC repository.** Removing the
> on-call number, the Twilio from-number and the Cloudflare account id from the working tree does not
> remove them from the repository — every one of those commits is on `origin/main` and readable by
> anyone on the internet, and has been since 2026-07-17 (Cloudflare account id) / 2026-07-21 (both
> phone numbers). Treat all three as already disclosed. Erasing them for real requires rewriting
> history (`git filter-repo` or equivalent) plus a force-push that invalidates every existing clone,
> and even then GitHub may retain the old objects until asked to garbage-collect them, and forks or
> third-party mirrors keep their own copies. That is the repository owner's call, not something a
> routine change should do. Weigh it against the cheaper alternative for the on-call number: change
> the number, or point the SMS receiver at a number that is not personal.

---

## 2. Payments — Stripe (test → live)

Currently on **test** keys (`sk_test_...`), so upgrades run against Stripe test mode. (Re-verified
2026-07-21: `stripe-secret-key` is still `sk_test_…`.)

**Sandbox (now).** The site's test key belongs to a sandbox (`acct_1Ttn4Z0gNke1nlJS`), not to the test mode of
the live account. A price ID works only with a key of the account it was created in.

- [ ] Create the prices of 2026-12-30 in the sandbox and put their IDs in Azure, with
      `STRIPE_KEY=<sandbox key> python3 scripts/stripe-prices.py`. It also sets up the billing portal, and it prints
      the two `az` commands. Until then Checkout charges the July amounts, and the Campaign add-on and extra users
      cannot be bought.

**Live.** The live account (`acct_1Ttn4P0ihtxu8FVZ`) has had the prices and the billing portal settings since
2026-12-30. When a plan price changes, run `STRIPE_KEY=<live key> python3 scripts/stripe-prices.py --live` and
replace the IDs in `scripts/stripe-go-live.sh`. In the billing portal, cancelling and changing plans and quantities must stay off: the app
does them, with its own checks.

- [ ] First do the other live items of this section: the Stripe Tax address, the webhooks and Connect.
- [ ] Wipe the test data (§8) at the same time. Workspaces that tried a plan hold sandbox customer IDs, which the
      live key cannot find.
- [ ] Switch the keys and the seven price IDs together, on a computer that is signed in to Azure. The script asks
      for the three secrets, so they stay out of the shell history:

```bash
bash scripts/stripe-go-live.sh
```

- [ ] Check that the key in `STRIPE_SECRET_KEY` may **read events**, now and again after the switch to live. A daily job
      asks Stripe for the events that never arrived, also for the connected donation accounts. A secret key (`sk_…`)
      may always read them. A restricted key (`rk_…`) needs **Events: Read**, which you set in the dashboard under
      Developers → API keys. If the key may not, the operations email says so.
- [ ] Buy the smallest plan with a real card, check that the workspace changes plan, then refund it in Stripe.

- [ ] **Stripe Tax needs a head-office/origin address** on the **live** account
      (dashboard → Settings → Tax). Without it, `checkout.sessions.create` 500s — this exact error hit us in
      test mode. (Billing uses automatic tax; see the `stripe-tax-and-connect-decisions` memory.)
- [ ] Register the **live** webhooks (see §7) and keep their two signing secrets for the script above. The billing one
      needs `checkout.session.completed`, `customer.subscription.updated`, `customer.subscription.deleted`,
      `invoice.paid` and `invoice.payment_failed`.
- [ ] **Donations are Stripe Connect** (Express, platform fee) — confirm the Connect platform is enabled on
      the live account and the Connect webhook is live. Per-tenant donation keys are entered in-app (encrypted
      in `settings`), NOT here. Donations stay **fail-closed** until a tenant sets
      `donations.residency_acknowledged`.

**Bot check on public donation forms and workspace sign-up (Cloudflare Turnstile).** It is off until both keys are set; the
backend logs one warning at startup while it is off.

- [ ] In the Cloudflare dashboard open **Turnstile** → **Add widget**:
  - **Widget name**: `pplCRM`.
  - **Hostname management**: add **three** hostnames, `pplforms.com`, `api.pplcrm.com` and `app.pplcrm.com`. A hostname also
    covers its subdomains, so `pplforms.com` covers every `<org>.pplforms.com`. `api.pplcrm.com` is needed
    because donation forms pasted into an organization's own website post there, and a donor who cancels
    at Stripe returns there. Without it those donors cannot pass the check. `app.pplcrm.com` is needed for
    the page that creates a workspace: without it nobody can sign up.
  - **Widget mode**: **Managed**. Leave **Pre-clearance support** off: turning it on stores a Cloudflare
    cookie for our pages, and the privacy policy says that we do not use it.
  - Select **Create** and copy the site key and the secret key.
- [ ] Set both values on the Container App:

```bash
az containerapp secret set -n pplcrm-api -g pplcrm-cad-prod --output none \
  --secrets "turnstile-site-key=<site key>" "turnstile-secret-key=<secret key>"
az containerapp update -n pplcrm-api -g pplcrm-cad-prod --output none \
  --set-env-vars TURNSTILE_SITE_KEY=secretref:turnstile-site-key \
  TURNSTILE_SECRET_KEY=secretref:turnstile-secret-key "TURNSTILE_SET_AT=$(date +%s)"
```

`TURNSTILE_SET_AT` is not read by the app. It makes Azure start a new revision, which loads the values.

- [ ] Make a test gift at `<org>.pplforms.com/d/<slug>` and one from a pasted HTML form. Both must reach
      Stripe. If every gift is refused, look in the backend log for `Cloudflare rejected`: it means that the
      secret key is wrong.
- [ ] Create a test workspace at `app.pplcrm.com/signup` and confirm that the last step shows the check.
- To turn the check off again, remove one variable:
  `az containerapp update -n pplcrm-api -g pplcrm-cad-prod --remove-env-vars TURNSTILE_SITE_KEY`.

## 3. Email — Postmark (transactional: verification, resets, invites)

Currently the Postmark account is **pending approval** → it can ONLY send to `@pplcrm.com` recipients.
This is why signup verification email to a gmail address failed in the smoke test (not a bug).

- [x] **Request Postmark account approval** — **approved 2026-07-21.**
- [x] **Verify the `pplcrm.com` sender signature / domain** — **done 2026-07-21.** Return-Path CNAME +
      DKIM live; proven end-to-end by a live API send to an external gmail address (ErrorCode 0,
      MessageID `71935ffd-bbdd-4782-8a7d-c721e1c5491e`).
- [ ] Register the bounce/complaint webhook (§7).
- [ ] Re-test: sign up a real external address → verification email arrives. _(External delivery via the
      Postmark API already verified 2026-07-21; the full signup-flow test is part of §11.)_

> During testing we manually set `authusers.verified = true` for the test owner (user id 1) to bypass the
> email gate. Real users self-verify once Postmark works — don't ship that manual step.

## 4. Email — SendGrid (newsletters / bulk)

Key is present but the feature was **deferred** (mock mode).

- [ ] Confirm `sendgrid-api-key` is a **live** key with the right scopes. Besides sending, it must be allowed to
      read suppressions (bounces and spam reports): the daily check for missed events reads those lists, and the
      ops email says so when it may not.
- [x] Complete **domain authentication** (sender identity) for `pplcrm.com` in SendGrid — **confirmed
      Verified in the dashboard 2026-07-21** (DKIM CNAMEs `s1`/`s2._domainkey` live in DNS).
- [ ] Set up the **free-tier subuser** if using it to isolate free-plan sending reputation
      (`sendgrid-free-tier-subuser` is currently empty).
- [ ] Check the **global unsubscribe list** in the main SendGrid account and in the free-tier subuser, and remove the
      addresses that are only there from tests. SendGrid keeps blocking every address on them, for all tenants;
      pplCRM no longer uses those lists and does not change them.
- [ ] Send one real newsletter and check its headers (`docs/deliverability-w1-list-unsubscribe.md`).
- [ ] Register the newsletter signed-event webhook (§7).
- Note the anti-abuse layer (send caps, warm-up, bounce tripwires) in the `pplcrm-sending-guards` skill —
  review thresholds before opening bulk send to real tenants.

## 5. SMS — Twilio (companion volunteer verification codes)

Creds present but **deferred** (mock). The companion access flow (SMS verify code) won't send real texts
until this is live.

- [x] Confirm `twilio-account-sid` / `twilio-auth-token` are live and the account is funded — **verified
      2026-07-21** (creds authenticate against the Twilio API).
- [x] `twilio-from-number` is a real, SMS-capable number — **verified owned via the Twilio API
      2026-07-21**, and the secret was fixed to E.164 format (a bare 10-digit number was rejected;
      it now carries the leading `+1`, revision restarted; local `.env.production` synced). Read the
      current value with `az containerapp secret show`; it is not recorded here.
- [ ] **Restrict the countries in Twilio.** Console → Messaging → Settings → **Geo permissions**: leave only
      Canada and the United States on, save. pplCRM texts numbers in these two countries only
      (`textableNumber` in `libs/common/src/lib/phone.ts`); this setting is the second lock.
- [ ] **Set a usage alert in Twilio.** Console → Billing → **Usage triggers**: one trigger on the daily SMS
      cost and one on the monthly SMS cost, both by email to the operations address. At about $0.017 a text,
      the limit of 1,500 a day for all workspaces is about $26 a day. Also check that automatic recharge
      has an amount you accept.
- [ ] Test the companion `/t/:token` or `/r/:token` verify flow end-to-end (see `pplcrm-companion-access`).

## 6. Google & Microsoft

**Google Maps (two separate keys — keep them separate):**

- [ ] **Browser key** (`VITE_GOOGLE_MAPS_API_KEY`, GitHub secret): restricted to **HTTP referrers**
      (`app.pplcrm.com/*`, `go.pplcrm.com/*`, `*.pplforms.com/*`, and localhost for dev), APIs limited to
      **Maps JavaScript API + Places API + Maps Static API**. `ApiTargetBlockedMapError` = key not
      allowed for those APIs. **Maps Static API must ALSO be enabled on the Google Cloud project**
      (two separate settings — see the `pplcrm-canvassing` skill): the printable canvassing walk
      sheet's street basemap uses it, and with either setting missing every walk sheet silently
      falls back to the schematic with no roads and no error anywhere.
- [ ] **Server key** (`google-maps-api-key`): **NO referrer restriction** (server sends no Referer — would
      break geocoding); restrict by IP and to **Geocoding API**.
- [ ] Ensure **billing is enabled** on the Google Cloud project and quotas fit expected traffic.

**Google OAuth (Gmail sync):**

- [ ] The OAuth **consent screen must be Published / verified** (out of "Testing" mode) or only test users
      can connect a mailbox. May require Google app verification for restricted Gmail scopes.
- [ ] `google-redirect-uri` = `https://api.pplcrm.com/auth/google/callback` must match the console exactly.

**Microsoft Graph OAuth (Outlook mailbox sync):**

- [ ] Azure app registration: `ms-redirect-uri` = `https://api.pplcrm.com/auth/ms/callback` must match.
- [ ] Publisher verification / admin-consent as needed for multi-tenant (`ms-tenant-id=common`).

## 7. Webhooks to register (all point at `api.pplcrm.com`)

Verify each is registered in the respective **live** dashboard and its signing secret matches the backend:

| Provider                    | URL                                              | Backend secret                      |
| --------------------------- | ------------------------------------------------ | ----------------------------------- |
| Postmark (bounce/complaint) | `https://api.pplcrm.com/api/postmark/webhook`    | `postmark-webhook-token`            |
| Stripe (billing)            | `https://api.pplcrm.com/api/billing/webhook`     | `stripe-webhook-secret`             |
| Stripe Connect (donations)  | `https://api.pplcrm.com/api/donations/webhook`   | `stripe-connect-webhook-secret`     |
| SendGrid (newsletters)      | `https://api.pplcrm.com/api/newsletters/webhook` | `sendgrid-webhook-verification-key` |

## 8. Data hygiene before real launch

- [ ] **Upload the six published boundary-map files to production blob storage.** The catalog
      (`libs/common/src/lib/boundaries/catalog/catalog.entries.ts`) offers six electoral maps to
      every workspace, but the GeoJSON files are in neither the repo nor the image — the backend
      downloads them from blob storage under the reserved `catalog/boundaries/` prefix. Until they
      are uploaded, **every attempt to add any of the six maps fails, in every workspace**. Run
      `npm run boundary-catalog -- build` then `npm run boundary-catalog -- upload` against the
      **production** storage account (`pplcrmcadstorage`). See the `published-boundary-catalog`
      memory for per-map licence notes.
- [ ] **Wipe all test data before launch. Required: decided by the owner on 2026-12-30.** This covers every
      workspace, including the test owner account (user id 1, tenant 1) and the test forms, donations and jobs. - Why it is required: unsubscribes from before `2026-12-26-email-opt-outs.ts` were stored for one campaign
      only and were not copied to `email_opt_outs`. If contacts were kept, other campaigns could still email
      people who had unsubscribed. - Either rebuild the database from the migrations, or empty the tables but keep `kysely_migration`,
      `kysely_migration_lock` and the `ops_watchdog` row of `ops_heartbeats` (the health check needs it). - In blob storage, keep the `catalog/boundaries/` files (first item of this section).

      _Snapshot 2026-07-21: 2 tenants, 8 authusers, 121 persons, 20 form_submissions, 30 donations._

- [x] Clear failed `background_jobs` rows — **done 2026-07-21** (38 exhausted test-period rows deleted;
      remaining rows are `completed` + future-`run_at` scheduled work, not stuck). Other test data kept
      for now; the wipe above removes it before launch.
- [ ] **Migrations become forward-only once there's real data.** The current baseline was pre-ship
      re-squashed; after go-live, never delete/regenerate applied migrations — new change = new dated file
      (see `pplcrm-migrations`).

## 9. Runtime env sanity (verified correct 2026-07-21 ✓)

Re-verified against the live Container App: all expected env vars present (incl. `SENTRY_DSN`,
`OPS_ALERT_EMAIL`), **`ALLOW_MOCK_PAYMENTS` is absent**, `/healthz` 200, `/healthz/worker` 200.

- `NODE_ENV=production`, `MIGRATE_ON_BOOT=false` (migrations run manually, see below).
- `API_URL=https://api.pplcrm.com`, `APP_URL=https://app.pplcrm.com`, `PUBLIC_BASE_DOMAIN=pplforms.com`, `COMPANION_URL=https://go.pplcrm.com` (set by `deploy.yml`; volunteer link emails/texts point here).
- **CORS stays locked to `APP_URL`** — do NOT widen it to `*.pplforms.com`. The public surfaces are
  same-origin by design (the Workers proxy `/api`), so CORS never needs to open up. Widening it is a
  security regression.
- Migrations: **CI runs them** — the `migrate` job in `deploy.yml` (added 2026-07-23 after an outage
  where code shipped ahead of schema) applies pending migrations as the owner role (`PROD_DB_*`
  secrets) before the backend rolls; a migration failure blocks the deploy. Not every
  GitHub-hosted runner has an Azure address, so the job adds a firewall rule named
  `release-<run>-<attempt>` for its own address and removes it after the migration. A `release-` rule
  that stays behind is removed by the next release.
  Manual fallback: `node --env-file=.env.production --import tsx apps/backend/src/app/migrate-cli.ts`
  from an IP allow-listed on the Postgres firewall, using the quoted owner creds. (`migrate-cli.ts`
  needs only the `DB_*` vars — it deliberately does not import `env.ts`, so it never demands the
  app's production secrets.)
  **Firewall gotchas:** the owner's egress IP rotates (CGNAT/Starlink) — allow-list rules are /24s,
  not single IPs (`AllowAdminClient` = `153.67.41.0/24`, old ISP; `AllowAdminClientStarlink` =
  `129.222.193.0/24`, added 2026-07-23). If a manual connection ETIMEDOUTs, check
  `curl https://api.ipify.org` against the rules and widen/add accordingly.

- [ ] **Set `DB_POOL_MAX` to 11**, or remove it, because 11 is the default. It was 20 when §10 was written. Each process
      opens up to this many database connections and three more, and the database (B1ms) allows 35 in total, so 20 is
      too many while a release runs the old and the new version together. Raise it only with a larger database.

```bash
az containerapp show -n pplcrm-api -g pplcrm-cad-prod \
  --query "properties.template.containers[0].env[?name=='DB_POOL_MAX']"
az containerapp update -n pplcrm-api -g pplcrm-cad-prod --set-env-vars DB_POOL_MAX=11 --output none
```

- [ ] **Add the line `# SMS_DAILY_LIMIT_ALL_WORKSPACES=1500` to `.env.production.example`.** It only records that the
      setting exists: without it the limit is 1,500 text messages a day for all workspaces together. Raising it is
      in `PROD-CHECKLIST.md` section 9.
- [x] **Set the passkey relying-party domain** — **done 2026-12-19**: `WEBAUTHN_RP_ID=pplcrm.com` and
      `WEBAUTHN_RP_NAME=pplCRM`, set as plain environment variables on the Container App. Do not change the
      domain: **every passkey already registered would stop working.**

## 10. Scaling & hardening for real traffic (currently sized for a pipeline test)

- [ ] **Postgres is Burstable B1ms** — fine for testing, undersized for production. Scale up (General
      Purpose) before real load; watch connections vs `DB_POOL_MAX` (§9).
- [ ] **Move Postgres to a server with second-region backups** (operator decision 2026-12-19: before production).
      Azure only allows geo-redundant backup to be chosen when a server is **created**, so this means a new
      server, not a setting. Do it while there is little data, and together with the size change above.
  - [ ] Check first: the price of the new server, whether the 12-month free offer covers it, and that the copy
        is stored in Canada East. Backup storage is free up to the server's disk size (32 GB today); the
        second-region copy counts as twice the backup size.
  - [ ] Set `geoRedundantBackup: 'Enabled'` and the new server name in `infra/azure/main.bicep`, and create the
        server with the same extensions and firewall rules. Run `apps/backend/scripts/setup-db-roles.sql` on it.
  - [ ] Stop the API, copy the data, point the Container App **and** the GitHub Actions migration job at the new
        server, start the API, and check `https://api.pplcrm.com/healthz` and sign-in.
  - [ ] Rehearse a restore in Canada East and write down the steps and how long it took. Azure says a regional
        failure can lose up to one hour of recent data.
  - [ ] Update the website in the same change: `apps/website/src/app/legal/security-content.ts` says backups use
        a single region with geo-redundant backup disabled. Bump that document's updated date.
  - [ ] Delete the old server only after the new one has been checked and has its own backups.
- [ ] **Do one trial restore of the database** to a temporary server, with the steps in `PROD-CHECKLIST.md` section 10.
      Nobody has tried them on production. Steps 2 to 4 leave production on its own server. Step 1 stops the background
      jobs and step 5 switches production to the restored server, so try those only before the first real user. Write
      down how long it took. At the end, check which server production uses and delete the other one. This is separate
      from the restore in Canada East above, which needs the new server first.
- [ ] **Buy a GitHub plan and make the repository private** (operator decision 2026-12-19: before production).
      Until then anyone can read the code, the review files that list defects not yet corrected, and old commits
      that contain a personal name. Private repositories have a monthly limit on free GitHub Actions minutes, so
      check the minutes used by a normal week of deploys first. Afterwards, run one Deploy and check that it
      can still download the API image.
- [ ] **Switch Cloudflare Workers to the paid plan** (operator decision 2026-12-19: before production). From
      US$5 a month for the account, with 10 million requests a month included, then US$0.30 per extra million
      (checked 2026-12-19). The free plan stops at 100,000 requests a day, shared by `go.pplcrm.com` and
      `*.pplforms.com`; about 100 volunteers canvassing for 8 hours would use nearly all of it. After switching,
      decide on a Workers spending limit: reaching it can stop every Worker on the account.
- [x] **Release the deny-by-default database rule after the code that needs it** — **done 2026-12-19**. Deploys run
      migrations before the new code starts. `2026-12-19-o-deny-without-workspace.ts` makes the previous version
      of the app see no rows on public pages, at sign-in and in background jobs. So it was deployed in two steps: first the code
      without that file, then that file alone. The code works with the old and the new rule. If a release after
      it must be undone, do not go back to a version from before 2026-12-19 without reversing that migration.
- [ ] **Container App is min 1 / max 1.** `PROCESS_ROLE` decides what a container does: `all` (default), `api`,
      or `worker` (background jobs plus the health checks). To separate them, create a second Container App from
      the same image with `PROCESS_ROLE=worker`, check that `https://api.pplcrm.com/healthz/worker` stays 200,
      and only then set the existing app to `api`. Both apps then need the same secrets and the same image on
      every deploy; `deploy.yml` updates only `pplcrm-api` today. Each process opens up to `DB_POOL_MAX`
      database connections, plus one for its health check and two in a process that runs jobs, so lower `DB_POOL_MAX` first (B1ms allows 35).
  - [ ] Before more than one **API** replica: passkey sign-in keeps its challenge in the memory of one process
        (`lib/webauthn-challenges.ts`), so it fails when the second request reaches another replica. Store
        it in the database first. Sign-in and code limits are already shared between replicas.
  - Recurring jobs are safe with several workers: one database lock covers their scheduling.
- [x] Add HTTP **health probes** via a YAML patch — **applied 2026-07-21** (revision
      `pplcrm-api--0000029`). Container Apps ignores the Docker HEALTHCHECK and
      `az containerapp update` has no probe flags, so YAML is the only path. Liveness must stay on `GET /`
      (process-only) — pointing liveness at `/healthz` would restart-loop the app during a DB
      outage; readiness on `GET /healthz` correctly pulls it from ingress instead. For reference
      (probes survive image deploys; this only ever needs re-doing on an app re-create):

      ```bash
      az containerapp show -n pplcrm-api -g pplcrm-cad-prod -o yaml > /tmp/pplcrm-api.yaml
      # edit: under properties.template.containers[0] add
      #   probes:
      #   - type: Startup
      #     httpGet: { path: /, port: 3000 }
      #     periodSeconds: 5
      #     failureThreshold: 30
      #   - type: Liveness
      #     httpGet: { path: /, port: 3000 }
      #     periodSeconds: 30
      #     failureThreshold: 3
      #   - type: Readiness
      #     httpGet: { path: /healthz, port: 3000 }
      #     periodSeconds: 30
      #     failureThreshold: 3
      az containerapp update -n pplcrm-api -g pplcrm-cad-prod --yaml /tmp/pplcrm-api.yaml
      ```

                        One-time op — later `az containerapp update --image` deploys don't touch probes.

- [x] Review backups/retention on Postgres and Blob; confirm they match the retention windows the marketing
      site claims (see `pplcrm-website-claims`). **Verified 2026-07-21:** PG Flexible Server = 7-day
      retention, Canada Central, geo-redundant backup disabled — matches the site's "retained for 7 days
      in Canada" claim exactly. Blob soft-delete is **off** (site makes no blob-backup claim; deleted
      blobs vanish immediately, which is consistent with — stronger than — the deletion promise).
- [x] **Orphaned availability webtests / App Insights.** Superseded 2026-09-16: the Azure web
      tests were replaced wholesale by the Cloudflare uptime Worker (`infra/uptime-edge`), and the
      web tests, their availability alerts, `pplcrm-appinsights-cad` and the `pplcrm-logs-cad`
      workspace are deleted from the resource group once the Worker's first test alert is
      confirmed (see the next item). Container App logs go to the auto-created
      `workspace-pplcrmcadprod3lgn` workspace, which is untouched.
- [ ] **Verify the uptime Worker pages you.** Add the `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
      `TWILIO_FROM_NUMBER`, `POSTMARK_SERVER_TOKEN` repository secrets (same values the backend
      uses), then run the **Deploy infra (monitoring)** workflow by hand with _Send a test alert_
      ticked. Expect one SMS and one email. Until this passes, the Azure web tests stay in place.
- [ ] **Probe the static edge surfaces at launch**: add `https://app.pplcrm.com/` and
      `https://go.pplcrm.com/` (`expect: 200`) to `TARGETS` in `infra/uptime-edge/wrangler.toml`
      and merge. Pre-launch they are off because they only fail when Cloudflare itself is down or
      a Pages/Worker deploy breaks; at launch, catching a broken Pages deploy or an expired
      custom-domain cert is worth the (free) extra fetches.
- [ ] **Keep the daily health report running on the operator's Mac.** `tools/ops/daily-health/`
      (added 2026-08-31) is a launchd job that once a day collects the HTTP checks, latest deploy
      and failed CI runs, Azure alerts/restarts/Postgres peaks and (optionally) Sentry, has
      headless Claude write a GREEN/YELLOW/RED summary to `~/pplcrm-ops/latest.md` and shows a
      macOS notification. Install/refresh with `tools/ops/daily-health/install.sh`; when the
      report shows "AZURE UNAVAILABLE", run `az login` on that Mac. It is a review layer only —
      the Cloudflare uptime Worker above remains the thing that pages.
- [ ] Consider putting `api.pplcrm.com` behind the Cloudflare proxy (currently DNS-only/grey for the managed
      cert). Optional. **Decide together with the `TRUST_PROXY` measurement below.** Note (2026-08-28):
      this is the actual denial-of-service protection for the API domain. The application-level rate
      limits (per-IP, plus 120/min per workspace on the keyed `/api/zapier/*` endpoints) stop key
      brute-forcing and runaway integrations, but nothing in front of the Container App absorbs a
      volumetric flood while the record stays unproxied.
      If you do proxy it (2026-12-20): newsletter images are served from
      `https://api.pplcrm.com/api/newsletter-images/<id>.<jpg|png|gif>` to recipients' mail programs,
      mostly through Gmail's image proxy and Apple Mail Privacy Protection. Exclude that path from Bot
      Fight Mode, managed challenges and any WAF rule that challenges unknown clients, or images in
      sent emails stop loading. Cloudflare caches those extensions by default, which is wanted (the
      route sends `Cache-Control: public, max-age=31536000, immutable`). The address is written into
      sent email and can never move off this hostname.
- [ ] **Measure the real proxy hop count behind `TRUST_PROXY=1`** (open since the second review).
      Log `req.ip` / `x-forwarded-for` / `cf-connecting-ip` for one request arriving through a
      Cloudflare Worker (`*.pplforms.com` or `go.pplcrm.com`) and one arriving direct at
      `api.pplcrm.com`. If Worker-path requests carry **two** proxy hops, every per-IP rate limit
      on the public donation/form/companion endpoints currently treats all Worker traffic as **one
      shared bucket** (one caller can exhaust it for everyone). Adjust `TRUST_PROXY` per the
      finding — and re-measure if `api.pplcrm.com` later moves behind the Cloudflare proxy.
- [ ] **Publish the pplCRM Zapier app (required before launch)** from the Zapier developer account. The app definition lives
      in `tools/zapier-app/` (five person-event instant triggers, create-or-update/tag/untag
      actions, find-person search, workspace-API-key auth); its README has the exact commands —
      `zapier register` once, then `zapier validate` + `zapier push`, then `zapier promote` plus
      Zapier's app review to appear in their public directory. The backend endpoints it calls are
      already deployed. **The website already says the app is available** (owner decision
      2026-12-31): the Zapier row on the comparison pages says "Yes"
      (`apps/website/src/app/compare/compare-features.ts`), and the forms help article has a
      "Connect pplCRM in Zapier" section (`libs/common/src/lib/help/articles/engagement.ts`).
      After Zapier lists the app, follow that section once as a customer and correct any step
      that differs. If the app is not listed by launch, change the row back to "Partly" and
      remove the section.

## 11. Final go-live smoke test (against live keys)

1. Sign up a **real external** email → verification email arrives (Postmark live) → verify →
   **the closed-beta approval hold**: the new workspace stalls at "waiting for approval" until ops
   clicks the approve link in the email sent to `OPS_ALERT_EMAIL` (see the `pplcrm-beta-approval`
   skill; verify `AUTO_APPROVE_TENANTS` is absent in prod) → approve → log in. Decide whether the
   gate stays on at launch.
2. Upgrade to a paid plan → **live** Stripe checkout → webhook flips the plan → publish a form.
3. Submit a form at `<org>.pplforms.com/f/:slug`; make a test donation at `<org>.pplforms.com/d/:slug`.
4. Companion: open a `/t/:token` link, get the **real** SMS code (Twilio live), verify.
5. Connect a Gmail and an Outlook mailbox (OAuth consent works for non-test users).
6. Confirm no secrets/log spam in the browser console; maps render.
7. In a newsletter, attach a file and add a picture. Reopen the newsletter and check that both open.
8. Import a small people file, and check that the imported people are in the list.
9. Open Settings → Boundaries in a **Free** workspace: it must say that maps need the Movement plan or the Campaign
   add-on. Open it in a **Movement** workspace: add a map, and check that it is drawn.

## 12. Multi-region (deferred, not designed)

US/EU expansion: the Azure infra is parameterized Bicep (`infra/azure/`), but **multi-region tenant routing
is undesigned**. Don't attempt a second region without a routing design first. Data residency strategy is in
the `donations-residency-strategy` memory.

---

### Quick reference — the latent bugs already fixed this cycle (don't reintroduce)

- esbuild prod build must keep deps **external** + `jsdom`/`dompurify` are **runtime** deps.
- `wrangler.toml` `routes` must be **top-level** (before any `[table]`) or it becomes a phantom `vars.routes`.
- The frontend `_redirects` must NOT be in the bundle a Worker serves (Pages-only; injected in CI).
- The `_headers` file of each static site is written during the deploy by `tools/deploy/static-headers.mjs`. The forms Worker and the CRM app publish the same folder with different headers, so keep those steps in their order. Browsers block scripts, requests and frames from any address that file does not list, so a new outside service (or a new storage account) needs its address added there.
- `import.meta.env` is Vite-only — the maps key is baked via esbuild `define` + CI placeholder substitution.
- The CI Cloudflare token needs **Zone · Workers Routes · Edit** (all zones).
