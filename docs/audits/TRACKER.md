# Investigation tracker

Audit of the pplCRM repository, started 2026-12-23. Code examined: commit `6cc9539ea` (main, and the
version production runs). Production code is not changed by this audit.

## Investigations

| Agent | Area                                  | Report                           | State    |
| ----- | ------------------------------------- | -------------------------------- | -------- |
| 01    | PostgreSQL, transactions, integrity   | `01-database-integrity.md`       | reviewed |
| 02    | Background jobs and retries           | `02-background-jobs.md`          | reviewed |
| 03    | Billing, donations, reconciliation    | `03-financial-correctness.md`    | reviewed |
| 04    | Workspace and campaign context        | `04-tenant-campaign-context.md`  | reviewed |
| 05    | Domain events, automations, Zapier    | `05-domain-events.md`            | reviewed |
| 06    | Email, SMS and mailbox sync           | `06-communications.md`           | reviewed |
| 07    | REST, tRPC, Zod, shared models        | `07-api-contracts.md`            | reviewed |
| 08    | Migrations and deployment             | `08-deployment-compatibility.md` | reviewed |
| 09    | Angular signals, state, forms         | `09-angular-state.md`            | reviewed |
| 10    | Data grid, selection, bulk actions    | `10-datagrid.md`                 | reviewed |
| 11    | Companion app offline and sync        | `11-companion-offline.md`        | reviewed |
| 12    | Public forms, events, registration    | `12-public-forms.md`             | reviewed |
| 13    | Performance and resource cleanup      | `13-performance.md`              | reviewed |
| 14    | Dates, time zones, numbers            | `14-dates-and-numbers.md`        | reviewed |
| 15    | Test coverage and regression patterns | `15-test-coverage.md`            | reviewed |

## Review and additional investigations

All 15 investigations reported 116 findings (2 P1, 38 P2, 76 P3) before review. Thirteen reviewers judge
them; three more judge every P2 a second time. Eight additional investigations cover what the first
fifteen left out. Their findings are reviewed as well.

| Id  | Additional area                      | Report (`additional/`)               | State    |
| --- | ------------------------------------ | ------------------------------------ | -------- |
| G1  | Accounts, sign-in, sessions          | `G1-accounts-and-sessions.md`        | reviewed |
| G2  | Maps, boundaries, turf cutting       | `G2-maps-and-boundaries.md`          | reviewed |
| G3  | Operations that really run at once   | `G3-simultaneous-operations.md`      | reviewed |
| G4  | Frontend code nobody had opened      | `G4-unread-frontend.md`              | reviewed |
| G5  | Edge workers, website, operations    | `G5-edge-website-operations.md`      | reviewed |
| G6  | Imports, exports, files, sample data | `G6-data-in-and-out.md`              | reviewed |
| G7  | Rules repaired in one place only     | `G7-interactions-between-repairs.md` | reviewed |
| G8  | Checks in a real browser             | `G8-real-browser.md`                 | reviewed |

## State on 2026-12-24

All investigations are finished and all 188 findings are judged. 153 are repaired, 5 partly, 28 are open and 2
are no defects. See `16-verified-findings.md` and `17-remediation-backlog.md`.
