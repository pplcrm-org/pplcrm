# pplCRM Azure infrastructure (Bicep)

Per-region data + compute plane, parameterized by region so US/EU are a param change rather than a
manual re-walk of `deploy/PROD-CHECKLIST.md`. Region 1 (Canada Central) was stood up by hand first;
these templates mirror those exact resources and are the reproducible path for regions 2+.

Two templates, two deploy paths:

| Template           | Contents                            | Deployed by                                                          |
| ------------------ | ----------------------------------- | -------------------------------------------------------------------- |
| `main.bicep`       | Postgres + Blob (the data plane)    | **Manually** — needs `pgAdminPassword` on the CLI                    |
| `monitoring.bicep` | Probes, action group, metric alerts | **CI** (`.github/workflows/deploy-infra.yml`) — needs no DB password |

The split is deliberate: `monitoring.bicep` references the existing Postgres server (`existing`
keyword) instead of provisioning it, so CI can deploy alert changes on merge without the DB admin
password ever entering GitHub.

`monitoring.bicep` does need one GitHub Actions secret: **`OPS_ALERT_SMS_NUMBER`**, the on-call
mobile number for the SMS alert receiver. It is a personal number, so it is not committed to
`canadacentral-monitoring.bicepparam`; the workflow passes it as `-p opsAlertSmsNumber=` and
**fails the job outright if the secret is unset**, because a deploy without it would silently
produce an action group with no SMS receiver. See `deploy/GO-LIVE-CHECKLIST.md` §1.

## What main.bicep provisions (manual)

- **PostgreSQL Flexible Server** (`pplcrm-pg-<regionCode>`, Burstable B1ms, PG 16)
- The **`pplcrm` database**
- The **`azure.extensions` allow-list** (`PG_TRGM,PGCRYPTO`) the schema baseline needs
- **Firewall rules**: Allow-Azure-Services (for the Container App) + optional admin client IP
- **Blob storage** account (`pplcrm<regionCode>storage`, Standard_LRS, no public access) + private `uploads` container

_WIP — the `pplcrm-api` Container App is appended when the checklist reaches §3._

## What monitoring.bicep provisions (CI, PROD-CHECKLIST §9)

- **Action group `pplcrm-ops-ag`**: Azure mobile-app push + email to `opsAlertEmail`, plus an SMS
  receiver when `opsAlertSmsNumber` is supplied (the `smsAlertReceiverConfiguredOut` output says
  whether one was created)
- **Metric alerts**: Container App restarts / zero replicas / more than one replica for an hour,
  memory above 75% and CPU above 80% on average over 15 minutes (the workflow looks up `containerAppResourceId`; skipped until the app exists), Postgres
  cpu/storage/connection saturation (storage at 65% and again at 80%). The extra-replica alert exists because a revision that cannot
  pull its image (expired GHCR token in the app's `ghcrio-pplcrm` registry secret — it must be a
  **classic** token with `read:packages`) leaves a second replica beside the serving one, and both
  bill at the active rate; that ran unnoticed 2026-10-30 → 2026-11-24
- **Cost budget `pplcrm-budget-<regionCode>`**: monthly, `monthlyBudgetAmount` (default CAD 40),
  notifying the action group + `opsAlertEmail` at 80% / 100% actual and 100% forecast. It only
  notifies — nothing caps spending on pay-as-you-go. The CI service principal needs permission to
  create `Microsoft.Consumption/budgets` (Contributor on the RG covers it)

**Not here: the external availability probes.** Until 2026-09-16 this template also provisioned
App Insights web tests for `api.pplcrm.com/healthz` and `/healthz/worker`. They bill per
execution (~CAD 27/mo, half the Azure invoice), so they were replaced by
[`infra/uptime-edge`](../uptime-edge/README.md) — a Cloudflare Worker cron trigger that probes the
same endpoints every 2 minutes for free and pages through Twilio SMS + Postmark email. The same
CI workflow deploys it (job `uptime`).

Config changes (thresholds) are commits to `canadacentral-monitoring.bicepparam` /
`monitoring.bicep` — merging to main deploys them. The workflow can also be run on demand via
**workflow_dispatch**. Prerequisite: the `AZURE_CREDENTIALS` service principal must be able to
create `Microsoft.Insights` resources in the RG (Contributor covers it).

After the first monitoring deploy: Portal → `pplcrm-ops-ag` → **Test action group**: confirm the
phone push + email arrive (push requires being signed into the Azure mobile app).

## Slow queries

`main.bicep` (`pgObservability`) turns on two things on the Postgres server. Both leave out the values
in a query, because those are supporters' personal data.

**Totals per query** (`pg_stat_statements`). Needs one command per database, as the server admin,
because the migration role may not create this extension:

```sql
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;
```

Then, as the server admin, the queries that used the most time:

```sql
SELECT calls, round(mean_exec_time) AS avg_ms, round(total_exec_time / 1000) AS total_s, rows, left(query, 200) AS query
FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 20;
```

**The log of single slow statements** (a second or more), kept for 7 days:

```bash
az postgres flexible-server server-logs list -g pplcrm-cad-prod -s pplcrm-pg -o table
az postgres flexible-server server-logs download -g pplcrm-cad-prod -s pplcrm-pg -n <file name>
```

The time limits (60 seconds to run, 30 to wait for a lock, 10 to wait for a lock in a migration) are
set by the backend, in `lib/statement-timeout.ts` and `migrations/run-migrations.ts`.

## Deploy a region (manual data plane)

```bash
# 1. Resource group for the region
az group create -n pplcrm-cad-prod -l canadacentral

# 2. Deploy (password passed on the CLI, never committed)
az deployment group create \
  -g pplcrm-cad-prod \
  -f infra/azure/main.bicep \
  -p infra/azure/canadacentral.bicepparam \
  -p pgAdminPassword='<admin password>' \
  -p adminClientIp="$(curl -s https://api.ipify.org)"
```

Dry-run first with `az deployment group what-if` (same flags) — existing pg/storage resources must
show **NoChange**.

For a new region, copy both `.bicepparam` files → e.g. `eastus.bicepparam` +
`eastus-monitoring.bicepparam`, change `location`/`regionCode`, drop the `pgServerName` pin (so it
uses the `pplcrm-pg-<regionCode>` convention), deploy `main.bicep` into that region's resource
group, and point a workflow job at the new monitoring params.

## Not covered here (deliberately)

- **Global/shared** resources: Cloudflare DNS/TLS, GHCR images, Cloudflare Pages/Workers.
- **Multi-region tenant routing / residency** (which tenant hits which regional backend) — an
  unsolved _design_ task, tracked separately. Standing up more regions without it yields isolated
  backends with no routing between them.
