---
name: pplcrm-observability
description: "How pplCRM knows the service is down before a user does — the Cloudflare uptime Worker (infra/uptime-edge: cron probe + Twilio/Postmark paging), Azure Monitor metric alerts + action group (in bicep), /healthz vs /healthz/worker semantics, the ops_watchdog cron + ops_heartbeats dead-man's switch, backend-only Sentry with PII scrubbing, and the CI post-deploy smoke test. USE WHEN adding or changing a health endpoint, changing alert thresholds or probe targets, adding a background job that must be monitored, investigating a fired alert or a stale-heartbeat 503, touching Sentry config/scrubbing, or wiring monitoring for a new surface. EXAMPLES: 'the worker probe is alerting', 'why did I get an ops digest email', 'is Sentry allowed in the browser?'."
---

# pplCRM observability

Two halves: **"is it up"** (an external probe running OUTSIDE Azure — it alerts even when the whole
backend or region is dead) and **"who tells the operator"** (the in-app ops watchdog — it digests
failures the probe can't see). Don't blur them: anything that must fire when the process is DOWN
cannot live in the process.

## The external half, part 1 — the Cloudflare uptime Worker (`infra/uptime-edge`)

The thing that pages. A Cloudflare Worker (`pplcrm-uptime`) with a cron trigger `*/2 * * * *`
probes every entry of `TARGETS` in its `wrangler.toml` — today `api.pplcrm.com/healthz` and
`api.pplcrm.com/healthz/worker`, expect 200 — with one in-run retry after 10 s. A single
SQLite-backed Durable Object (`UptimeMonitor`) keeps the consecutive-failure count per target:
after `FAIL_THRESHOLD = 2` failing runs (~4 min) it sends **one** outage notification (Twilio SMS to
`OPS_ALERT_SMS_NUMBER` + Postmark email to `OPS_ALERT_EMAIL`) and one recovery notification; nothing
repeats while it stays down (a notice that no channel delivered is tried again on the next run).
`GET /status` on the Worker's custom domain (`https://uptime.pplcrm.com`; `workers_dev = false`) is
public read-only JSON (the daily health report reads it); `POST /test-alert` with `Authorization: Bearer
$UPTIME_ADMIN_KEY` sends a real SMS + email — the equivalent of Azure's "Test action group".

`POST /home-report` (bearer `HOME_REPORT_KEY`, an optional secret; unset = every request refused)
takes the results of `tools/ops/site-watch/watch.sh`, a launchd job on an always-on MacBook that
checks the public addresses every 5 minutes: the API and worker endpoints, the CRM app, the
volunteer app, the public forms host, the marketing website, and that the Worker's own last check
is at most 15 minutes old. The Worker **emails** (no SMS) when a check fails
`HOME_FAIL_THRESHOLD = 2` reports in a row, once more when it works again, and once when no report
has arrived for `HOME_SILENCE_MINUTES = 180`. It is an addition, not a replacement: a home has
power cuts, and the outage texts still come only from the cron probe.

Why a Worker: it replaced App Insights standard web tests on 2026-09-16. Those bill **per
execution** (~CAD 0.0008; ~CAD 141/mo at 4 tests × 5 locations, ~CAD 27/mo after the 2026-08-10
trim — half the Azure invoice either way), while a Worker cron is free and independent of Azure.
**Do not put probes back in bicep.**

Deployed by CI: the `uptime` job in `.github/workflows/deploy-infra.yml` (it waits for
`uptime-tests`, which runs `npx nx test edge-workers`) on any change under
`infra/uptime-edge/` (or workflow*dispatch, which has a \_Send a test alert* input). The job pushes
the Worker secrets from GitHub Actions secrets on every deploy and **fails before deploying if any
is missing**: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`,
`OPS_ALERT_SMS_NUMBER` (10 digits; country code is the `OPS_ALERT_SMS_COUNTRY_CODE` var),
`POSTMARK_SERVER_TOKEN`, `UPTIME_ADMIN_KEY`. Adding a probe target (e.g. `app.pplcrm.com` at
launch) = edit `TARGETS` and merge. Keep `/healthz` on the 2-minute cron: the security page promises
"probes … every few minutes" (`pplcrm-website-claims`).

Known limits: one vantage point per run (the retry + two-run threshold replace Azure's "2 of 3
regions" rule), and nothing watches the watcher except the two MacBook jobs' staleness checks on
`/status` (site-watch after 15 minutes, the daily health report after 10).

## The external half, part 2 — Azure Monitor metric alerts (infra as code)

All in `infra/azure/monitoring.bicep` + `canadacentral-monitoring.bicepparam`, **deployed by CI**:
the `monitoring` job of the same workflow runs `az deployment group create` on any merge touching
those files. No DB password — monitoring.bicep references the existing Postgres server via
`existing` instead of provisioning it, which is why it's split from the manual, password-bearing
`main.bicep`. It needs the **`OPS_ALERT_SMS_NUMBER`** repository secret (personal data, so not
committed to the `.bicepparam`); the workflow passes it as `-p opsAlertSmsNumber=` and **fails the
job if it is unset or not exactly 10 digits** — deploying without it would quietly create an action
group with no SMS receiver. Provisioned:

- **Action group `pplcrm-ops-ag`**: Azure mobile-app push + email to `opsAlertEmail`
  (set in `canadacentral-monitoring.bicepparam`), plus SMS to `opsAlertSmsNumber` when supplied.
  SMS is the channel that actually wakes someone: app push is unreliable for this subscription's
  guest (`#EXT#`) identity. An empty `opsAlertSmsNumber` creates no SMS receiver at all — the
  `smsAlertReceiverConfiguredOut` deployment output reports which happened.
  Test via portal → action group → "Test action group".
- **Metric alerts**: Container App `RestartCount` > 2, `Replicas` < 1, and `Replicas` minimum > 1
  over an hour (a revision stuck on ImagePullBackOff beside the serving one — usually the
  `ghcrio-pplcrm` registry token expired; it must be a **classic** GitHub token with
  `read:packages`) (the workflow looks up `containerAppResourceId`; skipped until the
  hand-created app exists), Container App `MemoryPercentage` > 75 and `CpuPercentage` > 80 (15-minute
  averages), Postgres `cpu_percent` > 90, `storage_percent` > 65 and again > 80,
  `cpu_credits_remaining` < 30 (a burstable server is throttled at zero credits without
  `cpu_percent` reaching 90), `active_connections` > `pgConnectionAlertThreshold` (28; B1ms allows
  50 and keeps 15 for Azure, so 35 are usable).
- **Cost budget** `pplcrm-budget-<regionCode>`: monthly `monthlyBudgetAmount` (CAD 40), notifies at
  80%/100% actual and 100% forecast. Notify-only; nothing caps pay-as-you-go spend.

Changing a threshold = edit `monitoring.bicep`/`canadacentral-monitoring.bicepparam` and **merge
to main** — CI deploys it; there is no portal-only config to drift. (Incremental mode never deletes
a resource you remove from the template — delete it with `az` deliberately.) The security page claims "probes every few minutes that
page us" — if you weaken this materially, update `security-content.ts` (see `pplcrm-website-claims`).

## Health endpoints (`apps/backend/src/app/health-routes.ts`)

| Endpoint              | Means                                                                                                                 | Used by                                                        |
| --------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `GET /`               | process is up (no DB touch)                                                                                           | Container App **liveness** probe                               |
| `GET /healthz`        | Postgres reachable (`select 1`), else 503; body carries `build` = the image's commit SHA (`BUILD_SHA`, 'dev' locally) | Container App **readiness**, CI smoke test, availability probe |
| `GET /healthz/worker` | ops watchdog heartbeat fresh (< 20 min), else 503 `{status:"stale"}`                                                  | availability probe only                                        |

Rules: liveness must NEVER check the DB (a DB outage would restart-loop the app); `/healthz` must
NEVER include worker/queue state (a jammed queue must not pull the API from ingress). `/healthz`
reuses its result for 5 s (`HEALTH_CACHE_MS`), so unauthenticated probe traffic cannot become
database load. It asks over a database connection of its own, not one of the app's pool: a pool in
which every connection is busy is not a dead database and must not take the only container out of
service. `/healthz/worker` does use the app's pool, so it answers 503 when the pool gives out no
connection. The probe
YAML patch lives in `deploy/GO-LIVE-CHECKLIST.md` §10 (probes are YAML-only; `az containerapp
update` has no probe flags).

A container with `PROCESS_ROLE=worker` (background jobs only) serves just these three, from
`apps/backend/src/worker-health.server.ts`.
`/healthz/worker` reads the database, so the API answers it correctly for jobs run by another container.

## The internal half — ops watchdog + dead-man's switch

`ops_watchdog` is a self-rescheduling cron job (every 5 min), same pattern as the other crons:
payload in `job-payloads.ts`, handler `jobs/handlers/ops.handlers.ts`, dispatch in
`job-handlers.ts`, and — like every recurring job — an entry in `CRON_JOBS`
(`lib/jobs/cron-registry.ts`). That registry is the single source of truth for the recurring set:
`worker.start()` seeds every entry (advisory-locked `seedCronJob` in `reschedule.ts`),
`rescheduleCronJobOnFailure` re-seeds any permanently-failed entry at its registry interval (so a
cron chain can't silently die), and handlers pull their `scheduleNextRun` interval from it.
`cron-registry.spec.ts` hard-codes the expected type list as a drift tripwire. Each cycle it:

1. Digests **new** `status='failed'` rows in `background_jobs` (grouped by `payload->>'type'`) and
   `webhook_events`, queue backlog (oldest runnable pending job > 10 min, not counting address
   lookups, which wait at `GEOCODE_PRIORITY` while other work is due), and tenants newly
   `sending_paused_at` — watermarked via `details.last_checked_at`, so nothing is reported twice.
2. Emails the digest to `OPS_ALERT_EMAIL` **directly** through `TransactionalEmailService` — never
   via `enqueueMail`, because the queue may be the sick component. Unset env = log-only.
   New failed jobs, new failed webhooks and newly paused tenants always alert — the watermark
   means each is seen exactly once, so suppressing one would lose it for good. Only the queue
   backlog (a condition still true on the next cycle) is fingerprinted (`'backlog'`) and held back
   for 6 h. If Postmark refuses the email, it goes out through SendGrid with the platform key
   (`sendOperatorReport`). If both fail, `last_checked_at` is not advanced, so the next cycle re-reads
   and re-sends the same failures.
3. Upserts `ops_heartbeats` (`name='ops_watchdog'`) — the dead-man beat `GET /healthz/worker`
   reads. The beat lands only after a full claim→execute→complete cycle, which is exactly why the
   external probe catches a wedged worker loop, a lost LISTEN connection, or a poison-job jam
   while HTTP stays healthy. Stale threshold: 20 min (`WORKER_HEARTBEAT_STALE_MS`, health-routes.ts).

It also reports the result of **`recover_missed_events`** (daily, `jobs/handlers/missed-events.handlers.ts`):
Stripe events and SendGrid bounces that never reached the webhook routes. `lib/jobs/missed-event-checks.ts`
keeps one `ops_heartbeats` row per account (`missed_events:<provider>:<account>`; `details.checked_until` is
how far it was read) and writes the report lines (`describeMissedEvents`). The accounts and what is done with
a missing event are in `jobs/missed-stripe-events.ts` and
`jobs/missed-sendgrid-events.ts`. When a webhook route starts to handle another Stripe event
type, add it to the list in the first file. To have an account read again from 30 days back, delete its row.

**New background jobs are covered automatically** — the watchdog watches `background_jobs`
generically. No per-job wiring needed.

Investigating a stale-heartbeat alert: worker logs (`Background Job Worker`), then
`select * from ops_heartbeats;` and `select status, count(*) from background_jobs group by 1;`.
The `details` jsonb holds the last watermark/fingerprint. `ops_heartbeats` is deliberately global
(no `tenant_id`) — it and the watchdog queries are cross-tenant by design. `jobs/handlers/`
is inside the `local/no-unscoped-db-query` rule's scope (`modules/**`, `lib/**` and `jobs/**`), so
the watchdog passes lint only because `ops_heartbeats` and `background_jobs` are on that rule's
`ignoreTables` list. A watchdog query on any other table needs a tenant filter or an explained
`eslint-disable-next-line`.

## Sentry (backend ONLY)

- Init in `apps/backend/src/instrument.ts` — **must stay the first import of `main.ts`**. Disabled
  entirely when `SENTRY_DSN` unset. Errors only (`tracesSampleRate: 0`). Sentry 11 dropped
  `sendDefaultPii` for a `dataCollection` block, and an unset field there means _collect_ — so every
  field is set explicitly (user info, cookies, bodies, query params, IP/auth headers all off). A new
  `dataCollection` field added by a Sentry upgrade defaults to on: set it when you upgrade.
- `beforeSend` strips cookies, `authorization`, `x-companion-session`, the edge headers
  `x-pplcrm-edge-secret` / `x-pplcrm-visitor-ip`, request bodies, user email/IP/username. This scrubbing is a **published privacy commitment** (privacy policy subprocessor
  entry) — widening what Sentry receives requires updating `privacy-content.ts` in the same change.
- Capture points: `setupFastifyErrorHandler` (fastify.server.ts), `trpc.ts` errorFormatter
  (INTERNAL_SERVER_ERROR only — mapped AppErrors stay out), and the two worker catch paths
  (worker.ts, webhook-worker.ts) since job failures never cross a request path. A handler that
  catches a per-item failure and carries on reports it itself with `Sentry.captureException`
  (the `inbox-purge`, `notifications` and `boundaries` handlers do).
- **Never add a browser/Angular Sentry SDK** without first updating the privacy policy: the site
  claims nothing from Sentry runs in the browser and no third-party scripts exist client-side.

## Edge + CI

- Both edge Workers (`infra/go-edge`, `infra/pplforms-edge`) wrap the backend proxy in
  try/catch + `AbortSignal.timeout(30s)`: network-level failure → JSON 503
  (`{status:'unavailable'}`, `retry-after: 30`); pplforms' `/d/*` browser navigations get a tiny
  inline HTML page. Backend 5xx _responses_ pass through untouched — only thrown fetches are caught.
- `deploy.yml` "Smoke test backend /healthz": after `az containerapp update` (skipped when
  the release leaves out the back end), polls
  `https://api.pplcrm.com/healthz` 12×15 s and fails the workflow (before edge deploys) unless it
  gets HTTP 200 **and** a `build` field equal to the deployed `github.sha`. The SHA check exists
  because single-revision Container Apps keep the OLD revision serving (and answering 200) when
  the new one never becomes healthy; `BUILD_SHA` is baked in as a Docker build arg in the image
  job, using the same `github.sha` as the image tag. The failure message distinguishes
  "answered with a different build (old revision still serving)" from "never answered 200".

## The daily-review layer — a launchd job on the operator's Mac (`tools/ops/daily-health/`)

Neither half above tells the operator about slow-burn problems (a failed CI run nobody opened,
Postgres storage creeping toward the 80% alert, a Sentry issue growing daily), so a third layer
runs **once a day on the operator's MacBook**: `collect.sh` gathers facts (the four HTTP checks,
latest deploy + failed CI runs via `gh`, alerts fired / container-app restarts / Postgres 24 h
peaks via `az`, optional Sentry), `run.sh` pipes them into headless Claude (`claude -p --tools ""`,
no tools, `PROMPT.md` fixes the format and the GREEN/YELLOW/RED rules), saves the report under
`~/pplcrm-ops/` and shows a macOS notification. `install.sh` renders the launchd template and
loads it (08:17 daily; launchd runs it late if the Mac was asleep). Rules that keep it honest:

- It is a **review**, never detection. It only runs while the Mac is awake and it does not page
  anyone. Anything that must fire when the service is down stays in the uptime Worker / Azure
  metric alerts. It does read the Worker's `/status` (`UPTIME_STATUS_URL` in the env file) and
  flags a `lastRunAt` older than 10 minutes as "nothing is paging".
- Every data source fails independently and is reported as a **data gap** (`AZURE UNAVAILABLE`
  after the `az` session expires — fix is `az login`; `NOT CONFIGURED` for Sentry until the
  token/org/project are in `~/.config/pplcrm-ops/env`). The prompt forbids treating a missing
  section as "fine".
- Claude Code's built-in `CronCreate` scheduler is **not** usable for this: its jobs are
  session-only and expire after 7 days. launchd is the persistent mechanism on a Mac.

## Gotchas

- Adding a probe target to the uptime Worker before the endpoint exists in prod pages an outage
  within ~4 minutes and keeps the target "down" until it is deployed. Order: backend deploy (+
  migration) → then add the `TARGETS` entry and merge.
- The `ops_heartbeats` migration seeds the row at migration time, so a worker that never runs is
  stale-from-birth → alerts. That direction is intentional.
- `/healthz/worker` treats a missing table (migration not yet applied) as stale (503) — also
  intentional; don't "fix" it to 200.
- Both `logger.ts` and the Fastify logger options (`lib/request-logging.ts`, used by
  `fastify.server.ts`) must keep the env-aware pino transport (pretty only outside production) —
  prod logs are JSON for Log Analytics.
