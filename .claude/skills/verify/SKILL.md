---
name: verify
description: 'How to drive the running pplCRM app end-to-end for verification — launch/attach to the dev servers, sign in with a throwaway tenant via Playwright, seed data through the UI or dev DB, and the traps (two-step signin, email verification, Vite error overlay). USE WHEN verifying a frontend/backend change against the real running app, writing a Playwright drive, or needing an authenticated session on localhost.'
---

# Verifying pplCRM against the running app

## Servers

Dev servers are usually already running: frontend `http://localhost:4200`, backend `:3000`.
Check with `lsof -nP -iTCP:4200 -iTCP:3000 -sTCP:LISTEN`. If not, `npm exec nx serve backend`
and `npm exec nx serve frontend`. HMR picks up edits — no restart needed after template changes.

## Playwright

No global install; import straight from the repo:

```js
import { chromium } from '<absolute-repo-root>/node_modules/@playwright/test/index.mjs';
```

**Trap — Vite error overlay:** any TS error anywhere in the watched workspace (including
another session's half-done backend edit) renders a `vite-error-overlay` that swallows
clicks. Strip it continuously:

```js
await page.addInitScript(() => {
  setInterval(() => document.querySelectorAll('vite-error-overlay').forEach((e) => e.remove()), 200);
});
```

## Auth: throwaway tenant

1. **Sign up** at `/signup`: as of 2026-08-23 (observed live) this is a **3-step wizard**
   (Account → Organization → Contact), no longer a single form — advance steps 1 and 2 with
   the **"Continue"** button (`getByRole('button', { name: /Continue/ })`) and submit step 3
   with **"Create workspace"**; steps 2 and 3 also have **"Skip for now"**. Skipping the
   organization-kind step still seeds a demo dataset, so a fresh workspace opens in demo mode.
   Step 1 has the labelled fields "First name", "Organization name", "Email address" and
   "Password" (use `getByLabel`). The address shows the step (`?step=2`, `?step=3`); a reload
   at a later step starts again at step 1.
   **Trap — HIBP**: the live backend rejects any password seen in a breach corpus, so
   `StrongPassword123!`-style test passwords fail with "appeared in a known data breach".
   Use a unique per-run password (e.g. `Vf-${Date.now()}-Xq7!pplcrm`) and derive it from the
   same timestamp as the email so a later run can reconstruct it.
2. Signup lands on `/signin?verificationPending=true` — email verification blocks sign-in.
   Flip it in the dev DB (table is `authusers`, not `users`):

   ```bash
   psql -h localhost -U pplcrm_owner -d pplcrm -c "SET app.all_tenants = 'on'" \
     -c "UPDATE authusers SET verified = true WHERE email = '<the throwaway email>';"
   ```

   Every direct database session needs that `SET` first: without it, row-level security
   hides all rows and the `UPDATE` reports `UPDATE 0` with no error.

   DB settings live in repo-root `.env.development` (`DB_NAME=pplcrm`, local trust auth).
   (Signup sometimes auto-signs-in straight to the dashboard instead — handle both.)

   **Trap — closed-beta approval gate**: new tenants land in `approval_status = 'pending'`
   and **no sign-in path will issue a session** (password, 2FA, and passkey all refuse).
   Signup redirects to `/signin?approvalPending=true` and shows a "Waiting for approval"
   panel instead of the password box. Two ways past it, both fine for a drive:
   - Set `AUTO_APPROVE_TENANTS=true` in the backend's environment before starting the dev
     server, so signups are approved on creation. This is the intended dev setting.
   - Or approve the tenant you just made:
     ```bash
     psql -h localhost -U pplcrm_owner -d pplcrm -c "SET app.all_tenants = 'on'" \
       -c "UPDATE tenants SET approval_status = 'approved', approved_at = now(), \
           approval_token_hash = NULL WHERE id = <n>;"
     ```
     Reused throwaway tenants from earlier runs are already approved, so this only bites on a
     fresh signup. See `apps/backend/src/app/modules/auth/tenant-approval.ts`.

3. **Sign-in is two-step**: fill email → click **Continue** → password field appears →
   click **Sign in**. When the email is remembered, the password step shows immediately —
   check for an existing `input[type="password"]` before hunting for the email field.
   **Trap — passkey sign-in branch**: after **Continue**, the page may show a
   "Sign in with passkey" step instead of the password field — click **"Use password
   instead"** (ghost button) to get to it. Distinct from the post-sign-in **passkey upsell
   interstitial** (still on `/signin`) — dismiss that one with **"Skip for now"**.

**Trap — rate limits**: `signUp` allows **5/hour** per IP and **3/hour** per email address, `signIn` **10 failed/15min** per IP
and **10/15min** per IP and account ("Too many attempts" banner with a countdown). Failed attempts count, so don't burn signups
on retries — **reuse** the previous run's throwaway owner (reconstruct its password from its
timestamp) and only sign up when none exists.

**Trap — "Invite user" disabled**: a fresh tenant still holds its demo data, and inviting is
locked during the demo (explained-disabled tooltip) — remove the demo data first. After that
the limit is seats: the free plan has **2**, and an invitation takes a seat right away. For
more, bump the throwaway tenant:
`UPDATE tenants SET subscription_plan = 'grassroots' WHERE id = <n>;` (3 seats;
'movement' = 5, and each one after that costs $20 a month and needs a confirmation).

Clean up: `DELETE FROM tenants WHERE id=<n>` does **not** cascade everywhere
(`campaign_person_facts` FK blocks it). Leave the throwaway tenant and say so in the
report rather than hand-deleting child tables.

**Trap — sign-in rate limit:** `signIn` is capped at 10 per 15 min for one account from one IP, successful
sign-ins included (`auth/trpc.router.ts`), and each drive script that signs in fresh burns one. After ~10
runs sign-in silently lands back on `/signin`. Sign in **once**, save session state with
`context.storageState({ path: 'state.json' })`, and start later scripts with
`browser.newContext({ storageState: 'state.json' })`.

## Driving a datagrid

- Row-select checkboxes are styled circles; the real `input[type=checkbox]` is hidden, so
  `.click()` fails with "not visible". Click by coordinates: `page.mouse.click(83, rowY)`
  where `rowY` comes from `getByText('<row name>').boundingBox()`.
- Toolbar buttons: `locator('button:has-text("Delete")')` matches hidden buttons elsewhere
  and times out — use `getByRole('button', { name: /Delete \d+ (person|people)/ })` and
  for the confirm dialog `getByRole('button', { name: 'Delete', exact: true })`.
- Grid delete shows a ConfirmDialog first; the toast fires after confirming.

## Seeding data

Prefer the UI (New person at `/people/add`, New task on `/tasks`). For records with no
quick create path (e.g. a **sent** newsletter for the report page), insert directly —
`newsletters` needs `tenant_id`, `campaign_id` (the tenant's office campaign),
`createdby_id`/`updatedby_id`, `name`; status default is 'sent'.

## Flows worth driving

- Detail pages: navbar crumb trail (first crumb = back), record pager "N of M" only after
  opening from a **datagrid** (tasks list is bespoke — no handoff, pager hidden by design).
- Not-found states: `/tasks/999999999`, `/newsletters/999999` — the layout renders an
  empty state with a link back to the list, and hides the header's buttons.
- Screenshots at 1440×900 into the session scratchpad.
