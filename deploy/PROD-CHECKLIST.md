# pplCRM Production Go-Live Checklist

> **STATUS 2026-07-21: initial bring-up is COMPLETE.** Everything below was executed and the stack is
> live in test/pipeline mode (topology table in [`GO-LIVE-CHECKLIST.md`](./GO-LIVE-CHECKLIST.md) §0).
> Unchecked boxes below are historical — they were done but not ticked during the deploy sprint —
> **with one exception:** the §4 "Platform sending domain (`send.pplcrm.com`)" block postdates
> bring-up and is **genuinely not done**; it is a launch step (pair it with the shared From-address
> policy in the newsletter worker). All other _remaining_ work (test→live keys, provider approvals,
> data wipe, scaling) is tracked in `GO-LIVE-CHECKLIST.md`; work from that file, not this one.

Target stack: **Azure** (Container Apps API + Postgres + Blob, Canada Central) + **Cloudflare** (DNS, TLS,
Pages for the marketing site + `app.`, Workers for `go.` and `*.pplforms.com`). No edge VM; `api.pplcrm.com`
(the `pplcrm-api` Container App) is the only Azure compute.
Full rationale in `~/.claude/plans/deployment-plan-we-had-indexed-fox.md`. Work top to bottom.

Origins: `pplcrm.com` (marketing) · `app.pplcrm.com` (CRM) · `api.pplcrm.com` (backend) ·
`go.pplcrm.com` (companion) · `*.pplforms.com` (per-org public forms/events/donations).

---

## 0. Accounts & tooling

- [ ] Azure subscription with permission to create resources in **Canada Central**.
- [ ] Cloudflare account (Free is fine) managing DNS for `pplcrm.com` **and** `pplforms.com` (register `pplforms.com` if not owned).
- [x] `*.pplforms.com` origin — **DECIDED 2026-07-15: Cloudflare Worker** (`infra/pplforms-edge`, committed):
      serves the SPA as static assets + proxies `/api/*` same-origin (see §1).
- [x] `app.pplcrm.com` / `go.pplcrm.com` origin — **DECIDED 2026-07-15: fully serverless (Option B).** `app.` → a
      **Cloudflare Pages** project (static CRM SPA, `dist/apps/frontend`). `go.` → a **Cloudflare Worker** (companion
      SPA `dist/apps/companion` + `/api/*` proxy, templated off `infra/pplforms-edge`). **No VM, and the
      `pplcrm-edge` Caddy Container App is retired** — remove its `deploy.yml` step; `deploy/Caddyfile` +
      `Caddy.Dockerfile` become dead. Build tasks tracked in §1/§3/§5.
- [ ] GitHub repo admin (to set Actions secrets/variables and GHCR package visibility).
- [ ] Local tooling: `az` CLI, `docker`, `git`. (Decide: GitHub-runner deploy vs. hand-run.)
- [ ] Decide the companion subdomain name — plan uses `go.pplcrm.com` (rename in `environment.prod.ts` if different).

## 1. Domains & DNS (Cloudflare)

**Cloudflare Free is sufficient to launch.** The paid tiers (Pro/Business/Enterprise) sell security/perf
hardening (WAF, bot management, rate limiting, advanced DDoS, SLA) — nice later, not required. Free gives
DNS, Pages, Universal SSL, proxied CDN, and basic DDoS.

The single subdomains under the serverless edge (§0). Universal SSL covers them on Free. Several records are
created **when their target exists** (noted inline), so this section interleaves with §3 (backend) and §5
(Pages/Worker deploys) rather than being added all up-front:

- [ ] **SSL/TLS mode → Full (strict)** on **both** zones (`pplcrm.com` + `pplforms.com`). Can be set now. Only
      materially matters for `api.pplcrm.com` (validates the ACA managed cert); harmless for the Pages/Worker hosts,
      which have no external origin.
- [ ] `pplcrm.com` (apex + `www`) → **Cloudflare Pages** (marketing). Add from the marketing Pages project's
      **Custom domains** tab — it auto-creates the proxied records (do NOT hand-add). — §5.
- [ ] `app.pplcrm.com` → **Cloudflare Pages** (CRM SPA, a **second** Pages project serving `dist/apps/frontend`).
      Add `app.pplcrm.com` under that project's Custom domains tab (auto-creates the proxied CNAME). — §5.
- [ ] `go.pplcrm.com` → **Worker**. Add a **proxied** placeholder record (`AAAA go` → `100::`) so Cloudflare
      answers, then bind the `go` Worker to route `go.pplcrm.com/*`. — Worker built at §3, deployed at §5.
- [ ] `api.pplcrm.com` → **proxied** (orange) CNAME to the `pplcrm-api` Container App FQDN, **and** bind
      `api.pplcrm.com` as a custom domain on that Container App (managed cert). — once the app exists (§3).

**`*.pplforms.com` (per-org tenant subdomains).** (Facts re-verified 2026-07-15 against current Cloudflare/Azure
docs.) Cloudflare **proxies wildcard records on ALL plans** (since Sept 2021 — "Wildcard proxy for everyone"), and
Free's **Universal SSL already covers `*.pplforms.com`** (first-level wildcard) — no Advanced Certificate Manager
needed. Azure Container Apps custom domains are exact-hostname-only (no wildcard bindings), so wildcard traffic
can't land on the ACA edge directly — but that does **not** force a VM, because the API stays on `api.pplcrm.com`.
**DECIDED 2026-07-15 — Cloudflare Worker** (`infra/pplforms-edge`, committed): it serves the built Angular SPA as
static assets and reverse-proxies `/api/*` to `api.pplcrm.com` so every public call is **same-origin** — which is
why backend CORS stays locked to the CRM origin (do **not** widen it). No origin cert, no static IP, no NSG cron;
static requests + `/api/*` proxy invocations sit within Cloudflare's free tier. Everything stays on Cloudflare Free.

- [ ] `*.pplforms.com` → **proxied** (orange) placeholder wildcard record (`AAAA *` → `100::`, or `A *` →
      `192.0.2.1`) so Cloudflare answers for the subdomains and the Worker route (`*.pplforms.com/*`) fires.
- [ ] SSL/TLS mode **Full (strict)**; confirm Universal SSL lists `*.pplforms.com` under Edge Certificates.
- [ ] Deploy the Worker per `infra/pplforms-edge/README.md` (`nx build frontend` → `wrangler deploy`).
- [ ] Tenant resolves via the `?t=<org>` query the SPA appends from its own subdomain; the Host-based fallback
      needs `PUBLIC_BASE_DOMAIN=pplforms.com` (§4, now set in `deploy.yml`).

Not chosen (recorded so it isn't relitigated from stale facts):
**VM + Caddy** — an always-on box with a wildcard Origin CA cert, a static IP, and an NSG-lock-to-Cloudflare cron
is more machinery than serving a static SPA + one proxied path prefix warrants; superseded by the Worker.
**`pplcrm-edge` Container App** — an always-on min-1 replica bills ~US$10–15/mo for the same static-serving job;
not needed. **Azure Front Door** (Standard ~US$35/mo base + egress) supports wildcard managed certs (GA June 2025)
but layers a second CDN behind Cloudflare and needs Host-header surgery for ACA. Revisit only if the Worker's free
tier is outgrown.

## 2. Azure — data layer

- [ ] Create **Azure Database for PostgreSQL Flexible Server** in Canada Central; note host/port.
- [ ] Create the `pplcrm` database.
- [ ] Run `apps/backend/scripts/setup-db-roles.sql` **as a superuser**, substituting `:owner_pw`,
      `:app_pw`, `:current_owner` → creates `pplcrm_owner` (DDL/migrations) and `pplcrm_app` (runtime, RLS-bound).
- [ ] Confirm the runtime role is **`pplcrm_app`**, never the owner (RLS depends on it).
- [ ] Configure Postgres firewall/VNet so (a) the Container Apps env and (b) the migrate runner can reach it.
- [ ] Create the **Azure Blob** storage account + `uploads` container in Canada Central; grab the connection string.
- [ ] (Optional) tighten the Blob container CORS from the code's default `*`.

## 3. Azure — compute

- [ ] Register providers (fresh subscription): `az provider register --namespace Microsoft.App --wait`,
      `--namespace Microsoft.OperationalInsights --wait`, `--namespace Microsoft.Insights --wait`, and
      `--namespace Microsoft.AlertsManagement --wait` (the last two are needed by monitoring.bicep —
      availability tests/action groups/metric alerts fail with `MissingSubscriptionRegistration` without them).
- [ ] Create a **Container Apps environment** in Canada Central (hosts only `pplcrm-api`; the `*.pplforms.com` and
      `go.` edges are Cloudflare Workers, and `app.` is Cloudflare Pages — none of them run here).
- [ ] Grant pull access to **GHCR** for the backend image `ghcr.io/pplcrm-org/pplcrm/backend` (registry credential
      on the app, or make the GHCR package public).
- [ ] Create app **`pplcrm-api`** — **deferred to §5**: it needs the CI-built image _and_ the §4 env vars, so it's
      created there in one shot. Target config: ingress **external**, **targetPort 3000**, **min 1 / max 1** replica,
      liveness probe `GET /`, readiness probe `GET /healthz` (probes are YAML-only — exact patch in
      GO-LIVE-CHECKLIST §10; liveness must NOT hit `/healthz` or a DB outage restart-loops the app).
- [ ] Bind custom domain `api.pplcrm.com` (managed cert) + add the proxied `api.` CNAME (§1) — **after the app
      exists (§5)**.

Edge for `app.` / `go.` — **serverless (Option B, §0): NO VM.** `app.pplcrm.com` → a Cloudflare **Pages** project
serving `dist/apps/frontend`; `go.pplcrm.com` → a Cloudflare **Worker** (companion SPA + `/api/*` proxy). Both are
built/deployed in §5. The `pplcrm-edge` Caddy Container App is **retired** — don't create it, remove its `deploy.yml`
step; `deploy/Caddyfile` + `Caddy.Dockerfile` are dead and can be deleted.

## 4. Secrets & config

Set the backend env on `pplcrm-api` (from `.env.production.example`). Required first:

- [ ] `SHARED_SECRET` (generate, e.g. `openssl rand -base64 48`).
- [ ] `OAUTH_TOKEN_ENC_KEY` (generate — REQUIRED if any real mailbox is connected; else tokens store plaintext).
- [ ] DB: `DB_HOST`, `DB_PORT`, `DB_NAME=pplcrm`, `DB_USER=pplcrm_app`, `DB_PASSWORD`, `DB_SSL=true`.
- [ ] `DB_MIGRATION_USER=pplcrm_owner`, `DB_MIGRATION_PASSWORD` (used only by the migrate step).
- [ ] Origins: `NODE_ENV=production`, `HOST=0.0.0.0`, `PORT=3000`, `API_URL=https://api.pplcrm.com`,
      `APP_URL=https://app.pplcrm.com`, `TRUST_PROXY=1`. (`PUBLIC_BASE_DOMAIN=pplforms.com` and
      `COMPANION_URL=https://go.pplcrm.com` are now set on `pplcrm-api` by `deploy.yml` via
      `--set-env-vars` — no separate manual step.)
- [ ] `MIGRATE_ON_BOOT=false`.
- [ ] Blob: `AZURE_STORAGE_CONNECTION_STRING`, `AZURE_STORAGE_CONTAINER=uploads`.
- [ ] **Confirm `ALLOW_MOCK_PAYMENTS` is NOT set** anywhere (would accept forged payments).
- [ ] Integration keys (most mock silently if unset; **the backend refuses to start in production without
      `SENDGRID_API_KEY` and `POSTMARK_SERVER_TOKEN`**, as it does for the Stripe keys and the two mail webhook
      keys): Stripe (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
      `STRIPE_PLAN_GRASSROOTS_PRICE_ID`, `STRIPE_PLAN_MOVEMENT_PRICE_ID`, `STRIPE_CAMPAIGN_ADDON_PRICE_ID`,
      `STRIPE_EXTRA_SEAT_PRICE_ID`, `STRIPE_EXTRA_SEAT_ANNUAL_PRICE_ID`, `STRIPE_CUSTOM_DOMAIN_PRICE_ID`,
      `STRIPE_CUSTOM_DOMAIN_ANNUAL_PRICE_ID`), Cloudflare for custom domains (`CLOUDFLARE_API_TOKEN`,
      `CLOUDFLARE_ZONE_ID` — see `infra/pplforms-edge/README.md`, "Customers' own domains"), Postmark
      (`POSTMARK_SERVER_TOKEN`, `POSTMARK_FROM_EMAIL`, `POSTMARK_WEBHOOK_TOKEN`), SendGrid
      (`SENDGRID_API_KEY`, `SENDGRID_WEBHOOK_VERIFICATION_KEY`, `SENDGRID_FREE_TIER_SUBUSER`,
      `SENDGRID_SHARED_SENDING_DOMAIN` — see "Platform sending domain" below), Twilio
      (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`), Google (`GOOGLE_MAPS_API_KEY`,
      `GOOGLE_CLIENT_ID/SECRET`, `GOOGLE_REDIRECT_URI=https://api.pplcrm.com/auth/google/callback`),
      Microsoft (`MS_CLIENT_ID/SECRET`, `MS_TENANT_ID`, `MS_REDIRECT_URI=https://api.pplcrm.com/auth/ms/callback`).

### Platform sending domain (`send.pplcrm.com`)

What a tenant sends from when it has no domain of its own to authenticate. Without it, anyone
whose only address is a Gmail or Outlook account cannot send at all: you cannot DKIM-sign as
`gmail.com`, so DMARC alignment fails and mailbox providers filter or reject the mail.

**It must be a domain of its own, never `pplcrm.com`.** Reputation at Gmail and Yahoo attaches to
the From domain and the DKIM `d=` domain regardless of which ESP's IPs carried the message, so
sharing a domain with Postmark's transactional mail would let one tenant's spam complaints degrade
delivery of password resets and email verification. The backend refuses to enable the feature (and
logs an error) if `SENDGRID_SHARED_SENDING_DOMAIN` matches the domain in `POSTMARK_FROM_EMAIL`.

- [ ] In SendGrid → Sender Authentication, **authenticate `send.pplcrm.com` as a new domain**
      (automated security on). This is separate from the existing `pplcrm.com` authentication —
      which appears in the list under its generated return-path subdomain (`em####.pplcrm.com`) and
      must be left alone for transactional mail. The new one appears the same way
      (`em####.send.pplcrm.com`); the DKIM signing domain is `send.pplcrm.com`.
- [ ] Add the three generated CNAMEs to Cloudflare DNS, **Proxy status: DNS only**. Proxying breaks
      them. Then verify in SendGrid.
- [ ] **Associate the domain authentication with `SENDGRID_FREE_TIER_SUBUSER`.** Parent-level
      authentication does NOT sign mail sent `on-behalf-of` a subuser (see the comment on
      `resolveWhitelabelCredentials` — "subuser sends stay unsigned"), and free-plan newsletters go
      out through that subuser. Skipping this breaks DKIM alignment for exactly the tenants the
      shared domain exists to serve, while paid tenants on the parent key look fine.
      API: `POST /v3/whitelabel/domains/{id}/subuser`.
- [ ] Add a DMARC TXT record at `_dmarc.send.pplcrm.com`. Start at `p=none` with a `rua=` address,
      then tighten to `p=quarantine`/`p=reject` once reports are clean. This is a second DMARC
      record alongside `_dmarc.pplcrm.com`, which is correct: they are different names, and the
      explicit subdomain record is what lets the two domains carry independent policies. (Two
      records at the SAME name is the broken case — receivers discard the policy entirely.)
- [ ] If `rua=` points at a mailbox on a different domain than the record's own (e.g.
      `_dmarc.send.pplcrm.com` reporting to `hello@pplcrm.com`), publish the external-destination
      authorization so stricter receivers still send reports:
      `send.pplcrm.com._report._dmarc.pplcrm.com  TXT  "v=DMARC1"`.
- [ ] Set `SENDGRID_SHARED_SENDING_DOMAIN=send.pplcrm.com` on `pplcrm-api`.
- [ ] Send one real newsletter **from a FREE-plan tenant** (the subuser path — a paid tenant will
      not exercise it) and confirm `d=send.pplcrm.com` in the received headers, plus the
      `List-Unsubscribe` check in `docs/deliverability-w1-list-unsubscribe.md`.
- [ ] **Update the website copy in the same change as the env var.** While the feature is off the
      site's "sent from your own verified domain" wording is still true; switching it on is what
      makes that wording wrong. The pages are listed in the `pplcrm-website-claims` skill under
      "Platform sending domain" (EULA §8, security page, privacy subprocessors, the FAQ's "Why do
      I verify a domain before sending?"), and the legal documents need their `updated:` dates
      bumped.

GitHub Actions (for the CI pipeline in `.github/workflows/deploy.yml`):

> Corrected 2026-08-13 against what the workflows actually read (this list previously named
> `DB_HOST`/`DB_PORT`/`DB_NAME`/`SHARED_SECRET`, none of which any workflow reads — the accurate
> table also lives in `GO-LIVE-CHECKLIST.md` §1).

- [x] Secrets: `VITE_GOOGLE_MAPS_API_KEY`, `PROD_DB_HOST`, `PROD_DB_NAME`, `PROD_DB_MIGRATION_USER`,
      `PROD_DB_MIGRATION_PASSWORD`, `AZURE_CREDENTIALS`, `CLOUDFLARE_API_TOKEN`,
      `CLOUDFLARE_ACCOUNT_ID`, `OPS_ALERT_SMS_NUMBER` (deploy-infra.yml). No `SHARED_SECRET` and no
      `DB_PORT` — the backend's runtime secrets live on the Container App, not in GitHub.
- [x] Variables: `AZURE_RESOURCE_GROUP=pplcrm-cad-prod`, `AZURE_API_APP=pplcrm-api`,
      `CF_PAGES_PROJECT` (marketing site), `CF_APP_PAGES_PROJECT` (the CRM SPA Pages project —
      read at deploy.yml's app-deploy step).
- [x] Worker deploy steps for `infra/pplforms-edge` and `infra/go-edge` are **in `deploy.yml`**
      (done during bring-up; the old "add a Worker deploy step / reconcile pplcrm-edge" to-do is
      complete — the Caddy Container App is retired).
- [x] The **migrate job's runner reaches Postgres** via the `AllowAzureServices` firewall rule
      or, when the runner has no Azure address, via a temporary `release-…` rule that the job adds for
      its own address and then removes.
- [ ] `VITE_GOOGLE_MAPS_API_KEY` restricted by HTTP referrer at Google (it ships to the browser).

## 5. First deploy

- [ ] Create the Cloudflare **Pages** project for the marketing site (`CF_PAGES_PROJECT`), custom domain `pplcrm.com`.
- [ ] Push `feat/production-deployment` and open/merge the PR (workflow triggers on `main`), **or** run each step by hand:
  - [ ] `npx nx run-many -t build -p backend frontend companion website --configuration=production` (with `VITE_GOOGLE_MAPS_API_KEY`).
  - [ ] Build & push images: `apps/backend/Dockerfile` → GHCR `backend` (and `deploy/Caddy.Dockerfile` → GHCR
        `edge` **only if** you keep an `app.`/`go.` VM — §0).
  - [ ] **Migrate** as owner: `npx tsx apps/backend/src/app/migrate-cli.ts` with `DB_MIGRATION_*` env (from repo root).
  - [ ] `az containerapp update` `pplcrm-api` to the new image tag; `app.`/`go.` edge (if kept):
        `az vm run-command invoke` (docker pull + restart) — §0.
  - [ ] `wrangler pages deploy dist/apps/website --project-name=<CF_PAGES_PROJECT>`.
  - [ ] Deploy the forms Worker: from `infra/pplforms-edge`, `wrangler deploy` (serves `*.pplforms.com`; see its README).

### Visitor address behind the Workers (one secret, stored in three places)

`go.pplcrm.com` and `*.pplforms.com` reach the backend through Cloudflare Workers. Until this secret is
set, the backend sees a Cloudflare address for those visitors, and unrelated visitors share the
per-address request limits. Run once from the repository root, after `az login` and
`npx wrangler login`. The same commands rotate the secret; between the first and the last command,
visitors share limits again and nothing else changes.

```bash
EDGE_PROXY_SECRET="$(openssl rand -hex 32)"
az containerapp secret set -n pplcrm-api -g pplcrm-cad-prod --secrets "edge-proxy-secret=$EDGE_PROXY_SECRET" --output none
az containerapp update -n pplcrm-api -g pplcrm-cad-prod --output none \
  --set-env-vars EDGE_PROXY_SECRET=secretref:edge-proxy-secret "EDGE_PROXY_SECRET_SET_AT=$(date +%s)"
printf %s "$EDGE_PROXY_SECRET" | (cd infra/go-edge && npx wrangler@4 secret put EDGE_PROXY_SECRET)
printf %s "$EDGE_PROXY_SECRET" | (cd infra/pplforms-edge && npx wrangler@4 secret put EDGE_PROXY_SECRET)
unset EDGE_PROXY_SECRET
```

`EDGE_PROXY_SECRET_SET_AT` is not read by the app. It makes Azure start a new revision, which is what
loads the new value when the secret is rotated.

The first `az` command says the app must be restarted. The second one does that; no separate restart is
needed.

- [x] Secret set in the Container App, `go-edge` and `pplforms-edge`. Checked in production on
      2026-12-18: the server logs the visitor's own address through both Workers and ignores forged ones.

## 6. Register with third-party providers (first launch)

All webhook/redirect URLs are on **`api.pplcrm.com`**:

- [ ] Stripe billing webhook → `POST /api/billing/webhook` (secret = `STRIPE_WEBHOOK_SECRET`).
- [ ] Stripe donations **Connect** webhook → `POST /api/donations/webhook` (one platform endpoint, no
      per-tenant token; secret = `STRIPE_CONNECT_WEBHOOK_SECRET`) — see "Stripe Connect (donations)".
- [ ] Postmark bounce/complaint webhook → `POST /api/postmark/webhook` (header `X-Postmark-Webhook-Token`).
- [ ] SendGrid signed-event webhook → `POST /api/newsletters/webhook`.
- [ ] Google OAuth: add redirect `https://api.pplcrm.com/auth/google/callback` in Google Cloud console.
- [ ] Microsoft OAuth: add redirect `https://api.pplcrm.com/auth/ms/callback` in the Azure app registration.
- [ ] Verify sending domains (SPF/DKIM) in Postmark + SendGrid for your from-addresses.

### Stripe Tax (platform billing — Dashboard setup, no env vars)

Subscription Checkout is created with `automatic_tax` enabled; until Tax is configured in the
Dashboard, **live checkout-session creation fails**. One-time setup in the platform Stripe account
(test mode and live mode separately):

- [ ] Enable Stripe Tax (Dashboard → Settings → Tax) and set the **origin/head-office address**.
- [ ] Set the **preset product tax code** to the SaaS (business-use) code and **default tax
      behavior = exclusive** (tax is added on top of listed plan prices — decided 2026-07-16).
- [ ] Set `tax_behavior = exclusive` on both live plan Prices (`STRIPE_PLAN_GRASSROOTS_PRICE_ID`,
      `STRIPE_PLAN_MOVEMENT_PRICE_ID`) and on the add-on and extra-user Prices.
- [ ] Add **tax registrations** for every jurisdiction where we're registered to collect.
      Everywhere else Stripe calculates zero tax and charges no Tax fee — that is correct behavior,
      not a bug.
- [ ] Billing Portal configuration: allow customers to **update billing address** (keeps the
      renewal-invoice tax location current) — Settings → Billing → Customer portal.
- [ ] Billing Portal configuration: turn **off** "Cancel subscriptions" and "Switch plans". Both are done on
      the app's Billing page, which refuses a smaller plan while the workspace has more users than it
      includes. The portal cannot check that. Same page as above, in test mode and in live mode.
- [ ] Ongoing (operations, not launch): watch Dashboard → Tax → **Thresholds** and add
      registrations as economic-nexus thresholds are crossed.
- [ ] Donations are intentionally **excluded** from Stripe Tax — the campaign is merchant of
      record there. Do not enable tax on the donations path.

### Stripe Connect (donations — Dashboard setup)

Donations run as **Connect direct charges** on each tenant's connected account (Express dashboard,
Stripe-owned losses, campaign pays Stripe's processing fees; platform takes
`DONATIONS_PLATFORM_FEE_PERCENT` = 1%). One-time setup in the platform Stripe account (test and
live separately):

- [ ] Enable Connect as a **Platform** (not Marketplace) and **complete the platform profile**
      (Dashboard → Connect → Settings).
- [ ] Switch on **Accounts v1 support** (Dashboard → Settings → Developers → API policies). It is off on
      new platforms, and "Connect with Stripe" then fails. It is set for each sandbox and for live
      separately.
- [ ] Set Connect **branding** (name, icon, colors) — it appears in tenants' hosted onboarding and
      their Express dashboard.
- [ ] After Connect is enabled, create a webhook endpoint with **"Events from: Connected accounts"** (it
      cannot be changed later; an endpoint for "Your account" receives no gift events) at
      `https://api.pplcrm.com/api/donations/webhook`, subscribed to: `checkout.session.completed`,
      `invoice.payment_succeeded`, `invoice.payment_failed`, `customer.subscription.updated`,
      `customer.subscription.deleted`, `charge.refunded`, `refund.failed`, `charge.dispute.created`,
      `charge.dispute.funds_withdrawn`, `charge.dispute.closed`, `account.updated`. Its signing secret is
      `STRIPE_CONNECT_WEBHOOK_SECRET` (distinct from the billing endpoint's `STRIPE_WEBHOOK_SECRET`).
- [ ] Cost note: Express-dashboard connected accounts carry Stripe's per-**monthly-active**-account
      fee (~US$2) — priced into the Express choice (decided 2026-07-16).
- [ ] Tenants onboard **in-app** (Workspace → Donations → "Connect with Stripe"); nothing to do per
      tenant in the platform Dashboard.

## 7. App-level / per-tenant config

- [ ] Decide & document the **data-residency** posture (Canada-only v1 recommended; donations are
      Stripe-only and Stripe stores payment data in the US — disclosed in the privacy policy).
- [ ] Per-tenant donation setup happens in-app: Stripe Connect onboarding (no keys); plus
      `donations.residency_acknowledged` (donations are **fail-closed** until acknowledged).
- [ ] Per-tenant sending: `communications.sendgrid_api_key` + verified domains (in-app).

## 8. Verification (smoke test after deploy)

- [ ] `curl https://api.pplcrm.com/healthz` → 200 `{status:"ok"}` (DB reachable); `GET /` → 200. (CI now
      runs this automatically after every backend deploy — the "Smoke test backend /healthz" step in
      `deploy.yml` fails the workflow if the new revision doesn't answer.)
- [ ] `curl https://api.pplcrm.com/healthz/worker` → 200 `{status:"ok"}` once the ops watchdog has run
      (≤5 min after boot); 503 `{status:"stale"}` means the in-process job worker isn't beating.
- [ ] `https://app.pplcrm.com` loads; sign up a throwaway tenant; verify email actually arrives (Postmark).
- [ ] Cross-origin works: CRM (app.) reaches tRPC (api.) — you're logged in and data loads.
- [ ] `https://<org>.pplforms.com/f/<slug>` loads a public form; submit it (confirms wildcard DNS/TLS + `?t=` tenant resolution).
- [ ] `https://go.pplcrm.com/t/<token>` (or `/r/<token>`) loads with no asset 404s.
- [ ] `https://<org>.pplforms.com/d/<slug>` renders donation checkout (the Worker rewrites `/d/*` → the backend's
      `/api/forms/d/*` and injects `?t=<org>`); unacknowledged-residency tenant is blocked (**403**).
- [ ] A map view shows real tiles (not grey) — confirms `VITE_GOOGLE_MAPS_API_KEY`.
- [ ] Fire a Stripe test event + a Postmark test bounce → rows land in `webhook_events` / `email_suppressions` and drain.
- [ ] `https://pplcrm.com` loads; "Log in" deep-links to `https://app.pplcrm.com/signin`; `/api/geo-rates` returns a region.
- [ ] Logs are production JSON (not pino-pretty); `NODE_ENV=production`.

## 9. Post-launch / operations

- **Re-queue failed Stripe events.** A stored Stripe event is tried eight times over about 10 h 40 min,
  then stays `failed` in `webhook_events` (reported by the ops digest email, deleted after 90 days).
  Once the cause is fixed, from an IP allowed through the Postgres firewall:
  `node --env-file=.env.production --import tsx apps/backend/src/app/requeue-webhook-events-cli.ts`
  lists the failed events and changes nothing; add event ids, or `--all`, to queue them again.
  Re-processing an event does not record a payment twice.

- **After a long outage, or after a wrong webhook secret, wait for the check for missed events.** Stripe
  stops delivering an event after three days, and SendGrid after 24 hours. The daily job
  `recover_missed_events` asks both for what never arrived. It starts by itself when the backend runs
  again, if its last run is a day ago. The ops email then says how many events were found, or which
  account could not be asked and why. An account that could not be asked is asked for the same time on
  the next day. Then:
  1. Check that the `status` of the Stripe events in `webhook_events` becomes `processed`. For failed
     ones, see the item above.
  2. If the outage was longer than 30 days, the email names a time that Stripe no longer has events of.
     Compare the payments, refunds and disputes of that time in the Stripe dashboard with the donations
     in pplCRM, for the platform account and each connected account, and correct them by hand.
  3. SendGrid gives only the bounced addresses and the spam complaints. pplCRM stops sending to them. The
     delivered, opened, clicked and bounced numbers of newsletters sent just before or during the outage
     stay too low, and the automatic pause for many bounces does not count these. If the email reports
     many, look at the workspaces that sent in that time.
  4. Postmark events are not checked.

- **Go back to an earlier build: the web apps first, then the backend.** The CRM app, the public forms
  site and the volunteer app are published separately from the backend. A release publishes the backend
  first, so older apps work with a newer backend. The other way round is not safe: an older backend
  drops fields it does not know without an error. For example, "Export selected" can then export the
  whole list, and a door survey can clear an answer that nobody changed. So put all four back to the
  same commit, in this order:

  1. Find the release of that commit under Actions → Deploy on GitHub, and note when it ran.
  2. In the Cloudflare dashboard, under Workers & Pages, open **Deployments** of each of these and roll
     back to the deployment of that release: the Worker `pplforms-edge` (public forms), the Worker
     `go-edge` (volunteer app) and the Pages project `pplcrm-app` (CRM app). For a Worker,
     `npx wrangler rollback <version id>` in `infra/pplforms-edge` or `infra/go-edge` does the same.
     These steps have not been tried on production yet. Try them once before you need them.
  3. Put the backend back. Every deploy keeps its image, tagged with the commit:
     `az containerapp update -n <api app> -g <resource group> --image ghcr.io/<owner>/<repo>/backend:<full commit SHA>`,
     then check that `/healthz` reports that commit.
  4. Ask people who have the CRM or the volunteer app open to reload it. An open page keeps the newer
     version until then.

  This does not undo database migrations; they are additive, so an earlier build normally runs on the
  newer schema, but read the migrations added since that commit first. The next release
  publishes everything on `main` again, so revert the faulty commit before it.

- **Revert a faulty commit, but keep its migration files.** Production records every migration it has run
  by its file name. When a release has no file with that name, the `migrate` job stops with
  "previously executed migration … is missing", and no later release goes out until the file is back.
  So put the migrations back before you commit the revert:

  ```bash
  git revert --no-commit <faulty commit>
  git restore --source=HEAD --staged --worktree -- apps/backend/src/app/_migrations
  git fetch origin && node tools/deploy/check-migration-names.mjs
  git commit
  ```

  The third line fails when a migration that is on `main` is missing or renamed. The database keeps what
  the migration changed. To undo that as well, add a new migration, with a later name, that reverses it.
  If the file is already gone from `main`, bring it back unchanged with
  `git restore --source=<faulty commit> -- apps/backend/src/app/_migrations/<file>`, commit and push.

- **Text message limits.** One workspace can queue 500 texts a day and 1,500 a month; all workspaces
  together 1,500 a day. Days and months are in UTC. The code is `apps/backend/src/app/lib/sms/sms-limits.ts`.
  `OPS_ALERT_EMAIL` gets one email when a workspace reaches 80% of its month, one when it reaches its
  monthly or daily limit, and one a day when the total is reached. At a limit, links and codes go by email.

  **Raise the limits of one workspace** (for a large volunteer drive). It works at once, without a release.
  The tenant number is in the email. From an IP allowed through the Postgres firewall, connect with `psql`
  as the owner role and run:

  ```sql
  BEGIN;
  UPDATE tenants SET sms_monthly_limit = 5000, sms_daily_limit = 1200 WHERE id = <tenant number>;
  -- It must say "UPDATE 1". Check the name and the numbers, then COMMIT; otherwise ROLLBACK.
  SELECT id, name, sms_month, sms_count, sms_monthly_limit, sms_daily_limit FROM tenants WHERE id = <tenant number>;
  COMMIT;
  ```

  Set both columns back to `NULL` for the standard limits. `0` turns texts off for the workspace.

  **Raise the total for all workspaces** when the daily limit of one workspace comes near 1,500, because the
  total also applies to it. Set `SMS_DAILY_LIMIT_ALL_WORKSPACES` on the Container App (this restarts it):
  `az containerapp update -n <api app> -g <resource group> --set-env-vars SMS_DAILY_LIMIT_ALL_WORKSPACES=3000`

- [ ] Turn on recovery of deleted files on the production storage account (7 days). It is in
      `infra/azure/main.bicep`, which is deployed by hand, so either deploy that or run:
      `az storage account blob-service-properties update --account-name <storage account> -g <resource group> --enable-delete-retention true --delete-retention-days 7 --enable-container-delete-retention true --container-delete-retention-days 7`
- [ ] Confirm the in-process worker/cron is running (background jobs draining; no stuck `background_jobs`).
- [x] Set up alerting on `/healthz` failures, Container App restarts, and DB connection saturation
      (keep `DB_POOL_MAX` under Postgres `max_connections`). **Done in bicep, deployed by CI** —
      `infra/azure/monitoring.bicep` provisions an action group (Azure app push + email + SMS to
      `opsAlertEmail` / `OPS_ALERT_SMS_NUMBER`) and metric alerts (Container App restarts/replicas/memory/CPU,
      Postgres cpu/storage/connections). The external `/healthz` + `/healthz/worker` probes are the
      Cloudflare Worker in `infra/uptime-edge` (every 2 min, pages via Twilio + Postmark; replaced
      the per-execution-billed App Insights web tests 2026-09-16). The `deploy-infra.yml` workflow
      deploys both on any change under `infra/azure/` monitoring files or `infra/uptime-edge/` (or
      via workflow*dispatch) — no DB password needed, but it requires the `OPS_ALERT_SMS_NUMBER`
      secret plus the Twilio/Postmark secrets listed in `infra/uptime-edge/README.md`, and fails
      the job if any is missing. Test with the action group's "Test action group" button and the
      workflow's \_Send a test alert* input.
- [ ] Verify DB backups / point-in-time restore are enabled on the Flexible Server, and do one restore to a temporary
      server with the steps of section 10.
- [ ] Establish the migration workflow going forward: **new timestamped migration files only**, never edit applied ones.
- [ ] Plan secret rotation (`SHARED_SECRET`, `OAUTH_TOKEN_ENC_KEY` — rotating the latter forces mailbox re-consent).
- [ ] Decide scale-out policy (safe via `SELECT … FOR UPDATE SKIP LOCKED`, but start at 1 replica).

## 10. Restore the database to an earlier moment

Azure keeps seven days of database backups. A restore always makes a **new** server and leaves the old one
as it is. Everything that was waiting to be sent at that earlier moment waits again on the new server, and
most of it has been sent since. So the job workers start last, in step 8. Follow the steps in order.

These steps have not been tried on production. The SQL and the command of step 4 were run on a test
database. Do one restore to a temporary server before you need it.

**1. Stop the job workers.** The website, the CRM and the forms keep working on the old database, but what
people enter from now on is lost, apart from what step 6 copies. Tell the customers.

```bash
RG=pplcrm-cad-prod
az containerapp update -n pplcrm-api -g $RG --set-env-vars PROCESS_ROLE=api --output none
az containerapp revision list -n pplcrm-api -g $RG --query "[].{name:name,active:properties.active,replicas:properties.replicas}" -o table
```

Repeat the second command until only the new revision has a replica. Then set the times, both in UTC:

```bash
STOPPED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)   # or when the workers stopped, if they failed earlier
RESTORE_TO=2026-01-31T13:00:00Z             # the moment to go back to
echo "$STOPPED_AT $RESTORE_TO"              # write both down
```

After about 20 minutes an SMS says that the job worker does not run. That is expected until step 8. Do not
start a release until step 5. That release also publishes what was merged to `main` since the last one.

**2. Restore to a new server.** This takes minutes to a few hours.

```bash
NEW=pplcrm-pg-restored
az postgres flexible-server restore -g $RG -n $NEW --source-server pplcrm-pg --restore-time "$RESTORE_TO"
```

**3. Repeat the settings that a restore does not copy.** They are the ones in `infra/azure/main.bicep`.

```bash
az postgres flexible-server firewall-rule create -g $RG -s $NEW -n AllowAzureServices \
  --start-ip-address 0.0.0.0 --end-ip-address 0.0.0.0
MY_IP=$(curl -4 -fsS https://api.ipify.org)
for s in pplcrm-pg $NEW; do
  az postgres flexible-server firewall-rule create -g $RG -s $s -n restore-operator \
    --start-ip-address "$MY_IP" --end-ip-address "$MY_IP"
done
while read -r name value; do
  az postgres flexible-server parameter set -g $RG -s $NEW --name "$name" --value "$value" --output none </dev/null
done <<'EOF'
azure.extensions PG_TRGM,PGCRYPTO,PG_STAT_STATEMENTS
pg_stat_statements.track top
log_min_duration_statement 1000
log_parameter_max_length 0
logfiles.download_enable on
logfiles.retention_days 7
EOF
```

**4. Stop what would be sent a second time.** Run this from the repository, with the production settings
file. The first command changes nothing. Read its list, then run the second one.

```bash
NEW_HOST=$NEW.postgres.database.azure.com
DB_HOST=$NEW_HOST node --env-file=.env.production --import tsx \
  apps/backend/src/app/after-restore-cli.ts --restored-to "$RESTORE_TO" --workers-stopped-at "$STOPPED_AT" | tee after-restore.txt
DB_HOST=$NEW_HOST node --env-file=.env.production --import tsx \
  apps/backend/src/app/after-restore-cli.ts --restored-to "$RESTORE_TO" --workers-stopped-at "$STOPPED_AT" --apply
```

Check that the first line names the new server. The command refuses a database whose workers ran after
`RESTORE_TO`, which the old one is. It treats everything that was due before
`STOPPED_AT` as done:

- Account emails, SMS, automation emails, notices and Zapier calls that were waiting are dropped.
- Receipts are still made and stored, but not emailed.
- A newsletter that was being sent or was planned becomes "sent". Step 7 checks these.
- People whose automation step was due leave that automation, and do not get its later steps.
- Automations that start on a date, for a lapsed supporter or for a late task are switched off, because
  they would start again for the same people. Step 9 switches them on.
- A year-end statement run that was waiting ends as failed. Its workspace can start it again.

What was due later stays, and is sent at its own time.

**5. Move the backend to the new server, still without workers.** The release first brings the new
database up to date. Wait until it is finished before the last command.

```bash
gh secret set PROD_DB_HOST --env production --body "$NEW_HOST"   # without --env if it is a repository secret
gh workflow run deploy.yml --ref main
gh run watch
az containerapp update -n pplcrm-api -g $RG --set-env-vars DB_HOST=$NEW_HOST PROCESS_ROLE=api --output none
curl https://api.pplcrm.com/healthz
```

`/healthz` answers 200, and you can sign in to the CRM.

**6. Copy from the old server what must not be lost.** Skip this if the old server does not answer, and
then tell the customers that people who unsubscribed after `RESTORE_TO` must be unsubscribed again. The
files hold personal details: delete them at the end.

```bash
export PGOPTIONS='-c app.all_tenants=on'   # without it every query finds nothing
OLD_DB="host=pplcrm-pg.postgres.database.azure.com port=5432 dbname=pplcrm user=pplcrm_app sslmode=require"
NEW_DB="host=$NEW_HOST port=5432 dbname=pplcrm user=pplcrm_app sslmode=require"
psql "$OLD_DB" -v ON_ERROR_STOP=1 <<EOF
\copy (SELECT tenant_id, email, opted_out_at FROM email_opt_outs WHERE resubscribed_at IS NULL AND opted_out_at >= '$RESTORE_TO') TO 'opt-outs.csv' CSV
\copy (SELECT tenant_id, email, reason, occurred_at FROM email_suppressions WHERE created_at >= '$RESTORE_TO') TO 'suppressions.csv' CSV
\copy (SELECT tenant_id, year, kind, n FROM receipt_counters) TO 'receipt-counters.csv' CSV
\copy (SELECT tenant_id, kind, receipt_number, donor_name, amount_cents, currency, issued_at FROM donation_receipts WHERE created_at >= '$RESTORE_TO' ORDER BY tenant_id, id) TO 'lost-receipts.csv' CSV HEADER
\copy (SELECT id, name, created_at FROM tenants WHERE created_at >= '$RESTORE_TO') TO 'lost-workspaces.csv' CSV HEADER
\copy (SELECT tenant_id, id, name, status, send_date FROM newsletters WHERE updated_at >= '$RESTORE_TO' AND status IN ('queuing', 'sending', 'sent', 'paused')) TO 'newsletters-since.csv' CSV HEADER
\copy (SELECT e.tenant_id, e.workflow_id, w.name, w.trigger_type, count(*) AS people FROM workflow_enrollments e JOIN workflows w ON w.id = e.workflow_id WHERE e.created_at >= '$RESTORE_TO' GROUP BY 1, 2, 3, 4) TO 'automations-since.csv' CSV HEADER
EOF
psql "$NEW_DB" -v ON_ERROR_STOP=1 --single-transaction <<'EOF'
CREATE TEMP TABLE old_opt_outs (tenant_id bigint, email text, opted_out_at timestamptz);
CREATE TEMP TABLE old_suppressions (tenant_id bigint, email text, reason text, occurred_at timestamptz);
CREATE TEMP TABLE old_counters (tenant_id bigint, year integer, kind text, n integer);
\copy old_opt_outs FROM 'opt-outs.csv' CSV
\copy old_suppressions FROM 'suppressions.csv' CSV
\copy old_counters FROM 'receipt-counters.csv' CSV
-- People who unsubscribed stay unsubscribed.
INSERT INTO email_opt_outs (tenant_id, email, opted_out_at)
SELECT o.tenant_id, o.email, max(o.opted_out_at)
FROM old_opt_outs o JOIN tenants t ON t.id = o.tenant_id
WHERE NOT EXISTS (
  SELECT 1 FROM email_opt_outs n
  WHERE n.tenant_id = o.tenant_id AND n.email = o.email AND n.resubscribed_at IS NULL)
GROUP BY o.tenant_id, o.email;
-- Addresses that bounced or complained get no email.
INSERT INTO email_suppressions (tenant_id, email, reason, occurred_at)
SELECT o.tenant_id, o.email, o.reason, o.occurred_at
FROM old_suppressions o JOIN tenants t ON t.id = o.tenant_id
ON CONFLICT (tenant_id, email, reason) DO NOTHING;
-- A receipt number that a donor already has is not used again.
INSERT INTO receipt_counters (tenant_id, year, kind, n)
SELECT o.tenant_id, o.year, o.kind, o.n
FROM old_counters o JOIN tenants t ON t.id = o.tenant_id
ON CONFLICT (tenant_id, year, kind) DO UPDATE SET n = GREATEST(receipt_counters.n, EXCLUDED.n);
EOF
```

Give each customer in `lost-receipts.csv` its rows: donors have these receipts, but pplCRM does not know
them any more. The workspaces in `lost-workspaces.csv` do not exist any more. Look in Stripe whether they
have a subscription or a connected account.

**7. Compare with SendGrid and Stripe.**

- **SendGrid.** For each newsletter in `after-restore.txt` and `newsletters-since.csv`, search Email
  Activity for its subject. Then correct the ones that are wrong, with `psql "$NEW_DB"`:

  ```sql
  -- It did not go out to anybody: back to draft. Tell the customer.
  UPDATE newsletters SET status = 'draft', send_date = NULL WHERE tenant_id = <tenant> AND id = <newsletter>;
  -- It went out, but pplCRM shows it as a draft or as planned: it must not be sent again.
  UPDATE newsletters SET status = 'sent', send_date = '<when it went out>' WHERE tenant_id = <tenant> AND id = <newsletter>;
  ```

  Leave one that went out to a part of the people as "sent", and tell the customer.

- **Stripe.** Payments, refunds and subscriptions made since `RESTORE_TO` are missing. The job
  `recover_missed_events` gets their events from Stripe again. Its saved position comes from the restored
  database, so it is from before the lost time. This makes it start as soon as the workers run:

  ```sql
  UPDATE ops_heartbeats SET beat_at = beat_at - interval '1 day' WHERE name LIKE 'missed\_events:%';
  UPDATE background_jobs SET run_at = now()
  WHERE status = 'pending' AND payload->>'type' = 'recover_missed_events';
  ```

  A workspace that connected Stripe after `RESTORE_TO` must connect it again. Gifts that were entered by
  hand must be entered again.

**8. Start the workers.** Look at what they start with. Every line except the recurring jobs must be
something that may go out:

```sql
SELECT payload->>'type' AS type, count(*), min(run_at) AS first_due
FROM background_jobs WHERE status IN ('pending', 'processing') GROUP BY 1 ORDER BY 3;
```

An `import_csv` line is a file import that runs again. Its people start the workspace's "contact created"
automations again, so switch those off until the import is finished.

```bash
az containerapp update -n pplcrm-api -g $RG --set-env-vars PROCESS_ROLE=all --output none
curl https://api.pplcrm.com/healthz/worker   # 200 after about five minutes
```

A gift that comes back from Stripe gets a new receipt, and its donor gets the receipt and thank-you emails
again, perhaps with another receipt number. Staff can get one daily summary twice.

**9. Afterwards.**

- The ops email says how many missed events were found. When `webhook_events` has none waiting, compare
  the payments and refunds since `RESTORE_TO` in the Stripe dashboard with the donations in pplCRM, for the
  platform account and each connected account.
- Switch the automations on again that step 4 switched off, in the CRM or with
  `UPDATE workflows SET status = 'active' WHERE tenant_id = <tenant> AND id = <automation>;`.
  - One that starts on a date: two full days after `STOPPED_AT`, because it also looks two days back.
  - The other two: at once if they are not in `automations-since.csv`. If they are, those people would get
    the automation again, so ask the customer first.
- Set `pgServerName` in `infra/azure/canadacentral-monitoring.bicepparam` to the new name and merge it, or
  the database alerts keep watching the old server. This merge changes the alerts at once, without a release. Change the name in `canadacentral.bicepparam` too.
- Remove your own access and the files with personal details:

  ```bash
  for s in pplcrm-pg $NEW; do az postgres flexible-server firewall-rule delete -g $RG -s $s -n restore-operator --yes; done
  rm opt-outs.csv suppressions.csv receipt-counters.csv lost-receipts.csv lost-workspaces.csv newsletters-since.csv automations-since.csv after-restore.txt
  ```

- Keep the old server until all of this is checked. Its backups are deleted with it.
