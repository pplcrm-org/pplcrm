# G5: Edge workers, website and operations

Commit examined: 6cc9539ea. Database slot: 24.

## 1. Scope and method

Read: the three edge workers in `infra/`, the companion service worker, the website code that has logic, the shared help content and its generated files, `tools/ops`, `tools/deploy`, `scripts/`, the health routes, the operations watchdog, `preflight-lint.ts`, `org-mode.ts`, and the deploy workflows. Statements of fact on the website and in the help articles were compared with the code.

Reproduction specs (they assert the correct behaviour, so they fail today; each file also has a control that passes):

| Spec                                                                       | Result             |
| -------------------------------------------------------------------------- | ------------------ |
| `apps/companion/src/sw.auditG5.spec.ts`                                    | 2 failed, 1 passed |
| `libs/common/src/lib/help/help-content.auditG5.spec.ts`                    | 1 failed, 1 passed |
| `libs/common/src/lib/preflight-lint.auditG5.spec.ts`                       | 1 failed, 2 passed |
| `apps/backend/src/app/modules/households/operator-scripts.auditG5.spec.ts` | 4 failed, 2 passed |

Nothing was run against production or the network. No application code was changed.

## 2. Business invariants checked

| Invariant                                                                                  | Where enforced                                       | Result                                        |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------- | --------------------------------------------- |
| A public page on an organization's address always resolves to that organization            | `infra/pplforms-edge/src/index.ts` `forwardedSearch` | Holds                                         |
| A visitor cannot send the headers that the edge workers use to state the visitor's address | both edge workers                                    | Holds                                         |
| `/api/*` is never answered with the app page                                               | `run_worker_first` in both `wrangler.toml` files     | Holds                                         |
| An outage alerts once and reports recovery                                                 | `infra/uptime-edge/src/index.ts`                     | Holds by reading                              |
| A phone uses the current app files when it has signal                                      | `apps/companion/src/sw.js`                           | Fails when only the maps key changes (G5-1)   |
| Prices on the website equal the prices in `plans.ts`                                       | `pricing-page.ts` reads `plans.ts`                   | Holds                                         |
| The displayed currency follows the visitor's country                                       | Pages Function `/api/geo-rates`                      | Fails, the function is not deployed (G5-2)    |
| Help text shows links, not markup                                                          | `parseHelpInline`                                    | Fails in four places (G5-3)                   |
| Links in the published Markdown documents work                                             | `generate-help-static.ts`                            | Fails (G5-4)                                  |
| Maintenance scripts write the same values as the application                               | `scripts/`                                           | Fails (G5-7, G5-8, G5-9)                      |
| Security limits stated on the website equal the code                                       | see section 5                                        | Hold, except the privacy provider list (G5-5) |

## 3. Findings

### G5-1 — A new Google Maps key does not reach phones that already have the companion app

- Severity: P3. Status: reproduced. Previously known: no.
- Location: `apps/companion/src/sw.js:19`, `:77`, `:98`, `:158`; `.github/workflows/deploy.yml:67-77`; `tools/deploy/static-headers.mjs:16-17`.
- What happens: the deploy writes the maps key into the built scripts after the names of the files are fixed. The service worker keeps files by name and never fetches a name that it already has. Its comment says "File names contain a hash of their content, so a stored file is never out of date", which is not true for the script that holds the key. The phone keeps the old key, or the empty placeholder, until a release changes the source of that script.
- Trigger: rotate the key, or set it for the first time, and run the deploy again, as `deploy/GO-LIVE-CHECKLIST.md:101-103` instructs. The volunteer reloads the app.
- Evidence: `AssertionError: expected 'const mapsKey = \'key-one\';' to contain 'key-two'` (`sw.auditG5.spec.ts:134`, and `:149` for a later release that keeps the script).
- Attempts to disprove: a renamed script is updated (control passes). `storeRelease` returns early when the page is the same, and `storeFiles` reuses the stored copy when the page is new, so neither path helps. The key is read in the companion's `app.config.ts`, so it is normally in the main script, which many releases rename. This limits how long the fault lasts.
- Reproduction: run the companion spec above.
- Suggested regression test: the two failing tests of that spec.
- Direction of repair: give the key to the app in a file that the worker does not store by name, or include the key in the file names, or change `CACHE` in the deploy when the key changes.

### G5-2 — The website's `/api/geo-rates` function is never deployed

- Severity: P3. Status: code-confirmed. Previously known: no.
- Location: `.github/workflows/deploy.yml:300`; `apps/website/functions/api/geo-rates.ts`; `apps/website/src/app/ui/currency.service.ts` (`refresh`); `deploy/PROD-CHECKLIST.md:329`.
- What happens: `wrangler pages deploy` takes Functions from a `functions` folder in the folder where it runs. The step runs in the repository root, which has no such folder. The path is then answered by the rule `/* /index.html 200`, which is a page and not JSON. The website falls back: the visitor's browser asks `open.er-api.com` for the rates, and the country is guessed from the browser language. A visitor in Canada whose browser is set to US English sees US dollars.
- Trigger: open the pricing page in production.
- Evidence: in the source of wrangler 4.112.0, `functionsDirectory = customFunctionsDirectory || path.join(process.cwd(), "functions")`, and Functions are built only if that folder exists. The step sets no `workingDirectory`, unlike the two worker steps. No step copies the folder.
- Attempts to disprove: searched the workflow, `project.json` and the build assets for a copy of the folder; none. The action installs its own wrangler version, which was not examined; that Functions come from the working directory is also the documented behaviour of Pages. The live site was not requested, because network use was not allowed.
- Suggested regression test: a test of the deploy workflow that the website step runs in a folder that contains `functions`; or a request for `/api/geo-rates` in the check after a deploy, requiring JSON.
- Direction of repair: run the step with `workingDirectory: apps/website` and the path `../../dist/apps/website/browser`.

### G5-3 — Four help texts show raw link markup

- Severity: P3. Status: reproduced. Previously known: no.
- Location: `libs/common/src/lib/help/articles/administration.ts:243` and `:778`, `getting-started.ts:131`, `outreach.ts:337`; `libs/common/src/lib/help/help-types.ts` (`parseHelpInline`).
- What happens: only targets that begin with `/` become links. Two texts link to a heading in the same article (`#cancel-downgrade`, `#households-under-the-map`) and two link to another site. The reader sees, for example, `[Canceling a paid plan](#cancel-downgrade)`, both in the app and on the website.
- Trigger: open the help articles Settings, Drawing boundaries, Beta approval or Deliverability.
- Evidence: the spec lists all four; the message begins `AssertionError: expected [ …(4) ] to deeply equal []`.
- Attempts to disprove: the parser leaves such targets as text on purpose, but the articles were written as if they were links. Both headings exist. `help-content.spec.ts` checks only segments that did become links, so it passes.
- Suggested regression test: the failing test of `help-content.auditG5.spec.ts`.
- Direction of repair: accept `#heading` and `https://` targets in the parser, or write the four texts with `/help/...` targets and plain names.

### G5-4 — The published Markdown documents contain links that do not work

- Severity: P3. Status: code-confirmed. Previously known: no.
- Location: `libs/common/src/lib/help/help-markdown.ts` (`blockToMarkdown`); `apps/website/tools/generate-help-static.ts:104-117`.
- What happens: the website publishes each article as `docs/<id>.md` and names these files in `llms.txt`. The files keep the targets of the app, such as `/help/import` and `/workspace/billing`. On pplcrm.com these addresses do not exist, and the rule for unknown addresses returns the home page with status 200. The HTML version of the same article changes the targets to `/docs/<id>` and `https://app.pplcrm.com/...`.
- Trigger: follow any link in a published Markdown document.
- Evidence: a script over all 45 articles counted 282 such links, 119 of them to `/help/...`.
- Attempts to disprove: `help-markdown.spec.ts` requires that the markup is kept, so that readers have the links; it does not consider that the targets are wrong on the website. No later step of the generator changes them.
- Suggested regression test: generate one article and require that every link target is `https://` or `/docs/`.
- Direction of repair: change the targets in the generator with the rule that the HTML version uses.

### G5-5 — The privacy policy does not name two transfers of data

- Severity: P3. Status: code-confirmed. Previously known: partly (`docs/website-review.md`, item 3, names the Postmark transfer for legal review; the exchange-rate request is new).
- Location: `apps/website/src/app/legal/privacy-content.ts:146` and `:163`; `apps/backend/src/app/modules/newsletters/preflight.service.ts:57`; `apps/website/src/app/ui/currency.service.ts`.
- What happens: the policy says that Postmark delivers transactional email. The manual deliverability check also sends the subject and the HTML of a newsletter to Postmark's spam check, as the security page states. The list of exceptions to storage in Canada leaves this out. Because of G5-2, the browser of a visitor also contacts `open.er-api.com`, which the policy does not name.
- Trigger: run the manual deliverability check; open the pricing page.
- Evidence: the locations above, and `security-content.ts:125`.
- Attempts to disprove: searched the policy for the spam check and for exchange rates; neither is there.
- Suggested regression test: none is practical; the claims registry should list both transfers.
- Direction of repair: complete the text; repairing G5-2 removes the second transfer in normal use.

### G5-6 — The newsletter check reports a file name as a deceptive link

- Severity: P3. Status: reproduced. Previously known: no.
- Location: `libs/common/src/lib/preflight-lint.ts:446-468`.
- What happens: link text such as `report.pdf` is taken for the address of a site, because the check accepts any ending of two or more letters. The writer is told "Link text claims one site but points to another", with severity `block` and a deduction of 30 points. Alone this gives a score of 70, and the newsletter can still be sent. With other deductions of more than 20 points the score falls below 50, and the send is refused.
- Trigger: a newsletter with a link whose text is a file name.
- Evidence: `AssertionError: expected [ Array(1) ] to deeply equal []`, received `Link text claims one site but points to another (e.g. "report.pdf").`
- Attempts to disprove: a real mismatch is reported and ordinary link text is not (both controls pass).
- Suggested regression test: the failing test of `preflight-lint.auditG5.spec.ts`.
- Direction of repair: ignore text whose ending is a common file type.

### G5-7 — `households:recompute-fp` writes outdated address keys and empties part of the duplicates queue

- Severity: P3. Status: reproduced. Previously known: no.
- Location: `scripts/recompute-fingerprints.ts:81` and `:173`; compare `apps/backend/src/app/lib/address-normalize.ts` (`fingerprintFull`) and `duplicate-maintenance.service.ts`.
- What happens: the script has its own copy of the address rules. Commit 0db6efbdb changed the application so that an address without a street has no key; the script still writes one. Two households that give only the town "Oakville" then have the same key, and two people with the same name in them are listed as duplicates at the same address. The script also deletes every row of `potential_duplicates` and writes back only the groups of people. The groups of households and companies are gone, and groups that staff dismissed come back.
- Trigger: an operator runs `npm run households:recompute-fp`. It handles all workspaces.
- Evidence: `AssertionError: expected 'oakville' to be null`; `AssertionError: expected [] to have a length of 2 but got +0`.
- Attempts to disprove: the daily jobs `recompute_address_fingerprints` and `recompute_all_duplicates` write the correct values again, so the wrong state normally lasts at most about a day. New records are not put in a wrong household: the application gives an incoming address without a street no key, so it matches nothing. No document tells the operator to run the script. For these reasons it is P3.
- Suggested regression test: the two failing `recompute-fp` tests of the backend spec.
- Direction of repair: delete the script and its npm command, or let it queue the existing background job.
- Introduced by the recent repair: the key difference, yes; the loss of household groups is older.

### G5-8 — `households:regeocode-all` always fails

- Severity: P3. Status: reproduced. Previously known: no.
- Location: `scripts/regeocode-all.ts:112-123` and `:130-141`.
- What happens: the script sets the columns `district`, `precinct` and `ward` of `households`, which no longer exist. It stops at the first household.
- Trigger: `npm run households:regeocode-all` on a database with one household that has an address.
- Evidence: `error: column "district" of relation "households" does not exist` (code 42703).
- Attempts to disprove: the baseline schema has none of the three columns, and no dated migration adds them. The failure comes before any change is saved, so no data is damaged.
- Suggested regression test: the last test of the first block in the backend spec.
- Direction of repair: delete the script, or let it use the application's own geocode queue, which also has the daily limits.

### G5-9 — `boundary-catalog build --only` removes all other maps from the catalog

- Severity: P3. Status: reproduced. Previously known: no.
- Location: `scripts/boundary-catalog.ts:362`.
- What happens: the documented option `--only <slug>` rebuilds one map, but the generated file `catalog.entries.ts` is written with only that map. If the file is committed, the other five published maps can no longer be added in any workspace.
- Trigger: `npm run boundary-catalog -- build --only ca-prov-ab-2019`.
- Evidence: `AssertionError: expected [ 'ca-prov-ab-2019' ] to deeply equal [ 'ca-fed-2023', 'us-cd-119', …(4) ]`. The real script ran in a scratch folder with a stand-in for the map converter.
- Attempts to disprove: a full build lists all six maps (control passes). The script's last line prints how many entries it wrote, and the change is visible in the diff, so a careful maintainer would notice.
- Suggested regression test: the failing test of that block.
- Direction of repair: with `--only`, read the present catalog and replace only the entry of that map.

### G5-10 — Help and messages send people to "Settings", but the page is under "Workspace"

- Severity: P3. Status: code-confirmed. Previously known: no.
- Location: help: `administration.ts:128` (Settings → Billing), `engagement.ts:349` and `:880` (Settings → Organization), `engagement.ts:653` (Settings → Companion Apps), `outreach.ts:463` (Workspace → SLA Configuration). App: `newsletter-add.ts:238`, `newsletters-page.ts:218`, `emailstore.ts:360`, `users-page.ts:163`, `workflows.handlers.ts:1183`.
- What happens: the menu entry is named **Workspace**. The only entry named **Settings** is in the profile menu and opens personal preferences, which have none of these sections. The section "SLA Configuration" is named **Service levels**.
- Trigger: follow one of these texts.
- Evidence: `sidebar-items.ts:316`, `navbar.html:303-305` and `:362`, `settings.config.ts:259`.
- Attempts to disprove: the page itself has the heading "Workspace settings", so most people will find it. Other help texts use "Workspace → ...".
- Suggested regression test: a check in `help-content.spec.ts` that every "Workspace → X" names a section of the settings page, and that no text says "Settings → ".
- Direction of repair: replace the texts.

### G5-11 — The billing page in the app advertises "300+ integrations"

- Severity: P3. Status: code-confirmed. Previously known: partly (`docs/website-review.md`, item 5, asks for a review of the shared label).
- Location: `libs/common/src/lib/billing/plans.ts:273`; shown by `apps/frontend/src/app/experiences/settings/billing/billing-settings.html:226`.
- What happens: a workspace owner who compares plans reads "API access & 300+ integrations" as a feature of a paid plan. The website replaces this label because the number has no source. The Zapier app is also not published yet (`deploy/GO-LIVE-CHECKLIST.md`, item 20).
- Trigger: open Workspace → Billing.
- Evidence: `pricing-page.ts:166` replaces the label; the app page prints `plan.features` unchanged.
- Attempts to disprove: searched the repository for a list or count of integrations; none.
- Suggested regression test: none needed after the text is changed.
- Direction of repair: change the label in `plans.ts` to "API access and integrations" and remove the replacement on the website.

## 4. Rejected suspicions

- Uptime worker repeats or loses alerts: the state is saved per target and the changes are handled in order.
- The visitor address can be forged through the edge workers: both remove the incoming headers and set their own.
- pplforms worker answers a donation form with JSON when the server is down: the page sends the form with a script that expects JSON. Only a browser without scripts sees it.
- Pricing calculator differs from `plans.ts`: prices, brackets and limits are read from the same source.
- EULA says that an import with many undeliverable addresses pauses sending: `import-verification.ts` does this.
- "Tries again for about eight hours" for webhooks: the delays are 5 minutes, 30 minutes, 2 hours and 6 hours.
- 30 payments per hour, step-up list, code and session lifetimes, warm-up limits, retention periods: equal to the code.
- EULA §§3, 5, 8 and 10 against other pages (full export, reading mail after a downgrade): already recorded for legal review in `docs/website-review.md`, item 3. Not repeated as a finding.
- Icons and the manifest are kept by the service worker without a content hash: they change rarely and have no effect on data.
- Website links to documents: every `/docs/...` target exists. Two reported names were component file names, not links.
- Zapier app: triggers, actions and fields match the routes that were read.

## 5. Coverage ledger

| Area                                                                  | Depth     | Note                                                              |
| --------------------------------------------------------------------- | --------- | ----------------------------------------------------------------- |
| `infra/go-edge`, `infra/pplforms-edge`                                | full read |                                                                   |
| `infra/uptime-edge`                                                   | full read | not run                                                           |
| Companion service worker                                              | full read | spec written                                                      |
| Website: currency, pricing, navigation, sign-up links, generated help | full read |                                                                   |
| Website: feature, audience, comparison and legal text                 | partial   | facts with numbers were checked first                             |
| Help articles changed in 0db6efbdb                                    | partial   | all changed text read; about 20 statements compared with the code |
| Other help articles                                                   | skimmed   | links and labels checked by script                                |
| `tools/ops`, `tools/deploy`                                           | full read | not run                                                           |
| `scripts/`                                                            | full read | three scripts run in tests                                        |
| `tools/zapier-app`                                                    | full read | not run                                                           |
| Health routes, operations watchdog, cron registry                     | full read |                                                                   |
| `infra/azure/monitoring.bicep`                                        | partial   | from line 60                                                      |
| `preflight-lint.ts`, `org-mode.ts`, `plans.ts`, `currency.ts`         | full read |                                                                   |
| `deploy.yml`, `deploy-infra.yml`, `verify.yml`                        | full read |                                                                   |

## 6. Not examined and limits

- The live website, the live edge workers and the Cloudflare and Azure settings. G5-2 therefore rests on source code only.
- The wrangler version that the deploy action installs by default for the Pages steps.
- Social image tools in `apps/website/tools/social`.
- Whether the legal texts are sufficient in law.
- The help articles that the last repair did not change were not compared with the code statement by statement.
