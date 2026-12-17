# REVIEW8 — Frontend code, performance, architecture and cost audit

- **Date:** 2026-12-17
- **Commit audited:** `4dd80a8d` on `main`, plus uncommitted working-tree edits made by other sessions during the audit
- **Scope:** `apps/frontend` (Angular CRM), `apps/companion` (volunteer phone app), `libs/uxcommon` (shared UI), the parts of `libs/common` and `apps/backend` that the frontend drives, and the build and deploy configuration
- **Method:** static reading by 14 parallel auditors, then independent re-reading of every High finding by the lead reviewer. One diagnostic was run: the frontend unit tests. Nothing was profiled in a browser. No source file was changed.

**How to read the evidence labels**

| Label         | Meaning                                                                                                                      |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Verified      | The lead reviewer opened the cited lines and confirmed the code does what the finding says. Still static reading, not a run. |
| Reported      | One auditor reported it with file and line; the lead reviewer did not re-open the lines.                                     |
| Measured      | A number taken from files on disk (bundle sizes, counts).                                                                    |
| Needs runtime | The claim depends on timing, a device, or a third-party library and must be reproduced in a browser before fixing.           |

**Finding classes:** confirmed bug · probable problem · conditional risk · optional improvement.

---

## 1. Executive summary

### Overall quality

The frontend is consistently built. It is zoneless Angular 22 with standalone components and signals throughout. There are no `NgModule`s, no `Subject`-based state, no `*ngIf`, no constructor injection, no `@ts-ignore`, and only two `eslint-disable` comments. Token handling is correct: the access token is held in memory only and the refresh token is an HttpOnly cookie. Timers, listeners and object URLs are cleaned up on destroy almost everywhere that was checked.

The weaknesses are concentrated in four places:

1. **State that outlives its owner.** Root-level stores are never reset on sign-out, and nine list pages are kept alive by the route cache but only load data once.
2. **The data grid** (`datagrid.ts`, 2,970 lines). It carries several correctness bugs that every list page inherits, and it has almost no direct tests.
3. **The companion phone app's sync queue.** One rejected item blocks every later item on that device.
4. **Accessibility and bundle size**, which have had less attention than correctness and security.

### Production readiness

The CRM is usable in production for a single user in a single tab on a desktop with a mouse. It is not yet ready for: shared computers (data from the previous account is shown), users with more than three tabs open (token renewal conflicts), keyboard-only users (grid sort and record open are unreachable), and large canvass days on the companion app (a single invalid survey stops sync on that phone).

**No Critical finding was identified.** There are 17 High findings.

### Most serious functional bugs

| ID           | What happens                                                                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ARCH-1       | After sign-out and sign-in as a different user in the same tab, the inbox, settings, campaign list and tag palette still show the previous account's data.                 |
| COM-3        | Saving an automation before its steps have loaded, or after the step load failed silently, deletes every step.                                                             |
| CMP-1, CMP-2 | On the companion app, a survey saved with no support level is rejected by the server, and the app then retries it forever and sends nothing queued behind it.              |
| COM-1        | Pressing Enter in the To, Cc, Bcc or Subject field sends the email.                                                                                                        |
| FLD-2        | Task due dates are computed in UTC, so west of UTC in the evening "today" becomes tomorrow, and the list and detail pages can show different days.                         |
| CRM-1        | Every link on a company's People tab goes to `/people/undefined`.                                                                                                          |
| UXC-1        | A second tag, issue or advanced-filter change made within one second of the first is not sent; the grid shows rows for the old filter under a chip that names the new one. |
| ADM-2        | Opening the dashboard's overdue-task drill-down when the result is empty starts a request loop that does not stop.                                                         |

### Most significant performance issues

- The first JavaScript file is 1,467,845 bytes (422,383 gzipped). It includes all Help Center article text and every shared validation schema (BLD-1, BLD-2).
- After first paint the app downloads all 176 remaining chunks, about 885 KB gzipped, for every visitor including signed-out visitors and people opening one public form (BLD-5).
- A person page makes about 17–20 separate requests and a grid page 8–11, each paying 2–3 authentication queries, because requests are not batched (NET-4).
- The data grid registers one document-level `mouseup` listener per cell and re-runs its whole template on every pointer move across rows (PERF-2).

### Most significant billing and load risks

| ID                | Risk                                                                                                                                                                       | Scale                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NET-1             | Each open tab invalidates the other tabs' access tokens when it renews. The 60-second notification poll then turns into a failed call, a renewal and a retry in every tab. | 4 tabs reach the renewal limit of 60 per 15 minutes per IP address; 5 tabs, or two colleagues behind one office address, exceed it.                                                                      |
| CMP-8 and related | The companion app re-downloads the full turf every 60 seconds and sends a location every 60 seconds.                                                                       | About 160 requests and 2,400 database queries per volunteer-hour. 200 volunteers for 4 hours is about 128,000 requests and 1.95 million queries, averaging 135 queries per second on a 1-vCore database. |
| NET-3             | The address lookup field asks Google for every place field, which is billed at the most expensive rate. It is on the public sign-up page.                                  | Per address selection. Price not verified in this audit.                                                                                                                                                 |
| ADM-2             | Dashboard drill-down loop, each iteration recomputing up to 2,000 task candidates on the server.                                                                           | Unbounded while the dashboard is open.                                                                                                                                                                   |
| NET-5, ADM-4      | Several polls have no deadline: list refresh every 1.5 s, imports every 4 s, mailbox sync every 4 s, account-deletion page every 5 s.                                      | Up to 2,400 requests per hour from one stuck tab.                                                                                                                                                        |

### Most serious security issues

No way was found for an outside attacker to run script in the CRM or to read another tenant's data through the frontend. The open items are defence-in-depth and data-handling:

- No Content-Security-Policy, `frame-ancestors` or `Referrer-Policy` on any of the three static hosts (SEC-1; first raised in REVIEW2, still open).
- Inbound email HTML keeps `style`, `class` and remote images, so an email can draw over the CRM interface and report when it is read (SEC-2; first raised in REVIEW2, still open).
- Two CSV exports do not neutralise cells that start with `=`, `+`, `-` or `@`. One of them is fed by the public RSVP form (FLD-5, UXC-19).
- Previous-account data remains in memory and in `localStorage` after sign-out (ARCH-1, UXC-20).

### Architectural weaknesses

- No single place resets per-session state. Each root store decides for itself, and most do not.
- Route reuse keeps 17 routes alive, but nine of those pages load only in `ngOnInit`, which does not run again on re-attach.
- Six components provide their own service instance at component level, so a `triggerRefresh()` call reaches nobody else.
- Eleven frontend and eight companion polling loops are each written by hand with different rules for hidden tabs, overlap, failure and deadlines.
- `@common` is consumed as one barrel with no `sideEffects` declaration, so all three apps bundle all of it.

### Strengths to preserve

- Access token in memory only; refresh token in an HttpOnly cookie; refresh is single-flight per tab; sign-out uses a pending marker so a half-finished sign-out completes on next load.
- Every `[innerHTML]` binding that was found goes through a sanitiser. No source maps and no secrets are in the built output.
- Backend role checks exist behind every admin screen that was sampled; viewer mutations return `FORBIDDEN`.
- The data grid's `loadSeq` guard stops a slow response overwriting a newer one. Grids are paginated at 25/50/100. Bulk operations are chunked. The undo stack is capped at 50.
- `_requestGuard` stale-response protection in ten detail views.
- Companion operations are idempotent: each carries a client UUID and the server inserts with `ON CONFLICT DO NOTHING`.
- Canvassing pollers pause when the tab is hidden. The route cache is bounded at 5 and cleared at sign-in.
- Strict TypeScript including `noUncheckedIndexedAccess`. Strong specs for the token refresh link (about 22 cases), auth service, route guards and the grid fetch race.
- Self-hosted fonts; Quill and Google Maps are lazy-loaded; a global `:focus-visible` ring, a skip link, print styles and a reduced-motion rule exist in the CRM.

---

## 2. Scorecard

| Category              | Score | Justification                                                                                                                                           |
| --------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Correctness           | 6     | Core flows work. 17 High findings, most of them small, local fixes. Timezone, currency rounding and stale-state bugs recur.                             |
| Angular architecture  | 7     | Modern, consistent, zoneless. Loses points for session reset, route-cache staleness and component-level providers.                                      |
| Reactive programming  | 7     | Signals used well and almost no RxJS state. One effect loop (ADM-2), a dropped-refresh guard (UXC-1) and seven views without stale-response guards.     |
| Rendering performance | 6     | Pagination and memoised cells are good. Per-cell document listeners, per-mousemove re-measure and per-marker style recalculation are not. Not measured. |
| Network efficiency    | 5     | No batching, no single-flight on shared lookups, per-keystroke requests in two places, token renewal conflict across tabs.                              |
| Memory management     | 8     | Cleanup on destroy is thorough. Root stores and the query cache grow for the life of the tab.                                                           |
| Cost efficiency       | 6     | Idle cost per tab is low (one poll a minute). Companion and multi-tab amplification are the exposure.                                                   |
| Bundle optimization   | 4     | 1.47 MB first file, shared library bundled whole into three apps, every lazy chunk preloaded, chunk names change on nearly every deploy.                |
| Security              | 7     | Token handling and sanitising are sound. Missing response headers and permissive email HTML are long-standing.                                          |
| Accessibility         | 4     | Grid sort and open are mouse-only, about 40 click handlers on non-interactive elements, light theme fails contrast on primary buttons, dialogs unnamed. |
| Maintainability       | 6     | Clear conventions and strict lint. A 2,970-line grid component, 100 type-escape casts and leftover Jest files.                                          |
| Testing               | 5     | Unit tests pass and auth is well covered. The grid, email stores and polling loops are thinly tested; one authenticated end-to-end journey.             |
| Production readiness  | 6     | Ready for the single-tab desktop case. Fix tier 1 below before wider use.                                                                               |

---

## 3. Detailed findings

**Format.** High findings carry every field the audit brief lists. Medium findings carry the same fields in compact form; a field is omitted when it does not apply (for example "backend impact" on a purely visual bug). Low and Informational findings are in tables. Effort: S = under half a day, M = up to two days, L = more.

### 3.1 High

#### ARCH-1 — Per-session state is not reset on sign-out

- **Severity:** High · **Confidence:** High · **Class:** confirmed bug · **Category:** architecture, state, security · **Evidence:** Verified
- **Merges:** RX-1, RX-2, ADM-1, MEM-1, SEC-6 from the individual auditors.
- **Where:** [auth-service.ts:53-56, 223-230](apps/frontend/src/app/auth/auth-service.ts#L53-L56) · [email-state.store.ts:15, 22](apps/frontend/src/app/experiences/emails/services/store/email-state.store.ts#L15) · [email-folders.store.ts:50](apps/frontend/src/app/experiences/emails/services/store/email-folders.store.ts#L50) · `settings-service.ts:15` · `campaign-context.service.ts:139` · `org-mode.service.ts:46` · `tour.service.ts:101` · `tag-palette.service.ts:13` · `app.config.ts:35` (query client)
- **Code:**
  ```ts
  // auth-service.ts — the only reset that runs
  registerSessionDiscard(() => { this.user.set(null); this.areaColumns.invalidate(); });
  // settings-service.ts
  if (!force && Object.keys(this.snapshotSignal()).length) return ...   // no caller passes force
  // campaign-context.service.ts
  if (this._loaded()) return;
  ```
- **Problem:** `discardSession()` clears the user and token and navigates to `/signin` with the router. The page is not reloaded, so every root-scoped store keeps its contents. The next sign-in in the same tab reads those stores first.
- **Conditions:** Sign out (or be signed out by an expired session) and sign in again without reloading the tab. Worst when the second account is a different user or a different workspace.
- **Reproduction:** Sign in as user A, open the Inbox, sign out, sign in as user B. The folder auto-select guard (`if (!this.currentSelectedFolderId() && …)`) is skipped because a folder is still selected, so B sees A's cached message rows until a refetch replaces them. Settings and the campaign list are not refetched at all.
- **User impact:** One account's mail subjects, settings, campaigns and tags are shown to another account on a shared computer. Stale settings can also drive wrong behaviour for the second user.
- **Performance impact:** None.
- **Backend impact:** None.
- **Fix:** One reset function called from `registerSessionDiscard`, `discardSession` and `completePendingSignOut` that clears each root store and calls `queryClient.clear()`. The smaller alternative is `location.assign('/signin')`, which discards all memory in one step. Also remove `pcdg:*` keys (see UXC-20) and the record-navigation ids in `sessionStorage`.
- **Regression test:** Populate the email, settings and campaign stores, call `discardSession()`, assert each is empty and the query cache has no entries.
- **Effort:** S (reload) or M (explicit reset) · **Fix risk:** A full reload loses the "you were signed out" toast unless it is passed through the URL or `sessionStorage`.

#### COM-1 — Enter in an address or subject field sends the email

- **Severity:** High · **Confidence:** High · **Class:** confirmed bug · **Category:** correctness · **Evidence:** Verified
- **Where:** [email-compose.html:1, 15, 40](apps/frontend/src/app/experiences/emails/ui/email-compose/email-compose.html#L1) · `email-compose.ts:188-190`
- **Code:** `<form … (submit)="$event.preventDefault(); onSend()">` with `<button type="submit" … [disabled]="sending() || !validTo()">`
- **Problem:** The Send button is the form's submit button and the only precondition is a valid To address. Browsers submit a form when Enter is pressed in a single-line input.
- **Reproduction:** New email, type a valid address in To, press Enter. The email is sent with no subject and no body.
- **User impact:** Unfinished email sent to a constituent. Cannot be recalled.
- **Backend impact:** One unwanted outbound message per occurrence.
- **Fix:** Make Send `type="button"` with a click handler, or handle `keydown.enter` on the single-line inputs.
- **Regression test:** Dispatch Enter on the To input; assert `sendEmail` was not called.
- **Effort:** S · **Fix risk:** Low. Users who rely on Enter-to-send lose it; Ctrl/Cmd+Enter can be added deliberately.

#### COM-3 — Saving an automation before its steps load deletes all steps

- **Severity:** High · **Confidence:** High · **Class:** confirmed bug · **Category:** data loss · **Evidence:** Verified by reading; not executed
- **Where:** [workflow-form.ts:288, 590-612, 810-819](apps/frontend/src/app/experiences/workflows/ui/workflow-form.ts#L288) · backend `workflows/controller.ts:162-170`
- **Code:** `void this.loadSteps()` … `catch { /* non-fatal */ }` … `saveSteps(id, stepPayload)`; the backend deletes all steps and inserts only `if (steps.length > 0)`.
- **Problem:** The step list starts empty. Loading is fire-and-forget and a failure is swallowed. Save sends whatever the list holds, and the server replaces the stored steps with it.
- **Conditions:** Save pressed before the step request returns (slow connection), or the step request fails.
- **User impact:** A live automation silently loses every step. People already enrolled stop receiving messages.
- **Fix:** Track `stepsLoaded`. Disable Save until it is true, show an error with Retry when the load fails, and do not call `saveSteps` unless steps were loaded. Server side, reject a steps payload for a workflow that has steps unless the client sends an explicit "replace" flag.
- **Regression test:** Make the step load reject, call save, assert `saveSteps` is not called.
- **Effort:** S · **Fix risk:** Low.

#### ADM-2 — Dashboard overdue-task drill-down loops when the list is empty

- **Severity:** High · **Confidence:** Medium · **Class:** probable problem · **Category:** reactive, cost · **Evidence:** Verified by reading; Needs runtime
- **Where:** [summary.ts:152-168, 631-647](apps/frontend/src/app/experiences/summary/summary.ts#L152) · `summary.html:12-18`
- **Code:**
  ```ts
  effect(() => { … if (this.breachedTasks().length === 0) { this.taskPage.set(1); void this.loadMoreTasks(); } });
  // loadMoreTasks reads isLoadingTasks() and taskPage() synchronously, then sets a fresh [] on an empty result
  ```
- **Problem:** The effect reads `breachedTasks()`. `loadMoreTasks` runs synchronously up to its first `await`, so the signals it reads are tracked by the effect. An empty response sets a new empty array, which is a new reference, which re-runs the effect.
- **Conditions:** The drill-down is open and the server returns no rows (for example the summary count is stale, or the last overdue task was just completed).
- **Backend impact:** Each request recomputes up to 2,000 task candidates (see REVIEW7 item A2). The loop runs for as long as the dashboard stays open.
- **Fix:** A per-tab `loaded` flag set after the first response, and wrap the call in `untracked()`.
- **Regression test:** With the task endpoint returning `[]`, open the drill-down, flush effects three times, assert exactly one request.
- **Effort:** S · **Fix risk:** Low.

#### CRM-1 — Company People tab links to `/people/undefined`

- **Severity:** High · **Confidence:** High · **Class:** confirmed bug · **Category:** correctness · **Evidence:** Verified by reading
- **Where:** [people-in-company.ts:13-15, 114-118](apps/frontend/src/app/experiences/companies/ui/people-in-company.ts#L114) · backend `lib/base.repo.ts:451-460`
- **Code:** the request asks for `columns: ['first_name', 'last_name', 'email']`; the template builds links from `person.id`; the repository returns only the requested columns.
- **Fix:** Add `'id'` to the column list.
- **Regression test:** Render with one person; assert the link `href` ends with that person's id.
- **Effort:** S · **Fix risk:** None.

#### FLD-2 — Task due dates are wrong by timezone

- **Severity:** High · **Confidence:** High · **Class:** confirmed bug · **Category:** dates · **Evidence:** Verified
- **Where:** [task-add.ts:119-124](apps/frontend/src/app/experiences/tasks/ui/task-add.ts#L119) · [tasks-list.ts:179-186](apps/frontend/src/app/experiences/tasks/ui/tasks-list.ts#L179) · `task-view.html:407`
- **Code:** `d.toISOString().split('T')[0]` and `const today = this.dateOnly(new Date().toISOString())`; the detail page formats with the local-time `date` pipe.
- **Problem:** `toISOString()` is UTC. In Toronto after 19:00 (20:00 in summer) the UTC date is tomorrow. "Due today" presets save tomorrow's date; the list computes "today" as tomorrow so today's tasks show as overdue; the detail page converts a date-only value to local time and shows the previous day.
- **User impact:** Wrong Overdue / Today / Upcoming grouping every evening in every Canadian and US timezone.
- **Fix:** One helper that formats a `Date` as local `YYYY-MM-DD`, used for presets and for "today". Parse date-only strings as local dates (`new Date(y, m-1, d)`) before display.
- **Regression test:** With the clock mocked to 21:00 in `America/Toronto`, "today" preset equals the local date, and a task due that date is in the Today bucket.
- **Effort:** S · **Fix risk:** Low. Check whether any stored `due_at` values carry a time component.
- **Related (Medium, FLD-3):** `bucketFor` has no status check, so completed tasks with a past due date are listed under Overdue.

#### FLD-1 — Nine cached list pages load once and never refresh

- **Severity:** High · **Confidence:** High · **Class:** probable problem · **Category:** architecture, stale data · **Evidence:** Verified
- **Merges:** ARCH-2, FLD-14.
- **Where:** `tasks-list.ts:134-139` · `tasks-board.ts:107-112` · `workflows-grid.ts:67-69` · `teams-grid.ts:34-36` · `users-page.ts:168-170` · `tags-admin.ts:72` · `issues-admin.ts:82` · `pledges-grid.ts:48-50` · `donation-receipts-page.ts:83-89` · [route-reuse-strategy.ts](apps/frontend/src/app/routing/route-reuse-strategy.ts)
- **Problem:** These routes are marked `shouldReuse`, so the component is detached and re-attached, not rebuilt. `ngOnInit` does not run on re-attach. Only `pc-datagrid` (`datagrid.ts:969-975`) and `lists-grid.ts:108` listen to the service's `refreshCount`.
- **Reproduction:** Open Tasks, open a task, mark it done, go back. The list still shows it open until the browser is reloaded or the page falls out of the 5-entry cache.
- **User impact:** Lists that contradict the record the user just edited.
- **Fix:** In each page, an effect on the service's `refreshCount` that reloads, matching what the grid already does. Ensure each edit form calls `triggerRefresh()` on the root-scoped service (see ARCH-5: the automation form uses its own instance, so its call reaches nobody).
- **Regression test:** Bump `refreshCount` on the service; assert the page's load method runs again.
- **Effort:** M (nine pages, one pattern) · **Fix risk:** Low; one extra request on return.

#### UXC-1 — A filter change within one second of the previous one is dropped

- **Severity:** High · **Confidence:** High · **Class:** confirmed bug · **Category:** correctness, data grid · **Evidence:** Verified
- **Merges:** RX-3.
- **Where:** [datagrid.ts:2390-2405](apps/frontend/src/app/shared/components/datagrid/datagrid.ts#L2390) · `services/grid-tag-filter.service.ts:64-119` · callers at `datagrid.ts:946-951, 1038-1079`
- **Code:**
  ```ts
  public async doRefresh() {
    if (this.isRefreshing()) return;
    this.isRefreshing.set(true);
    …
    const minSpin = 1000; // spin at least once (1 second minimum)
  ```
- **Problem:** The guard exists to keep the Refresh icon spinning for at least a second. Tag, issue and advanced-filter changes use the same function, so a second change inside that second updates the chip and the signal but sends no request.
- **Reproduction:** On People, tick tag A, then tag B within one second. Rows are for A only; the chip reads "any of A, B".
- **User impact:** Wrong rows with no error. A bulk action run next acts on the wrong set.
- **Fix:** Keep the one-second hold for the Refresh button only. Filter-driven callers should call `loadPage(0)` directly (which also fixes UXC-2).
- **Regression test:** Call `toggleTagFilter('a', true)` then `toggleTagFilter('b', true)` with no delay; assert the last `getAll` call has both tags.
- **Effort:** S · **Fix risk:** Low.

#### UXC-3 — A restored sort order overrides later sort clicks

- **Severity:** High if reproduced · **Confidence:** Medium · **Class:** probable problem · **Category:** correctness, data grid · **Evidence:** Read path Verified; Needs runtime
- **Where:** [fetch.controller.ts:59, 132](apps/frontend/src/app/shared/components/datagrid/controllers/fetch.controller.ts#L59) · `services/data.service.ts:57-61` · `services/grid-store.service.ts:126-135, 279` · `datagrid.ts:657, 1211-1218`
- **Problem:** Requests are built from `store.sorting()` first and fall back to `sortCol`/`sortDir` only when it is empty. A sort click writes the grid component's own `sorting` signal and `sortCol`/`sortDir`, not `store.sorting`. The only writers of `store.sorting` are the `localStorage` restore and undo. The saved state takes the table's current sort, so once a sort has been saved, the next visit restores a non-empty `store.sorting` and every later request uses it.
- **Reproduction to confirm:** Sort People by one column, reload, click a different column header, inspect the `sortModel` in the request.
- **User impact (if confirmed):** Sorting appears not to work on any grid after the first visit.
- **Fix:** One source of truth: have `onSortingChange` write `store.sorting`, or stop reading `store.sorting` when building requests.
- **Regression test:** Seed a restored sort, click another header through the real handler, assert the request's `sortModel` names the clicked column. The current spec sets `store.sorting` directly and so does not cover the click path.
- **Effort:** S · **Fix risk:** Medium; the saved-state shape and the undo snapshot both use this signal.

#### NET-1 — Open tabs invalidate each other's access tokens

- **Severity:** High · **Confidence:** Medium · **Class:** probable problem · **Category:** network, cost, session · **Evidence:** Mechanism Verified in backend code; not run
- **Where:** [trpc-refreshlink.ts](apps/frontend/src/app/services/api/trpc-refreshlink.ts) · [navbar.ts:187](apps/frontend/src/app/layout/navbar/navbar.ts#L187) · backend `modules/auth/controller.ts:1235-1250` · `trpc.ts:222-229` · `modules/auth/trpc.router.ts:52` · `lib/rate-limiter.ts:44-55`
- **Code:**
  ```ts
  // controller.ts — every renewal creates a new session and retires the old one
  if (session.status === 'active') await this.sessions.markRotatedBySessionHash(…);
  // trpc.ts — every request requires the token's session to be active
  .where('status', '=', 'active')
  // trpc.router.ts
  checkRateLimit(`${ctx.req?.ip ?? 'unknown'}:renewAuthToken`, 60, MIN15);
  ```
- **Problem:** The refresh cookie is shared by all tabs, but each tab holds its own access token in memory. When tab A renews, the session that tab B's token points at is marked rotated. B's next request is rejected, B renews, and that retires A's session. The reuse grace window covers replay of the refresh token only, not the access token. Each tab polls `notifications.getUnreadCount` every 60 seconds whether visible or not, so with two or more tabs open each poll becomes: rejected call, renewal, retried call.
- **Quantified:** About one renewal per tab per minute, so 15 × tabs per 15 minutes. 4 tabs = 60, the limit. 5 tabs = 75. The limiter records a hit before checking, so rejected attempts extend the lockout. The key is the IP address, so every user behind one office address shares one allowance. Each renewal is about 5 queries plus 2 for the rejected call and 3–4 for the retry, against 3–4 for a normal poll.
- **User impact:** With 5 or more tabs, or a few colleagues in one office, requests begin failing with "Too many requests". A renewal that is rate-limited does not sign the user out, but the original request fails.
- **Fix:** (1) Share the new access token between tabs with a `BroadcastChannel`, and take a `navigator.locks` lock around renewal so only one tab renews. (2) Server: key the limit by a hash of the refresh token, not the IP, and do not record rejected attempts. (3) Pause the navbar poll while `document.hidden`.
- **Regression test:** Two refresh-link instances sharing a mocked channel: after one renews, the other's next request uses the new token and makes no renewal call.
- **Effort:** M · **Fix risk:** Medium; this touches session handling. Keep the single-flight behaviour within a tab.

#### BLD-1 — The shared library is bundled whole into all three apps

- **Severity:** High · **Confidence:** High · **Class:** confirmed · **Category:** bundle · **Evidence:** Measured
- **Where:** `libs/common/src/index.ts` (barrel) · `libs/common/src/lib/help/help-content.ts:94` (builds a `Map` at module top level) · no `sideEffects` field in the library's `package.json`
- **Measured:** Companion chunk `chunk-Bj_95YvC.js` is 744,107 bytes (194,346 gzipped) and contains Help Center article text and Zod's `ZodError`. The companion app has 26 `@common` imports, used for a handful of constants. The website has a 759,661-byte chunk of the same content. The CRM's `main` file carries it too.
- **User impact:** Volunteers on phones with weak signal download about 190 KB gzipped they never use, on first open of a turf link.
- **Fix:** Add `"sideEffects": false` for the library, make the help index lazy (build the map on first use), and give the companion app narrow entry points (for example `@common/companion`) instead of the root barrel.
- **Regression test:** A bundle budget on the companion app (see BLD-6) that fails the build above 650 KB initial.
- **Effort:** M · **Fix risk:** Low to medium; a module that really has side effects would be dropped. Build all three apps and run their tests after the change.

#### A11Y-1 — Grid sort and "open record" cannot be done from the keyboard

- **Severity:** High · **Confidence:** High · **Class:** confirmed · **Category:** accessibility (WCAG 2.1.1) · **Evidence:** Verified
- **Where:** [datagrid.html:422, 496, 501, 523, 806](apps/frontend/src/app/shared/components/datagrid/datagrid.html#L422) · `controllers/keyboard.controller.ts:23-32`
- **Code:** `<span class="flex-grow cursor-pointer" data-header-label (click)="toggleHeaderSort(h, $event)">`; column-menu items are `<a>` with no `href`; the open-record cell is a clickable `<span>`.
- **User impact:** A keyboard or screen-reader user cannot sort any list or open any record from it.
- **Fix:** Use `<button>` for the header label and the open-record control, and `<button>` or `role="menuitem"` with `tabindex` for menu entries. Add `aria-sort` to `<th>`.
- **Regression test:** Focus the header control, press Enter, assert the sort handler ran.
- **Effort:** M · **Fix risk:** Low; check the header drag-to-reorder still works with a button inside.

#### A11Y-2 — About 40 click handlers on non-interactive elements

- **Severity:** High · **Confidence:** High · **Class:** confirmed · **Category:** accessibility (WCAG 2.1.1, 4.1.2) · **Evidence:** One Verified (`email-list.html:29`), the rest Reported
- **Where:** `email-list.html:29` · `email-folder-list.html:43, 61, 75` · `tasks-board.html:50` · `tasks-list.html:93` · `workflows-grid.html:69` · `event-view.html:169` · `shift-form.html:168` · `list-form.html:80-113` · `import-wizard.html:12` · `navbar.html:174, 345` (Sign out)
- **User impact:** Inbox rows, folders, task rows and Sign out are unreachable by keyboard.
- **Fix:** Replace with `<button>` or `<a routerLink>`. Where a row must stay a `<div>`, add `role`, `tabindex="0"` and Enter/Space handlers.
- **Regression test:** A lint rule: enable `@angular-eslint/template/click-events-have-key-events` and `interactive-supports-focus`.
- **Effort:** M · **Fix risk:** Low; button default styles need resetting.

#### A11Y-3 — Light theme fails contrast on primary buttons and status text

- **Severity:** High · **Confidence:** High · **Class:** confirmed · **Category:** accessibility (WCAG 1.4.3) · **Evidence:** Verified; the lead reviewer recomputed the primary-button ratio
- **Where:** [themes.css:44-62](libs/uxcommon/src/styles/themes.css#L44)

  | Pair                              | Ratio            | Required |
  | --------------------------------- | ---------------- | -------- |
  | White on primary `#3498db`        | 3.15             | 4.5      |
  | White on secondary `#22a6b3`      | 2.93             | 4.5      |
  | White on error `#eb4d4b`          | 3.69             | 4.5      |
  | `text-success` on base            | 1.86             | 4.5      |
  | `text-warning` on base            | 1.95             | 4.5      |
  | `text-info` on base               | 2.14             | 4.5      |
  | Muted text at `/60`, `/50`, `/40` | 4.04, 3.05, 2.36 | 4.5      |
  | Placeholder                       | 2.54             | 4.5      |

- **Scale:** `btn-primary` is used 336 times and `text-primary` 386 times. The dark theme passes except `/40`.
- **Fix:** Darken the light-theme tokens (for example primary to about `#1f6fa8`), or set dark `-content` colours. Introduce a `text-muted` token at a passing value and replace `/50` and `/40` on body text.
- **Regression test:** A unit test that computes the contrast ratio for each token pair and fails below 4.5.
- **Effort:** S for tokens, M to replace low-opacity text · **Fix risk:** Visible brand change; needs the owner's decision.

#### CMP-1 — Companion: a survey with no support level blocks all sync on that phone

- **Severity:** High · **Confidence:** High · **Class:** confirmed bug · **Category:** companion, data flow · **Evidence:** Verified
- **Where:** [canvass-survey.ts:569-590, 618-625](apps/companion/src/app/canvass/canvass-survey.ts#L569) · `libs/common/src/lib/schemas/canvassing.schema.ts:304` · backend `canvass-public.route.ts:177-178` · [canvass-store.ts:989-992](apps/companion/src/app/canvass/canvass-store.ts#L989)
- **Code:** the schema requires `.refine((v) => v.support != null || v.set_dnc || v.senior, …)`; the route rejects the whole batch with 400; the store does `if (!res.ok) { this.syncStatus.set('error'); return; }` and leaves the queue unchanged.
- **Problem:** The survey screen queues a result with no client-side check. The server rejects the batch that contains it. The app keeps the batch and retries it on every sync. Nothing after it is ever sent. The same applies to notes over 2,000 characters, a name over 120 and a phone over 40, because the inputs have no `maxlength`.
- **Reproduction:** Open a door, type a note only, tap Finish. Record three more doors. None reach the server.
- **User impact:** A volunteer's whole shift stays on the phone. The organiser's live view shows no progress. The data is still in `localStorage` and is lost if the browser data is cleared.
- **Fix:** (1) Validate with the same shared schema before queuing and disable Finish until valid; add `maxlength`. (2) Server: validate each operation separately and return per-operation results so one bad item does not reject the batch. (3) Client: on a 400, move the rejected operation to a "needs attention" list and continue (see CMP-2).
- **Regression test:** Queue one invalid and one valid operation; after sync the valid one is acknowledged and the invalid one is in the attention list.
- **Effort:** M · **Fix risk:** Medium; partial-batch results change the sync contract.

#### CMP-2 — Companion: any failure other than 401/403 is retried forever and blocks other turfs

- **Severity:** High · **Confidence:** High · **Class:** confirmed bug · **Category:** companion · **Evidence:** Verified
- **Where:** [canvass-store.ts:985-992, 1486-1500](apps/companion/src/app/canvass/canvass-store.ts#L985) · backend `canvassing/controller.ts:3027-3039`
- **Code:** `sendableBatch` stops at the first entry for a different turf (`else if (entry.turf_id !== turfId) break;`); a 404 "You are not on this turf" is treated like a network error.
- **Problem:** A volunteer removed from a turf while holding queued results gets 404 on every sync. Because the queue is ordered and stops at the first other-turf entry, results for the next turf are never sent either.
- **Fix:** Classify responses: 4xx other than 401/403/429 is permanent, so set the entries aside and continue. Send per turf instead of stopping at the head. Show the set-aside count to the volunteer and the organiser.
- **Regression test:** Head of queue returns 404; assert entries for a second turf are still sent.
- **Effort:** M · **Fix risk:** Medium; set-aside data must stay recoverable.

#### CMP-4 — Companion: cannot resume after a cold start with no signal

- **Severity:** High · **Confidence:** Medium · **Class:** design gap · **Category:** companion, offline · **Evidence:** Verified by reading; Needs runtime (device test)
- **Where:** `companion-gate.ts:417-427` · `companion-api.ts:127-137` · `canvass-store.ts:464-489`
- **Problem:** The turf payload is held in memory only. If the phone reloads the page (the browser evicted the tab, or the phone restarted) with no signal, the access check returns `unreachable` and there is no stored turf to show. The queued results survive but the volunteer cannot continue.
- **User impact:** Rural canvassing and apartment buildings with no reception.
- **Fix:** Store the last turf payload (IndexedDB) keyed by token, and when the gate is unreachable and a stored session and payload exist, open in offline mode with a visible "offline" label.
- **Regression test:** With `fetch` rejecting and a stored payload present, the store reaches the ready state.
- **Effort:** M · **Fix risk:** Medium; a revoked volunteer could keep working offline until the next successful sync, which the server would then reject.

### 3.2 Medium

#### Correctness and state

**CRM-2 — Donation amount from a person page is not rounded** · Confidence High · confirmed bug · Verified

- Where: [person-view.ts:479, 587, 603](apps/frontend/src/app/experiences/persons/ui/person-view.ts#L479); schema `donations.schema.ts:38` requires an integer.
- Problem: `amountCents: amt * 100`. `19.99 * 100` is `1998.9999999999998`, which the server rejects. `record-donation-dialog.ts:298` rounds correctly.
- Impact: Some amounts cannot be recorded from the person page; the error names a validation failure, not the cause.
- Fix: `Math.round(amt * 100)` in one shared helper. Test: 19.99 → 1999. Effort S. Risk none.

**CRM-5 — Bulk delete of more than 2,000 people fails** · High · confirmed bug · Verified

- Where: [persons-service.ts:63-69](apps/frontend/src/app/experiences/persons/services/persons-service.ts#L63); the base class `abstract-api.service.ts:44-61` chunks by `MAX_BULK_IDS = 2000`, the override does not.
- Fix: chunk in the override or call the base implementation. Test: 4,500 ids → three calls. Effort S.

**COM-2 — A successful send is reported as failed when the refresh after it fails** · High · confirmed bug · Verified

- Where: [email-actions.store.ts:132-170](apps/frontend/src/app/experiences/emails/services/store/email-actions.store.ts#L132).
- Problem: the folder refresh is inside the same `try` as the send. If it throws, the user sees "Could not send" and the compose window stays open. Pressing Send again sends a second copy.
- Fix: separate `try` for the refresh; close the composer as soon as the send resolves. Test: send resolves, refresh rejects → success toast, one send call. Effort S.

**COM-6 — `#` in the inbox permanently deletes without confirmation when in Trash** · High · confirmed · Verified

- Where: `email-client.ts:318-321`; also `email-list.ts:220-224, 308-317`, `email-header.ts:165-172`; backend `emails/controller.ts:366-380`.
- Fix: confirm dialog when the current folder is Trash. Effort S.

**COM-13 — Newsletter plain-text part contains CSS and the page title** · High · confirmed bug · Verified

- Where: `visual-newsletter-editor.ts:461-475` removes tags only, so the contents of `<style>` and `<title>` remain.
- Impact: recipients on plain-text clients see CSS; spam filters score the mismatch.
- Fix: parse with `DOMParser`, remove `style`, `script`, `title`, `head`, then read `textContent`. Effort S.

**ADM-4 — Account-deletion page polls every 5 seconds forever and signs the user out on any failure** · High · confirmed · Verified · merges NET-6

- Where: `cancel-deletion-page.ts:57, 66-73`.
- Problem: `getCurrentUser().catch(() => null)` then `discardSession()`. One failed request (a network drop) signs the user out. No deadline: 8,640 calls in 12 hours.
- Fix: back off to 30 s, stop after 10 minutes with a manual "Check again" button, pause when hidden, and discard the session only on `UNAUTHORIZED`. Effort S.

**ADM-5 — A failed dashboard load shows zeros and "On track"** · High · confirmed · Verified

- Where: `summary.ts:351-374` (catch only toasts).
- Fix: an error state with Retry in place of the tiles. Effort S.

**TST-2 — Mailbox sync status poll leaves the page stuck on "Syncing" after one failure** · High · confirmed · Verified · merges ADM-11, MNT-4

- Where: `google-sync-settings.ts:167-184` and the same code in `ms-sync-settings.ts`.
- Problem: the catch stops the timer but leaves `isSyncing` true. Poll is every 4 s with no cap. OAuth result parameters stay in the URL, and `ms_error` is shown verbatim.
- Fix: one shared poller (see MNT-6) with a deadline; reset `isSyncing` in `finally`; strip the query parameters with `replaceUrl`; map error codes to fixed messages. Effort M.

**ARCH-4 — The page the user was on is lost after sign-in** · High · confirmed · Verified · merges ADM-3

- Where: `returnUrl` is written at `error.service.ts:138-139` and `trpc-refreshlink.ts:106`, read only for a toast at `signin-page.ts:116`; `auth-guard.ts:12` drops the target.
- Fix: guard returns `router.createUrlTree(['/signin'], { queryParams: { returnUrl: state.url } })`; sign-in navigates to it after checking it starts with `/` and not `//`. Effort S. Risk: open redirect if the check is omitted.

**UXC-2 — Filter changes through `doRefresh` keep the current page** · High · confirmed · Reported

- Where: `datagrid.ts:2387-2395`. On page 3, ticking a tag requests page 3 of the new result. Fix with UXC-1. Effort S.

**UXC-4 — Selection count stays after a delete** · High · confirmed · Verified

- Where: [datagrid.ts:1393-1400](apps/frontend/src/app/shared/components/datagrid/datagrid.ts#L1393). `clearAllSelection()` resets the select-all signals but not `selectedIdSet`. The bar still reads "3 selected" and a second bulk action sends deleted ids.
- Fix: also `this.selectedIdSet.set(new Set())`. Effort S.

**UXC-5 — A failed first grid load shows "No people yet — New person"** · High · confirmed · Verified

- Where: [fetch.controller.ts:82-89](apps/frontend/src/app/shared/components/datagrid/controllers/fetch.controller.ts#L82). The catch toasts; `finally` marks the grid loaded; the empty state then renders.
- Fix: a `loadError` signal and an error row with Retry. Effort S.

**UXC-7 — Multi-value column filter returns no rows** · Medium confidence · confirmed by reading · Verified

- Where: `datagrid.ts:2327-2338`, `services/filters.service.ts:30-35`, backend `lib/base.repo.ts:573-591`.
- Problem: the client stores `{ op: 'in', value: [...] }`, converts the array with `String()` to `"a,b"`, and the server has no `in` case, so it runs `ILIKE '%a,b%'`.
- Fix: implement `in` on the server, or remove the multi-select list on tag columns since the toolbar tag filter covers it. Effort M.

**UXC-9 — Undo repaints the old value even when the server revert failed** · High · confirmed · Reported

- Where: `datagrid/undo-redo-mgr.ts:122-154`. Also restores the whole page snapshot (rows, page, filters, sort) without refetching.
- Fix: abort on failure; on success patch only the edited cell. Effort M.

**UXC-13 — "Select all N matching" survives search, tag, list and advanced-filter changes** · Medium · probable · Reported

- Where: `services/grid-store.service.ts:23-48`. The banner still says "All 4,300 selected" over 12 visible rows; a bulk delete acts on the 4,300.
- Fix: clear selection whenever `loadPage(0)` runs because of a filter, search or sort change. Effort S. Risk: confirm selection should still survive page turns.

**ARCH-3 — Switching campaign does not refresh cached grids** · Medium · probable · Reported · merges RX-4, ADM-10

- Where: `campaign-context.service.ts:151-160`, `persons-grid.ts:415-433`, `households-grid.ts:279`.
- Fix: clear the route cache and bump every grid's refresh on `setActive`. Effort S.

**ARCH-5 — Six components provide their own service instance** · Medium · confirmed · Reported

- Where: `workflow-form.ts:110-119`, `workflows-grid.ts:39`, `event-form.ts:51`, `event-view.ts:45`, `shift-form.ts:58`, `shift-view.ts:42`.
- Impact: `triggerRefresh()` from a form reaches no list. Fix: remove the component-level `providers`. Effort S; check for state the service holds per instance.

**RX-5 — Seven views lack a stale-response guard** · Medium · probable · one Verified (`yard-sign-standing.ts:77-82, 118-140`), the rest Reported

- Where: `person-canvass-live.ts:127-157`, `person-campaign-facts.ts:161-163, 356-375`, `donor-portal-panel.ts:130-136, 209-217`, `donation-view.ts:113-117, 255-270`, `list-view.ts:53-58`, `newsletter-detail.ts:428-431, 734-757`.
- Problem: moving to the next record while a request is in flight can paint the previous record's data.
- Fix: the existing `_requestGuard` helper. Effort S each.

**RX-7 — Email optimistic update is rolled back after the server succeeded** · Medium · probable · Reported

- Where: `email-actions.store.ts:214-241`. Same cause as COM-2: a follow-up failure is treated as a failed mutation.

**CRM-3 — Person connections panel can show another person's connections** · Medium · probable · Reported — `person-connections.ts:72-90`.

**CRM-6 — Import wizard state after a failed upload** · Medium · probable · Reported — `import-wizard.ts:733-766`.

**CRM-7 — Double click on "Log interaction" creates two entries** · Medium · probable · Reported

- Problem: the button is disabled by `_loading.visible`, which is false for the first 300 ms by design. Fix: disable on a separate `saving` signal set synchronously. The same pattern should be checked on every form that disables by the delayed spinner signal.

**ADM-6 — Settings page is blank when the settings snapshot fails to load** · Reported — `settings-page.ts:416-419`, `.html:52`.

**ADM-7 — New-password page error handling** · Reported — `new-password-page.ts:85-88`.

**ADM-8 — Billing actions can run concurrently** · Reported — `billing-settings.ts:243-249, 504-523, 621-637`. Two plan changes can be in flight together. Fix: one `busy` signal for the page.

**ADM-9 — A newly created API key is lost if the list refresh fails** · Reported — `api-keys-settings.ts:42, 183-186, 225-235`. The key is shown once; show it before refreshing.

**ADM-12 — Billing page clears query parameters without `replaceUrl`** · Reported — `billing-settings.ts:366-379, 755-768`. Back returns to the URL that carries the checkout result and replays the toast.

**ADM-13 — `window.open` after an `await` is blocked by pop-up blockers** · Reported — `donations-settings.ts:599, 756`. Open the window synchronously and set its location after.

**ADM-14, ADM-15 — Sign-in details** · Reported — the pending-approval panel shows only on the password step (`signin-page.ts:409-413`); no `maxLength` of 72 on password; the `passwordInBreach` validator never fires; a personal-settings toggle is not rolled back on failure.

**FLD-4 — Shift roster hours lost on save** · Reported — `shift-form.ts:220-232, 320-328`.

**FLD-5 — Attendee CSV export allows spreadsheet formulas** · High · confirmed · Verified

- Where: [event-view.ts:280-304](apps/frontend/src/app/experiences/events/ui/event-view.ts#L280). Names come from the public RSVP form. Cells are quoted but a leading `=`, `+`, `-`, `@` is kept. The object URL is revoked immediately and the currency symbol is fixed as `$`.
- Fix: one shared CSV writer that prefixes such cells with `'`, adds a UTF-8 byte-order mark, and revokes the URL after a delay. Use it for UXC-19 too. Effort S.

**UXC-19 — "Displayed rows" grid export: formulas, hidden columns, no byte-order mark** · High · confirmed · Verified

- Where: [actions.service.ts:125-156](apps/frontend/src/app/shared/components/datagrid/services/actions.service.ts#L125). It exports every property of the row object, including columns the user hid and internal ids, while the queued export honours visible columns.

**FLD-6 — Live canvass map resets pan and zoom every 30 seconds** · Medium · probable · Reported · merges UXC-15

- Where: `live-tab.html:21` (no `[fitBounds]="false"`), `map.ts:558-571`. Fix: bind `fitBounds` false and call `focusOn()` on first load only. Effort S.

**FLD-7 — Live views never refresh door status** — `live-tab.ts:103-105, 319-333` · Reported.

**FLD-8 — Turf detail page can spin forever** — `turf-detail-page.ts:361-370` · Reported.

**FLD-9 — Re-cutting turfs can duplicate doors; the dialog has no re-entrancy guard** — `cut-turfs-dialog.ts:323-339`, backend `canvassing/controller.ts:1370-1465` · Reported. The canvassing skill says overlap is tolerated; confirm intent before changing.

**FLD-10 — Currency symbol fixed as `$`** — `donor-pledge-card.ts:81, 139`, `donor-giving-history.ts:53`, `event-form.ts:252-254`, `public-event.ts:156` · Reported. Use `Intl.NumberFormat` with the tenant currency.

**FLD-11 — Record-donation dialog keeps the first donor's address after choosing a second donor** — `record-donation-dialog.ts:257-276` · Reported. This can put the wrong address on a tax receipt.

**FLD-12 — Receipt download fails silently** — `void downloadWithAuthHeader(...)` at `donation-view.ts:235-239`, `donation-receipts-page.ts:157-161` · Reported.

**FLD-13 — Polls have no overlap guard; person live-canvass poll stops for good after one failure** · Reported.

**FLD-15 — Companion settings dialog can be saved before it loads** — `companion-settings-dialog.ts:117, 160-199` · Reported. Same shape as COM-3.

**COM-4 — "Welcome" newsletter preset contains `[User Name]` and `example.com` links** — `newsletter-templates.ts:104, 111, 172, 189-245` · Reported. A user who sends the preset unchanged mails placeholder text to supporters.

**COM-5 — Inbox keyboard shortcuts capture Enter on buttons and in dialogs** — `email-client.ts:254-332, 348-354` · Reported.

**COM-7 — Automation step edits are not covered by the unsaved-changes guard** — `workflow-form.ts:222, 635-640` · Reported.

**COM-8 — The list toggle can activate a draft automation without the checks the form runs** — `workflows-grid.ts:89-106`; backend `setStatus` skips `assertDateArrivesConfig` (`workflows/controller.ts:30-49, 630-650`) · Reported. Needs a backend fix.

**COM-9 — Automation save is two requests, not atomic** · Reported.

**COM-11 — Attachments dropped when switching email while composing** · Reported.

**COM-12 — Form builder: an invalid patch stays applied** — `forms-page.ts:544-553, 642-691` · Reported.

**COM-14 — "Save draft" drops the schedule** — `newsletter-add.ts:860-871, 1110-1115` · Reported.

**COM-16 — Email subject inserted unescaped into task HTML** — `email-create-task-dialog.ts:72-77` · Reported. The task description is sanitised on display, so this is a formatting bug, not script execution.

**COM-22 — Newsletter block content inserted unescaped** · Reported. Affects what the tenant's own users author; confirm the server sanitises before send.

#### Network and cost

**NET-2 — Tag list query multiplies people-links by household-links** · High · confirmed · Verified

- Where: `apps/backend/src/app/modules/tags/repositories/tags.repo.ts:198-200, 237-238`.
- Code: two `leftJoin`s (`map_peoples_tags`, `map_households_tags`) on the same tag, then `fn.count('map_peoples_tags.person_id')` and `fn.count('map_households_tags.household_id')`.
- Problem: a tag on P people and H households produces P × H joined rows. Both counts come out as P × H, and the database builds that many rows. A tag on 5,000 people and 2,000 households builds 10 million rows.
- Frequency: fetched 2–4 times per grid mount (`tag-options.service.ts:29, 49, 69`, `tag-palette.service.ts:14-22`).
- Fix: two correlated sub-selects or `COUNT(DISTINCT …)`; cache the tag list on the client for the session and invalidate on tag edits. Test: tag with 3 people and 2 households reports 3 and 2. Effort S. This is a backend change.

**NET-3 — Address lookup requests every Google place field** · High · confirmed by reading · Verified; price not verified

- Where: [address-autocomplete.ts:101-106](libs/uxcommon/src/components/address-autocomplete/address-autocomplete.ts#L101). The options object has `componentRestrictions` and `types` only.
- Problem: without `fields`, the widget fetches all place data on selection, which Google bills at its highest data tier. The control is on the public sign-up page and the household form.
- Fix: `fields: ['address_components', 'formatted_address', 'geometry']` (only what `parseAddress` reads). Test: assert the options passed to the constructor include `fields`. Effort S.

**NET-4 — No request batching** · High · confirmed · Reported

- A person page makes about 17–20 requests, a cold dashboard 14–16, a grid mount 8–11. Each pays 2 authentication queries (3 for a non-admin without a pinned campaign).
- Fix: switch the terminating link to `httpBatchLink` for queries (keep mutations and long calls on the plain link with a `splitLink`). Cache the per-request auth lookup for a few seconds server side. Effort M. Risk: one slow procedure delays the batch; use `maxItems` and exclude known slow calls. Requires runtime measurement before and after.

**NET-5 — Polls with no deadline** · High · confirmed · Reported

- `list-view.ts:107` every 1.5 s (2,400 per hour if a list is stuck refreshing); `imports-page.ts:256` every 4 s, each running a stats query with four grouped joins; mailbox sync pages every 4 s.
- Fix: shared poller with back-off, a deadline and a hidden-tab pause (MNT-6).

**NET-7 — Sidebar requests the inbox count on plans without the inbox** · Medium · probable · partly Verified

- Where: [sidebar.ts:243-249](apps/frontend/src/app/layout/sidebar/sidebar.ts#L243), `emails-service.ts:37-40` (no `skipErrorHandler`), backend `billing/plan-gate.ts:73-94` (the inbox gate blocks reads).
- Problem: on a Free workspace this call is rejected on every app load. The component swallows the error, but the global error handler runs first and may show a toast. Needs runtime check of what the user sees.
- Fix: skip the call when the plan lacks the inbox; pass `skipErrorHandler`.

**NET-8 — Live canvass poll writes on every tick** · Reported — `canvassing.getLive` every 30 s runs one `UPDATE` (`closeStale`) plus about 9 reads plus one per open canvasser (`controller.ts:777-800`). 1,440 polls in 12 hours is over 21,000 queries and 1,440 writes. Move `closeStale` to the background worker.

**NET-9 — Background polls show an error toast on failure** — `navbar.ts:238-242`, `notifications-service.ts:10-12` have no `skipErrorHandler` · Reported. After a network drop the user gets a toast a minute.

**NET-10 — Superseded grid requests are ignored, not cancelled; command palette sends 2 requests per query** · Reported. The server runs every one. Per-request `AbortSignal` would stop the HTTP wait; the query still runs unless the server honours cancellation.

**UXC-6 — Column filter box sends a request per keystroke** · High · confirmed · Reported — `datagrid.html:476`, `datagrid.ts:2234-2242`. Typing "johnson" is 7 row-plus-count requests. Global search is already debounced at 300 ms. Fix: same debounce. Effort S.

**RX-6 — List rule builder sends about 2 requests per keystroke** · Reported — `query-builder.html:135, 143`, `list-form.ts:537-556, 604-608`. Each is a count over the people table with the rule applied. Debounce 400 ms.

**UXC-10 — Grid rows wait for up to three unrelated serial requests** · High · confirmed · Reported — `datagrid.ts:1143-1167, 1260`. Tag names, issue names and lists are awaited before the first `loadPage(0)`. Empty results are not cached, so a tenant with no tags refetches on every mount. Fix: do not await them. Effort S.

**NET-12 — Shared lookups are not single-flight** · Reported — `ensureLoaded` has 22 call sites and no in-flight promise reuse; `users.getUsers` is fetched uncached at 14 sites; the dashboard refetches the sidebar's counts.

**NET-14 — Query client defaults: 3 retries and refetch on window focus** · Reported — `app.config.ts:35`. A failing inbox request is sent 4 times; every return to the tab refetches. Set `retry: 1` and `refetchOnWindowFocus: false` unless there is a reason.

**NET-15 — Signed avatar URL changes every second** · Reported — `signed-download.ts:33, 80-83`. The browser cannot cache the image. Round the expiry to a fixed window.

#### Rendering and memory

**PERF-1 — Column resize re-measures every header on every mouse move** · Verified · merges UXC-17 — `datagrid.ts:2497-2516`, `resizing.controller.ts:30-35`. Also writes `localStorage` per move. Fix: one pending animation frame; persist on mouse-up. Needs runtime.

**PERF-2 — One document `mouseup` listener per cell; template re-runs on pointer move** · Verified · merges UXC-18 — `editable-cell.directive.ts:14`, `datagrid.html:626, 666`. 100 rows × 15 columns is 1,500 listeners. `[pcEditable]="editableCfg(...)"` builds a new object per cell per pass. Fix: one delegated listener on the grid; attach the directive only to editable cells; remove the `(mouseover)` binding. Effort M. Needs runtime.

**PERF-3 — Map forces a style recalculation per marker on every redraw** · Verified · merges UXC-14 — `libs/uxcommon/src/components/map/map.ts:1043-1056`. Up to 2,000 doors on the coverage map. Fix: memoise colour by variant per redraw. Effort S.

**PERF-5 — `timeAgo` pipe never updates after its first timer** · High · confirmed bug · Verified · merges UXC-8 — [timeago.pipe.ts:28-31, 119-121](libs/uxcommon/src/pipes/timeago.pipe.ts#L28). The callback does not clear `timerId`, so the cached text is returned forever. "5 minutes ago" stays on screen for hours. Fix: set `timerId = null` in the callback. Test with fake timers. Effort S.

**PERF-6 — Inbox message list grows without bound** · Reported — `email-list.ts:59-77`, `email-state.store.ts:48-54, 76`. All loaded rows stay in the DOM and in the store. Fix: virtual scroll or a cap with "load older".

#### Security

**SEC-1 — No security response headers on the static hosts** · High · confirmed · Verified · open since REVIEW2

- Where: `.github/workflows/deploy.yml:244-255` writes only `_redirects`; there is no `_headers` file.
- Missing on `app.`, `go.` and `*.pplforms.com`: `Content-Security-Policy`, `frame-ancestors` (the CRM can be framed by any site), `Referrer-Policy`, `X-Content-Type-Options`, `Permissions-Policy`.
- Fix: a `_headers` file for Pages and equivalent headers in the two Workers. Start the policy in report-only mode. Include long-lived caching for hashed assets (BLD-4). Effort M. Risk: a strict policy can block Google Maps, Stripe or inline styles; test in report-only first.

**SEC-2 — Inbound email HTML keeps `style`, `class` and remote images** · High · confirmed · Verified · open since REVIEW2 · merges COM-10

- Where: `email-body.ts:28`, `sanitize-html.pipe.ts`.
- Problem: script is removed, but an email can use the app's own utility classes or `position: fixed` to draw over the interface, and a remote image reports the open and the reader's IP address.
- Fix: render the body in a sandboxed `<iframe srcdoc>` with no `allow-scripts` and no `allow-same-origin`; block remote images until the user clicks "Show images". Effort M.

**SEC-3 — One-time codes stay in the URL** · Reported — `verify-email-page.ts:29`, `new-password-page.ts:51`, `cancel-deletion-page.ts:47-48`; `report-bug-dialog.ts:93` sends `router.url`. Remove the parameter with `replaceUrl` after reading it; strip query strings from bug reports.

**SEC-4 — Volunteer-access list is role-guarded on the client only** · Verified — backend `companion-access/trpc.router.ts:18` uses `getAll: authProcedure`; the route guard is at `dashboard.routes.ts:419-420`. Any signed-in user of the tenant, including a viewer, can call it directly. Tenant-scoped, so no cross-tenant exposure. Fix on the backend: `adminOrOwnerProcedure` or the role the guard names.

**UXC-20 — Saved grid state is keyed by URL path only** · Reported — `datagrid.ts:1172-1173`. Filter text typed by one user is restored for the next user of that browser, and can make their grid look empty. Keys also accumulate per list id. Fix: include user and tenant id in the key; delete `pcdg:*` on sign-out.

**SEC-7 — Dependency audit not run** · `npm audit` needs network access and was not run. `jsdom` is pinned at `~22.1.0`.

#### Accessibility and CSS

**A11Y-4 — Form fields are not programmatically labelled** · Reported — `libs/uxcommon/src/components/input/input.ts:10-30`; 81 raw `<label>` elements without `for`; one `aria-invalid` in the whole app. Errors are not linked with `aria-describedby`. Fix in the shared input, select and textarea components once. Effort M.

**A11Y-5 — Toasts disappear after 3 seconds** · Verified (duration 3000) — WCAG 2.2.1. Errors should stay until dismissed. An `aria-label` on the toast replaces its content for screen readers.

**A11Y-6 — Toasts render under open dialogs** — `alerts.html:8` uses `z-50`; native `<dialog>` is in the top layer · Reported. A save error inside a dialog is invisible.

**A11Y-7 — Dialogs have no accessible name** — `modal-shell.ts:19-22`, `confirm-dialog-host.html`, `personal-settings-dialog.html:8-12`, `join-code-panel.ts:104` · Reported. Add `aria-labelledby`.

**A11Y-8 — Command palette is not exposed as a combobox** · Reported.

**A11Y-9 — No `<nav>` or `<main>` landmarks, no `aria-current`, focus not moved on route change** — `dashboard.html:3-21, 74-82`, `sidebar.html:1-35` · Reported.

**A11Y-10 — Grid checkboxes unnamed; every cell is a tab stop; column reorder is drag-only** — `datagrid.html:400, 641, 668` · Reported. A 100-row page has 1,500 tab stops. WCAG 2.5.7 requires a non-drag alternative.

**A11Y-12 — Logos without `alt`; icon-only buttons without names** — `auth-layout.ts:24`, `reset-password-page.html:5` · Reported.

**UXC-23 — Side drawer has no Escape, focus handling or dialog role** — `libs/uxcommon/src/components/side-drawer/side-drawer.ts:6-37` · Reported.

**CSS-1 — Tailwind scans the whole workspace for every app** · Measured — `@import 'tailwindcss'` with no `source(none)`. The companion stylesheet is 257,527 bytes and contains grid-only utilities such as `cursor-col-resize`. Fix: `@import 'tailwindcss' source(none)` plus explicit `@source` lines per app. Effort S.

**CSS-2 — `100vh` / `h-screen` on mobile** · Reported. Content is cut off under mobile browser toolbars. Use `100dvh`.

#### Companion app

**CMP-3 — No retry timer and no flush when the app returns to the foreground** — `canvass-store.ts:424-427, 1008-1010` · Reported. After an error the queue waits for the next user action.

**CMP-5 — No request timeouts** · Reported. A stalled connection leaves sync "in progress" indefinitely. Use `AbortSignal.timeout`.

**CMP-6 — Any location error is treated as "denied" and tracking stops** · Verified — `geo-position.ts:71-77`. A timeout indoors ends location for the session. Handle `PERMISSION_DENIED` separately from `TIMEOUT` and `POSITION_UNAVAILABLE`.

**CMP-7 — Location pings continue after a shift and can reopen it** — `canvass-store.ts:438, 1277-1305` · Reported.

**CMP-8 — Full turf payload every 60 seconds** · Reported. About 18 queries per refresh. Fix: an `If-None-Match` / version check that returns 304 when nothing changed, and a 2–5 minute interval when idle.

**CMP-9 — Local operations replayed over fresh server data** · Reported.

**CMP-12 — The offline queue is per device, not per volunteer** · Reported. Two volunteers sharing a phone share a queue.

**CMP-13 — Refresh overwrites a turf the volunteer just switched to** · Reported.

**CMP-15 — Per-IP rate limits (120 per minute) can be hit by a canvass team on one hotspot** · Reported.

**CMP-10, CMP-11 — No safe-area insets, `100vh`; 14 px inputs trigger zoom on iOS** · Reported.

#### Build and deploy

**BLD-2 — Help Center text is in the first JavaScript file** · Measured — pulled in by `command-palette.ts:6` and `help-doors.ts`. Estimated 85 KB gzipped. Fix: dynamic `import()` when the palette or help opens.

**BLD-3 — Nearly every chunk is renamed on every deploy** · Measured — two builds 29 minutes apart with a 117-byte source change renamed about 91% of sampled chunks; 167 of 176 lazy chunks import from `main`, so any change to `main` changes their content hash. Returning users re-download almost everything after each deploy. Fix follows from BLD-1 and BLD-2 (a smaller, more stable `main`); consider a manual vendor chunk.

**BLD-4 — No cache headers for hashed assets** · probable · Needs runtime — no `_headers` file. Check with `curl -I` against a hashed asset; if `Cache-Control` lacks `immutable` and a long `max-age`, add it (same file as SEC-1).

**BLD-5 — All 176 lazy chunks are preloaded for every visitor** · Measured — `withPreloading(PreloadAllModules)`; 2,876,658 bytes raw, 885,039 gzipped. Applies to signed-out visitors and to people opening one public form on `*.pplforms.com`. The lead reviewer rates this Medium, not High: it costs visitors' data, and Cloudflare does not bill static bandwidth. Fix: a custom strategy that preloads only when signed in and when `navigator.connection.saveData` is false, or preload on link hover.

**BLD-6 — Bundle budgets are too loose to catch regressions** · Measured — the CRM's initial total is 1,775,257 bytes against a 3 MB warning. Proposed: CRM 1.9 MB warn / 2.1 MB error; companion 650 KB / 800 KB; website 700 KB / 900 KB; tighten after BLD-1.

**BLD-7 — Companion service worker caches only HTML under a fixed cache name** · Reported — `sw.js`, cache `pplcrm-companion-v2`. Scripts are not available offline, which compounds CMP-4.

**BLD-10 — Two serial requests before first render; no `preconnect` to the API** · Reported — `AuthService.init()` awaits the silent refresh, then `currentUser`. A signed-out visitor still makes the second call after the first fails (NET-13).

### 3.3 Low and Informational

| ID              | Title                                                                           | Where                                                                                                                                                                                                                                                                            | Class · Evidence                                                             | Problem and impact                                                                                             | Fix · Test                                                                                     | Effort |
| --------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------ |
| ARCH-6          | Record resolver error path                                                      | `record-slug.resolver.ts:53-54, 75-76`                                                                                                                                                                                                                                           | probable · Reported                                                          | A failed lookup navigates without telling the user why                                                         | Show a not-found page · resolver rejects → not-found route                                     | S      |
| ARCH-7          | No unsaved-changes prompt on tab close; none on task-add                        | `task-add.ts`                                                                                                                                                                                                                                                                    | optional · Reported                                                          | Typed input lost on accidental close                                                                           | `beforeunload` when a form is dirty                                                            | S      |
| RX-8            | Mark-read refetches all folder counts                                           | email stores                                                                                                                                                                                                                                                                     | optional · Reported                                                          | One extra request per message opened                                                                           | Adjust the count locally                                                                       | S      |
| RX-9            | Navbar poll runs in hidden tabs                                                 | `navbar.ts:187`                                                                                                                                                                                                                                                                  | confirmed · Verified                                                         | 720 requests per tab per 12 h                                                                                  | Pause on `document.hidden`; refresh on return                                                  | S      |
| UXC-11          | Extra early grid request on mount                                               | `datagrid.ts:969-976, 1002-1010`                                                                                                                                                                                                                                                 | confirmed · Reported                                                         | One wasted request; brief flash of unfiltered rows                                                             | Skip effects until initialised                                                                 | S      |
| UXC-12          | Cancelling a delete clears select-all and reloads                               | `persons-grid.ts:537`                                                                                                                                                                                                                                                            | confirmed · Reported                                                         | 3–4 requests and a lost selection for a no-op                                                                  | Return a distinct "cancelled" result                                                           | S      |
| UXC-16          | Tag autocomplete: late response overwrites newer; list hides while focused      | `autocomplete.ts:48-65`                                                                                                                                                                                                                                                          | confirmed · Reported                                                         | Wrong or missing suggestions (merges NET-11, A11Y-11)                                                          | Sequence number; cancel hide timer on focus                                                    | S      |
| UXC-21          | Toast re-fired during its exit animation vanishes                               | `alert-service.ts:44-81`                                                                                                                                                                                                                                                         | confirmed · Reported                                                         | A repeated error is not shown                                                                                  | Do not coalesce into a hiding toast                                                            | S      |
| UXC-22          | Missing Maps key not detected                                                   | `app.config.ts:37-47`, `map.ts:491-501`                                                                                                                                                                                                                                          | conditional · Needs runtime                                                  | Google's error panel instead of the placeholder                                                                | Skip the loader when the key is empty or a placeholder                                         | S      |
| UXC-24          | Up to 2 MB written to `sessionStorage` on each record open                      | `record-navigation.service.ts:25-29`                                                                                                                                                                                                                                             | conditional · Reported                                                       | 5–20 ms blocking write; quota error swallowed                                                                  | Skip when unchanged; try/catch                                                                 | S      |
| COM-15          | Newsletter editor minor state issues                                            | newsletter-add                                                                                                                                                                                                                                                                   | probable · Reported                                                          | Cosmetic                                                                                                       | —                                                                                              | S      |
| COM-17          | Form responses race when switching forms                                        | forms-page                                                                                                                                                                                                                                                                       | probable · Reported                                                          | Another form's responses flash                                                                                 | Request guard                                                                                  | S      |
| COM-18          | List shrinks to 50 after an action                                              | forms/newsletters                                                                                                                                                                                                                                                                | probable · Reported                                                          | User loses place                                                                                               | Preserve page size                                                                             | S      |
| COM-19          | Schedule picker shows no timezone                                               | newsletter-add                                                                                                                                                                                                                                                                   | confirmed · Reported                                                         | Ambiguous send time                                                                                            | Show the zone name                                                                             | S      |
| COM-21          | Public form labels not linked to inputs                                         | `public-form.ts:54-123`                                                                                                                                                                                                                                                          | confirmed · Reported                                                         | Screen readers announce unlabeled fields on the public page                                                    | `for`/`id` pairs                                                                               | S      |
| COM-23          | Comment save failures are silent; images stored as base64                       | email comments                                                                                                                                                                                                                                                                   | probable · Reported                                                          | Lost comment; large payloads                                                                                   | Toast on failure; upload images                                                                | M      |
| FLD-16–21       | Minor event, shift and donation display issues                                  | various                                                                                                                                                                                                                                                                          | Reported                                                                     | Cosmetic or rare                                                                                               | —                                                                                              | S each |
| CRM-4, 8, 10–13 | Minor person and household issues                                               | various                                                                                                                                                                                                                                                                          | Low confidence; the auditor lost context and could not re-check line numbers | Treat as leads, not findings                                                                                   | Re-verify before acting                                                                        | —      |
| CMP-14          | "Updated N minutes ago" label does not advance                                  | companion                                                                                                                                                                                                                                                                        | confirmed · Reported                                                         | Misleading freshness                                                                                           | Timer-driven signal                                                                            | S      |
| CMP-16          | Organiser page polls every 20 s                                                 | companion                                                                                                                                                                                                                                                                        | optional · Reported                                                          | 180 requests per hour                                                                                          | 60 s; pause when hidden                                                                        | S      |
| CMP-17          | Location prompt appears without explanation                                     | companion                                                                                                                                                                                                                                                                        | optional · Reported                                                          | More denials                                                                                                   | Explain before prompting                                                                       | S      |
| CMP-18          | Verification code cannot be pasted                                              | companion                                                                                                                                                                                                                                                                        | confirmed · Reported                                                         | Friction at sign-in                                                                                            | Handle paste; `autocomplete="one-time-code"`                                                   | S      |
| CMP-19          | Map rebuilt on every tab visit                                                  | companion                                                                                                                                                                                                                                                                        | optional · Reported                                                          | A billed map load each time                                                                                    | Keep the instance alive                                                                        | S      |
| CSS-3           | Companion has no reduced-motion rule; icon size safelist misses 9, 11, 20       | `themes.css:25`                                                                                                                                                                                                                                                                  | confirmed · Reported                                                         | Icons at those sizes render unsized                                                                            | Add to safelist                                                                                | S      |
| A11Y-13         | Assorted heading-order and touch-target issues                                  | various                                                                                                                                                                                                                                                                          | Reported; Needs runtime                                                      | —                                                                                                              | —                                                                                              | S      |
| SEC-5           | Verbose error text from OAuth callbacks                                         | sync settings                                                                                                                                                                                                                                                                    | confirmed · Reported                                                         | Provider error strings shown to users                                                                          | Map to fixed messages                                                                          | S      |
| BLD-8           | Sign-in background image is 338,870 bytes                                       | `media/bg-*.webp`                                                                                                                                                                                                                                                                | Measured                                                                     | Slower first paint on sign-in                                                                                  | Re-encode at lower quality or size                                                             | S      |
| BLD-9           | One request per icon (165 SVG files, 83,363 bytes)                              | `pc-icon`                                                                                                                                                                                                                                                                        | Measured                                                                     | Many small requests on first view                                                                              | SVG sprite or inlined set for common icons                                                     | M      |
| BLD-11          | Quill CSS (about 25.5 KB) in the global stylesheet                              | `styles.css:6`                                                                                                                                                                                                                                                                   | Measured                                                                     | Loaded on every page                                                                                           | Load with the editor                                                                           | S      |
| BLD-12          | `idb-keyval` unused; Jest packages installed                                    | `package.json`                                                                                                                                                                                                                                                                   | Reported                                                                     | Install time only                                                                                              | Remove after confirming no imports                                                             | S      |
| NET-13          | Signed-out cold load calls `currentUser` after refresh failed                   | `auth-service.ts`                                                                                                                                                                                                                                                                | confirmed · Reported                                                         | One wasted request per anonymous visit                                                                         | Skip when refresh returned no token                                                            | S      |
| TST-4           | Global error handler drops five error types without logging                     | `global-error-handler.ts`                                                                                                                                                                                                                                                        | confirmed · Verified                                                         | No trace of handled-elsewhere errors when the other handler did not run                                        | Log at debug level                                                                             | S      |
| TST-6           | Test setup loads the zone test environment though the app is zoneless           | `test-setup.ts:1-12`                                                                                                                                                                                                                                                             | confirmed · Reported                                                         | Tests can pass where the zoneless app would not update                                                         | Switch to the zoneless test setup; expect some spec changes                                    | M      |
| TST-7           | Global `fetch` stub resolves OK for everything                                  | test setup                                                                                                                                                                                                                                                                       | confirmed · Reported                                                         | Tests cannot see an unexpected request                                                                         | Fail on un-mocked URLs                                                                         | S      |
| TST-10          | Dead files                                                                      | `datagrid/ui/datagrid-inline-filters-row.ts`, `datagrid/ui/datagrid-row.ts`, `directives/header-reorder.directive.ts`, `directives/sticky-pin.directive.ts`, `controllers/virtualizer.controller.ts`, `shared/pipes/pc-date.pipe.ts`, `forms/services/standard-forms-service.ts` | Reported                                                                     | Confusion; false coverage                                                                                      | Delete after a reference check                                                                 | S      |
| MNT-1           | Leftover tracked files                                                          | `jest.config.ts`, `jest.preset.cjs`, `apps/frontend/jest.config.ts`, `jest.config.spec.ts`, `test-assign2.ts`, `frontend.log`, `apps/frontend/archive/old-tailwind.config.ts`; `nx.json:46, 50` says `unitTestRunner: jest`                                                      | Verified                                                                     | New generators would scaffold Jest                                                                             | Delete; set `vitest`                                                                           | S      |
| MNT-2           | `auth-service.ts` casts procedures to `(input: any, opts: any) => Promise<any>` | `auth-service.ts`                                                                                                                                                                                                                                                                | Verified                                                                     | Loses end-to-end types on the auth calls; breaks the project's no-`any` rule                                   | Use the client's typed call with a context option                                              | S      |
| MNT-3           | 57 `as any` and 43 `as unknown as`                                              | worst: `shift-form` 18, `task-view` 17, `activity-feed` 15, `email-cache.store` 14, `auth-service` 12, `person-view` 11                                                                                                                                                          | Measured                                                                     | Type errors hidden                                                                                             | Reduce file by file                                                                            | M      |
| MNT-5           | `ngModel` in three components                                                   | `assign-turf-dialog.ts:91`, `companion-settings-dialog.ts:56-79`, `companion-gate.ts`                                                                                                                                                                                            | Reported                                                                     | Inconsistent with the signal-forms standard                                                                    | Convert when next edited                                                                       | S      |
| MNT-6           | 19 hand-written polling loops                                                   | 11 frontend, 8 companion                                                                                                                                                                                                                                                         | Reported                                                                     | Each has different rules for hidden tabs, overlap, failure and deadline; source of NET-5, ADM-4, TST-2, FLD-13 | One `createPoller({ intervalMs, maxDurationMs, pauseWhenHidden, backoff })` helper with a spec | M      |

### 3.4 Testing gaps (Medium)

| ID    | Gap                                                                                                                                                     | Why it matters                                                                                    | Proposed test                                                                                                                                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TST-1 | The data grid's services and controllers have almost no direct specs; the main spec sets store signals directly instead of going through click handlers | UXC-1, UXC-3, UXC-4, UXC-5 and UXC-7 all sit in untested paths, and every list page inherits them | One spec per finding above, driven through the public handlers (`toggleTagFilter`, the sort handler, `confirmDelete`) with a fake `AbstractAPIService`                                                      |
| TST-3 | Of 19 polling loops, 4 have specs (navbar, imports page, dashboard, turf detail)                                                                        | Leaks, overlap and no-deadline bugs recur (NET-5, ADM-4, TST-2)                                   | Spec the shared poller once (MNT-6): stops on destroy, pauses when hidden, stops at the deadline, never overlaps                                                                                            |
| TST-5 | The email stores have no specs                                                                                                                          | COM-2, RX-7 and the ARCH-1 inbox leak are here                                                    | Store-level specs with a fake email service: send-then-refresh-fails, optimistic rollback, reset                                                                                                            |
| TST-8 | End-to-end coverage is 13 stubbed sign-in cases and one authenticated journey                                                                           | Nothing exercises sign-out then sign-in, route-cache return, or a grid filter in a real browser   | Three Playwright journeys: (1) edit a task and return to the list, (2) sign out and in as a second user and assert the inbox is the second user's, (3) apply two tag filters quickly and assert the request |
| TST-9 | No test covers Enter in the compose form, timezone-dependent dates, or currency rounding                                                                | COM-1, FLD-2, CRM-2                                                                               | Listed under each finding                                                                                                                                                                                   |

---

## 4. Network amplification register

Request counts are from reading the code. Query counts are estimates from reading the backend handlers and include the 2–3 authentication queries each request pays. Nothing here was measured against a running system. Prices are not stated because none were verified; the database is a 1-vCore burstable instance, so the practical cost of excess queries is CPU credit exhaustion and slower responses for everyone, before any invoice line.

| #   | Trigger                                                      | Component or service                             | API procedure                                | Requests generated                              | Frequency                                         | Backend operations                                                                                | Potential billing or load impact                                                                          | Recommended solution                                                      | Confidence      |
| --- | ------------------------------------------------------------ | ------------------------------------------------ | -------------------------------------------- | ----------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | --------------- |
| 1   | Tab open, visible or hidden                                  | Navbar (`navbar.ts:187`)                         | `notifications.getUnreadCount`               | 1                                               | Every 60 s: 720 per tab per 12 h                  | 3–4 queries each                                                                                  | Low per tab; scales with tabs left open overnight                                                         | Pause when hidden; refresh on return (RX-9)                               | High            |
| 2   | Two or more tabs open                                        | Refresh link + navbar poll                       | `auth.renewAuthToken` + retried poll         | 3 per tab per minute instead of 1               | Continuous                                        | About 10–11 queries per cycle instead of 3–4; one session row written and one deleted per renewal | 5 tabs: 3,600 polls per 12 h become about 10,800 requests; renewal limit of 60 per 15 min per IP exceeded | Share the token across tabs; lock renewal; key the limit by token (NET-1) | Medium          |
| 3   | Dashboard overdue-task drill-down open with an empty result  | Dashboard (`summary.ts:152-168`)                 | Task SLA list                                | Unbounded loop                                  | As fast as responses return                       | Recompute of up to 2,000 candidates per request                                                   | High while it lasts; one user can hold a database core                                                    | `loaded` flag and `untracked` (ADM-2)                                     | Medium          |
| 4   | Canvassing Live tab open                                     | `live-tab.ts`                                    | `canvassing.getLive`                         | 1                                               | Every 30 s while visible: 1,440 per 12 h          | 1 `UPDATE` + about 9 reads + 1 per open canvasser; over 21,000 queries and 1,440 writes per 12 h  | Moderate; one organiser screen left on a wall display                                                     | Move `closeStale` to the worker; 60 s when nothing changed (NET-8)        | Medium          |
| 5   | Turf detail open                                             | `turf-detail-page.ts`                            | `canvassing.getTurfLive`                     | 1                                               | Every 30 s                                        | Not traced                                                                                        | Low                                                                                                       | Shared poller                                                             | Medium          |
| 6   | Person page open while that person has an open canvass shift | `person-canvass-live.ts`                         | Live canvass status                          | 1                                               | Every 30 s                                        | Not traced                                                                                        | Low                                                                                                       | Shared poller; resume after failure (FLD-13)                              | Medium          |
| 7   | Smart list refreshing                                        | `list-view.ts:107`                               | List status                                  | 1                                               | Every 1.5 s, no deadline: 2,400 per hour if stuck | 3–4 queries each                                                                                  | Moderate if a refresh job stalls                                                                          | Back-off 1.5 → 10 s; 5-minute deadline (NET-5)                            | High            |
| 8   | Imports page open with an active import                      | `imports-page.ts:256`                            | `imports.getAllWithStats`                    | 1                                               | Every 4 s: about 900 per hour                     | Stats query with four grouped joins                                                               | Moderate; competes with the import itself                                                                 | 10 s; server-computed progress column                                     | High            |
| 9   | Mailbox sync settings open during a sync                     | `google-sync-settings.ts`, `ms-sync-settings.ts` | Sync status                                  | 1                                               | Every 4 s, no cap                                 | 3–4 queries                                                                                       | Low to moderate                                                                                           | Shared poller with deadline (TST-2)                                       | High            |
| 10  | Account scheduled for deletion; page left open               | `cancel-deletion-page.ts:57`                     | `auth.currentUser`                           | 1                                               | Every 5 s: 8,640 per 12 h                         | 3–4 queries                                                                                       | Low per tab, pointless                                                                                    | Back off and stop (ADM-4)                                                 | High            |
| 11  | Typing in a column filter                                    | Data grid (`datagrid.ts:2234-2242`)              | Entity `getAll`                              | 1 per keystroke                                 | Per keystroke                                     | Count query + rows query on the filtered table                                                    | Moderate on 100k-row tenants                                                                              | 300 ms debounce (UXC-6)                                                   | High            |
| 12  | Typing in the list rule builder                              | `list-form.ts:537-556, 604-608`                  | Rule preview count                           | About 2 per keystroke                           | Per keystroke                                     | Count over people with the rule applied                                                           | Moderate                                                                                                  | 400 ms debounce (RX-6)                                                    | Medium          |
| 13  | Any grid page opened                                         | Data grid mount                                  | Tag names, issue names, lists, then `getAll` | 2–4 serial; +1 early duplicate in some sessions | Per mount                                         | Tag list query builds people × households rows per tag (NET-2)                                    | Moderate; grows with tag usage squared                                                                    | Fix the query; cache; do not await (NET-2, UXC-10, UXC-11)                | High            |
| 14  | Person page opened                                           | Person view and its panels                       | About 17–20 procedures                       | 17–20                                           | Per navigation                                    | 35–60 auth queries plus the work                                                                  | Moderate                                                                                                  | Batch link; cache the auth lookup (NET-4)                                 | Medium          |
| 15  | Cold dashboard                                               | Dashboard, sidebar, navbar                       | About 14–16 procedures                       | 14–16                                           | Per load                                          | The dashboard repeats the sidebar's count calls                                                   | Low                                                                                                       | Share counts; batch (NET-12)                                              | Medium          |
| 16  | Address selected in the lookup field                         | `address-autocomplete.ts:101-106`                | Google Places                                | 1 details fetch with all fields                 | Per selection, including the public sign-up page  | None on our backend                                                                               | Third-party charge at the highest data tier (price not verified)                                          | Set `fields` (NET-3)                                                      | High            |
| 17  | Inbox request fails                                          | Query client defaults (`app.config.ts:35`)       | Email queries                                | 4 instead of 1                                  | Per failure; plus a refetch on every window focus | —                                                                                                 | Low                                                                                                       | `retry: 1`, no refetch on focus (NET-14)                                  | Medium          |
| 18  | Search in the command palette                                | Command palette                                  | Two search procedures                        | 2 per settled query                             | 180 ms debounce, 2-character minimum              | Two searches                                                                                      | Low                                                                                                       | One combined procedure (NET-10)                                           | Medium          |
| 19  | Cancel on the delete confirmation                            | `persons-grid.ts:537`                            | `getAll` + count calls                       | 3–4                                             | Per cancel                                        | —                                                                                                 | Low                                                                                                       | Distinct cancelled result (UXC-12)                                        | High            |
| 20  | Signed-out visit                                             | `AuthService.init()`                             | `renewAuthToken`, `currentUser`              | 2                                               | Per anonymous load                                | Second call is certain to fail                                                                    | Low                                                                                                       | Skip the second (NET-13)                                                  | High            |
| 21  | Any visit, any host                                          | Router preloading                                | Static chunks                                | 176 files, 885 KB gzipped                       | Per visitor per deploy                            | None                                                                                              | Visitor bandwidth; not billed by the host                                                                 | Conditional preloading (BLD-5)                                            | High (measured) |
| 22  | Companion: turf open                                         | `canvass-store.ts`                               | Turf payload                                 | 1                                               | Every 60 s                                        | About 18 queries                                                                                  | With rows 23–25: about 160 requests and 2,400 queries per volunteer-hour                                  | Version check returning 304; longer idle interval (CMP-8)                 | Medium          |
| 23  | Companion: location sharing                                  | `canvass-store.ts:1277-1305`                     | Location ping                                | 1                                               | Every 60 s, continues after the shift             | About 10 queries                                                                                  | See row 22                                                                                                | Stop at shift end; 2-minute interval when stationary (CMP-7)              | Medium          |
| 24  | Companion: each door result                                  | Sync queue                                       | Results batch                                | 1 per flush                                     | Per door                                          | About 19 queries per operation                                                                    | See row 22                                                                                                | Batch within one transaction; fewer per-operation lookups                 | Medium          |
| 25  | Companion: waiting for approval; organiser page              | Gate and organiser polls                         | Access status                                | 1                                               | Every 20 s                                        | Not traced                                                                                        | Low                                                                                                       | 60 s; pause when hidden (CMP-16)                                          | Medium          |
| 26  | Companion: one rejected item in the queue                    | Sync queue (`canvass-store.ts:985-992`)          | Results batch                                | 1 failed request per sync attempt, forever      | Every user action that triggers a sync            | Validation only                                                                                   | Low load, total loss of throughput for that phone                                                         | Set aside permanent failures (CMP-1, CMP-2)                               | High            |

**Scale example for rows 22–25:** 200 volunteers for a 4-hour canvass is about 128,000 requests and 1.95 million queries, an average of 135 queries per second for four hours. This should be load-tested against a staging database before a large canvass day. It was not tested in this audit.

**Upper bounds worth adding regardless of the individual fixes:** a maximum lifetime on every poll; a hidden-tab pause on every poll; a client-side cap of one in-flight request per procedure-and-input pair; a per-session (not per-IP) server limit on renewals.

---

## 5. Prioritised remediation plan

### Tier 1 — Fix immediately

Small changes that stop data loss, wrong sends, or wrong data shown.

| Order | Finding      | Change                                                                               | Effort |
| ----- | ------------ | ------------------------------------------------------------------------------------ | ------ |
| 1     | COM-3        | Block automation save until steps are loaded; server refuses an empty replace        | S      |
| 2     | COM-1        | Send button `type="button"`                                                          | S      |
| 3     | CMP-1, CMP-2 | Validate surveys before queuing; set aside permanently rejected items; send per turf | M      |
| 4     | ARCH-1       | Reset session state on sign-out (full reload is the quickest safe form)              | S      |
| 5     | CRM-1        | Add `'id'` to the company People request                                             | S      |
| 6     | ADM-2        | Stop the drill-down loop                                                             | S      |
| 7     | UXC-1, UXC-2 | Filter changes call `loadPage(0)` directly                                           | S      |
| 8     | FLD-2, FLD-3 | Local-date helper; status check in the overdue bucket                                | S      |
| 9     | CRM-2, CRM-5 | Round cents; chunk bulk delete                                                       | S      |
| 10    | COM-2        | Separate the post-send refresh from the send                                         | S      |

### Tier 2 — High-value quick wins

| Finding            | Change                                                                                           | Effort |
| ------------------ | ------------------------------------------------------------------------------------------------ | ------ |
| NET-3              | Set `fields` on the address lookup                                                               | S      |
| NET-2              | Fix the tag count query; cache tag lists                                                         | S      |
| UXC-6, RX-6        | Debounce the two per-keystroke inputs                                                            | S      |
| UXC-10, UXC-11     | Do not wait for tags and lists before loading rows                                               | S      |
| UXC-4, UXC-5       | Clear selection after delete; error row instead of empty state                                   | S      |
| UXC-3              | Reproduce, then make one signal own the sort                                                     | S      |
| PERF-5             | Clear the timer id in the `timeAgo` pipe                                                         | S      |
| FLD-5, UXC-19      | One shared CSV writer that neutralises formulas                                                  | S      |
| ADM-4, RX-9, NET-9 | Bound the deletion-page poll; pause the navbar poll when hidden; no toasts from background polls | S      |
| ARCH-4             | Honour `returnUrl` after sign-in                                                                 | S      |
| COM-6              | Confirm before permanent delete                                                                  | S      |
| COM-13             | Strip `<style>` and `<title>` from the plain-text part                                           | S      |
| SEC-4              | Role check on the volunteer-access list procedure                                                | S      |
| CSS-1              | Limit Tailwind's source scan per app                                                             | S      |
| A11Y-3             | Darken light-theme tokens (needs the owner's decision on colour)                                 | S      |
| NET-14             | Query client: one retry, no refetch on focus                                                     | S      |

### Tier 3 — Short-term improvements

| Finding                                    | Change                                                                                                           | Effort |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- | ------ |
| NET-1                                      | Share tokens across tabs; lock renewal; re-key the renewal limit                                                 | M      |
| FLD-1, ARCH-5                              | Nine cached pages react to `refreshCount`; remove component-level providers                                      | M      |
| MNT-6 (covers NET-5, TST-2, FLD-13, TST-3) | One poller helper with deadline, back-off, hidden-tab pause and no overlap; migrate the 19 loops                 | M      |
| A11Y-1, A11Y-2                             | Buttons for grid sort, open-record, inbox rows, folders, task rows, Sign out; enable the two template lint rules | M      |
| SEC-1, BLD-4                               | `_headers` file: security headers (report-only first) and immutable caching for hashed assets                    | M      |
| BLD-1, BLD-2                               | `sideEffects: false`; lazy help index; narrow entry point for the companion app                                  | M      |
| BLD-5, BLD-6                               | Conditional preloading; tighter budgets                                                                          | S      |
| TST-1, TST-5                               | Grid and email-store specs for the findings above                                                                | M      |
| CMP-3, CMP-5, CMP-6                        | Retry timer and foreground flush; request timeouts; distinguish location errors                                  | M      |
| RX-5                                       | Request guards in the seven views                                                                                | S each |
| A11Y-4, A11Y-5, A11Y-6, A11Y-7             | Labels and error links in shared inputs; persistent error toasts above dialogs; named dialogs                    | M      |

### Tier 4 — Medium-term architectural improvements

| Finding            | Change                                                                                                                      | Effort |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------- | ------ |
| NET-4, NET-12      | Batch link for queries; single-flight shared lookups; short cache for the per-request auth lookup. Measure before and after | M–L    |
| SEC-2              | Sandboxed iframe for email bodies; remote images off by default                                                             | M      |
| CMP-4, BLD-7       | Persist the turf payload; cache scripts in the service worker; offline resume                                               | M–L    |
| CMP-8, row 24      | Conditional turf refresh; cheaper per-operation handling on the server; load test at 200 volunteers                         | L      |
| PERF-1, PERF-2     | Delegated grid listeners; coalesced resize; profile before and after                                                        | M      |
| TST-1 (structural) | Split `datagrid.ts` (2,970 lines) along the controllers it already has, with specs per part                                 | L      |
| TST-6, TST-8       | Zoneless test setup; three real-browser journeys                                                                            | M      |
| BLD-3              | Stable vendor chunk so a small change does not rename most files                                                            | M      |

### Tier 5 — Optional improvements

MNT-1 (delete Jest leftovers), TST-10 (delete dead files), MNT-2 and MNT-3 (reduce type escapes), MNT-5 (`ngModel` to signal forms when next edited), BLD-8, BLD-9, BLD-11, BLD-12, A11Y-8, A11Y-9, A11Y-10, PERF-3, PERF-6, FLD-10, UXC-20, UXC-24, and the remaining Low rows in section 3.3.

---

## 6. Audit coverage

### Delegated investigations

Fourteen read-only auditors ran in parallel on a cheaper model. Each had a fixed scope, was told not to build, test or edit, was told to search `REVIEW.md`–`REVIEW7.md` before reporting, and returned findings in one format.

| #   | Scope                                                     | ID prefix | Reported                                   |
| --- | --------------------------------------------------------- | --------- | ------------------------------------------ |
| 1   | Angular architecture, routing, dependency injection       | ARCH      | Yes                                        |
| 2   | Signals, RxJS and state                                   | RX        | Yes                                        |
| 3   | Network requests and backend cost                         | NET       | Yes                                        |
| 4   | Rendering performance and memory                          | PERF, MEM | Yes                                        |
| 5   | Security                                                  | SEC       | Yes                                        |
| 6   | Accessibility and CSS                                     | A11Y, CSS | Yes                                        |
| 7   | Bundle, build and deploy                                  | BLD       | Yes                                        |
| 8   | Testing and maintainability                               | TST, MNT  | Yes                                        |
| 9   | Correctness: people, households, companies, imports       | CRM       | Yes, with a context loss (see limitations) |
| 10  | Correctness: email, newsletters, automations, forms       | COM       | Yes                                        |
| 11  | Correctness: tasks, events, shifts, donations, canvassing | FLD       | Yes                                        |
| 12  | Correctness: dashboard, settings, billing, auth pages     | ADM       | Yes                                        |
| 13  | Companion phone app                                       | CMP       | Yes                                        |
| 14  | Shared UI library and the data grid                       | UXC       | Yes                                        |

### Read by the lead reviewer

`trpc-service.ts`, `trpc-refreshlink.ts`, `token-service.ts`, `auth-service.ts`, `route-reuse-strategy.ts`, `navbar.ts` (poll), and the cited lines of every finding marked Verified. Backend, for cross-checking only: `modules/auth/controller.ts` (token renewal), `trpc.ts` (per-request session check), `modules/auth/trpc.router.ts`, `lib/rate-limiter.ts`, `lib/base.repo.ts` (column selection and filter operators), `modules/tags/repositories/tags.repo.ts`, `modules/workflows/controller.ts`, `modules/billing/plan-gate.ts`, `modules/companion-access/trpc.router.ts`, `libs/common` canvassing and donation schemas.

### Findings independently verified

All 17 High findings (two of them, ADM-2 and UXC-3, remain "probable" because the trigger depends on runtime ordering), and these Medium findings: CRM-2, CRM-5, COM-2, COM-6, COM-13, FLD-5, ADM-4, ADM-5, TST-2, ARCH-4, UXC-4, UXC-5, UXC-7, UXC-19, NET-2, NET-3, NET-7 (partly), SEC-1, SEC-2, SEC-4, PERF-1, PERF-2, PERF-3, PERF-5, CMP-6, RX-9, and one of the seven RX-5 sites. Bundle sizes were re-measured from the build output on disk. The light-theme primary-button contrast ratio was recomputed.

### Severity changes made by the lead reviewer

- BLD-5 (preload everything) lowered from High to Medium: it costs visitors' data, not hosting money.
- UXC-3 (restored sort) kept at High but marked probable: the read path is confirmed, the trigger needs a browser.
- Findings from several auditors that described the same defect were merged under one ID; the merged IDs are named in each finding.

### Tests and diagnostics performed

| Diagnostic                                        | Result                                                                                                  |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `npx nx test frontend --skip-nx-cache`            | Passed. The working tree contained uncommitted edits from other sessions at the time.                   |
| Bundle measurement from `dist`                    | Done. The output was rebuilt by another process at 09:42 during the audit; figures are from that build. |
| Lint, production build                            | Not run by this audit.                                                                                  |
| `npm audit`                                       | Not run (needs network access).                                                                         |
| Browser profiling, Lighthouse, screen-reader pass | Not run.                                                                                                |
| Load test                                         | Not run, by the audit's rules.                                                                          |

### Areas not inspected, or inspected only in part

- `apps/website` (marketing site): bundle size only.
- `datagrid.html`: about half of its 995 lines were read; the grid's toolbar, dropdown and filter-panel components were skimmed.
- Smaller shared display components (stat card, status badge, geocode chip, stepper, fields selector) were listed, not read.
- Public form, public event and donor portal pages: read for correctness, not exercised.
- Backend handlers: read only where a frontend finding depended on them. Query counts in section 4 are estimates.
- CRM-4, CRM-8 and CRM-10 to CRM-13: the auditor lost its working context and could not re-check line numbers. They are listed as leads only.

### Missing information

- Production request and query metrics (requests per user-hour, renewal counts per IP, slowest procedures).
- How many tabs real users keep open, and how many users share an office IP address.
- Real response headers from the three static hosts (`Cache-Control`, compression).
- Google Maps and Places usage by SKU.
- Whether the turf re-cut overlap (FLD-9) is intended.

### Items that need runtime profiling or production data before acting

| Item                          | What to measure                                                                                                                                                                              |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NET-1                         | Two and five tabs open for 15 minutes: count renewal calls and any 429 responses                                                                                                             |
| ADM-2                         | Open the drill-down with zero overdue tasks; count requests in 10 seconds                                                                                                                    |
| UXC-3                         | Sort, reload, sort a different column; inspect `sortModel`                                                                                                                                   |
| NET-7                         | Free-plan sign-in: is an error toast shown                                                                                                                                                   |
| PERF-1, PERF-2, PERF-3        | Chrome performance trace: resize a column, move the pointer across 100 rows, pan a 2,000-door map                                                                                            |
| NET-4                         | Request count and total time for a person page before and after batching                                                                                                                     |
| BLD-4                         | `curl -I` on a hashed asset on each host                                                                                                                                                     |
| CMP-4                         | Reload the companion app in airplane mode on a real phone                                                                                                                                    |
| Section 4 rows 22–25          | Staging load test at 200 simulated volunteers                                                                                                                                                |
| A11Y findings marked Reported | Keyboard-only pass and one screen-reader pass on sign-in, People grid, a person page, the inbox and a public form                                                                            |
| Core Web Vitals               | Largest Contentful Paint and Interaction to Next Paint on sign-in and the dashboard, on a throttled mid-range phone profile. No performance number in this report is a measurement of speed. |
