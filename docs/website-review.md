# pplCRM website review, 17 December 2026

The revised marketing site has **12,485 visible words across 33 pages**, down from 24,235 across 27 pages (48.5% less). This includes the new feature index and five guides. The changes are local and have not been deployed.

## Decisions

- The root opens with a household directory, four audience links and neutral signup. Each audience has its own workflow, feature order, metadata, product screenshot and signup mode. Office visitors see casework and clinics. Campaign visitors see field reporting. Donor histories lead the non-profit page. Families and ministries lead the church page.
- Cuts exceeded the indicative targets on several pages. Removing the repeated network pitch, phone mock-ups and competitor scorecards saved the most space. The comparison now covers five decisions with dated vendor links. The feature guides link to setup instructions. Reporting is covered in context, including field reports and event attendance.
- Free includes unlimited stored contacts and households. Subscriber limits still affect sending. A contact can count towards billing without opting in. The site distinguishes this from permission to email. It shows USD billing, estimated conversions, annual totals, automatic bracket changes, fees, staff limits and the difference between demo access and a live plan.
- The site explains Canadian hosting separately from overseas processing, names supported CSV examples, describes deletion windows and qualifies newsletter delivery and device security. Removed promises about unconditional AI review, exporting everything, integration counts and unrestricted demo use.
- Public help comes from the same source as in-app help. Edits there also appear inside the CRM. No authorization, billing, backend, infrastructure or dependency changes were made.

## Visible words

Measured on two local production builds in Chromium at 1440 × 900, using rendered body text in the default state. Counts exclude shared header and footer, scripts, markup, comments, hidden and screen-reader-only text, and text inside screenshots. Counted whitespace-separated tokens containing a letter or digit, including visible captions, examples, controls and table values. The help centre, legal agreements and stub page are outside the comparison. Security is included. Repeated content on different pages counts on each page.

| Path                             | Before | After | Reduction |
| -------------------------------- | -----: | ----: | --------: |
| `/`                              |  1,295 |   457 |     64.7% |
| `/for/offices`                   |  1,295 |   544 |     58.0% |
| `/for/campaigns`                 |  1,269 |   551 |     56.6% |
| `/for/nonprofits`                |  1,184 |   512 |     56.8% |
| `/for/churches`                  |  1,202 |   527 |     56.2% |
| `/about`                         |    538 |   229 |     57.4% |
| `/compare`                       |  2,217 |   403 |     81.8% |
| `/pricing`                       |    438 |   371 |     15.3% |
| `/security`                      |  1,615 | 1,478 |      8.5% |
| `/canvassing`                    |  1,428 |   741 |     48.1% |
| `/deliveries`                    |  1,100 |   514 |     53.3% |
| `/districts`                     |  1,832 |   758 |     58.6% |
| `/faq`                           |  1,641 |   860 |     47.6% |
| `/data-ownership`                |    484 |   207 |     57.2% |
| `/careers`                       |    259 |    49 |     81.1% |
| `/switch`                        |    470 |   283 |     39.8% |
| `/switch/breeze`                 |    692 |   368 |     46.8% |
| `/switch/mailchimp`              |    730 |   360 |     50.7% |
| `/switch/nationbuilder`          |    759 |   387 |     49.0% |
| `/switch/planning-center`        |    724 |   369 |     49.0% |
| `/use-cases`                     |    257 |   118 |     54.1% |
| `/use-cases/advocacy`            |    429 |   206 |     52.0% |
| `/use-cases/constituency-office` |    451 |   224 |     50.3% |
| `/use-cases/federal-campaign`    |    524 |   260 |     50.4% |
| `/use-cases/municipal-campaign`  |    477 |   216 |     54.7% |
| `/use-cases/nonprofit`           |    441 |   241 |     45.4% |
| `/use-cases/provincial-campaign` |    484 |   238 |     50.8% |
| `/features`                      |      0 |   186 |       New |
| `/features/contacts`             |      0 |   164 |       New |
| `/features/casework`             |      0 |   173 |       New |
| `/features/email`                |      0 |   172 |       New |
| `/features/events`               |      0 |   156 |       New |
| `/features/fundraising`          |      0 |   163 |       New |

## Owner review before release

1. **Office and election data.** Use separate workspaces, with separate staff reviews and billing. Organization modes set defaults and vocabulary. Within one workspace, people, households, companies and tags are shared. Some operational records, permissions and consent are campaign-specific, but owners and admins can access all campaigns. [Carry-over](../apps/backend/src/app/modules/campaigns/controller.ts#L612) can copy support and eligible subscriptions between contexts without an office exclusion. Decide whether to restrict that flow, warn administrators or add further safeguards. No technical separation was added.
2. **Volunteer access.** [Roaming defaults on](../apps/backend/src/app/lib/canvass-roam-policy.ts). An unassigned volunteer without a join-code restriction may see choices across active campaigns in the workspace. Per-volunteer overrides take precedence. Review [eligibility](../apps/backend/src/app/modules/canvassing/controller.ts#L2143) and EULA §10. Revocation cannot erase queued results on a device.
3. **Legal review.** Compare [EULA](../apps/website/src/app/legal/eula-content.ts) §§3, 5, 8 and 10 and the [privacy policy](../apps/website/src/app/legal/privacy-content.ts) against the new security page. Review promises about all-data exports, immediate erasure, access after downgrade, sending domains, AI checks, residency, compliance and processing by third parties. Manual spam checks send draft subject and HTML to Postmark. Anthropic review may include draft content. Confirm retention of attachments and export blobs after deletion. Binding text was left unchanged.
4. **Production settings.** Canada Central is the only region verified in source. Other region choices are requests. Confirm deployed backup settings, beta approval, the configurable 1% donation platform fee and live Stripe configuration before release. Free downgrade blocks inbox access and schedules mail purge after 30 days. Confirm whether counting duplicate and unsubscribed contacts in [billing](../apps/backend/src/app/modules/billing/subscriber-count.ts) is intended.
5. **Product consistency.** Check the demo seeder’s use of legacy delivery routes against the current delivery outing workflow. Only yard sign and flyer requests were verified. Review shared plan labels for regional choice, custom reports, coded templates, dynamic content, integrations and AI checks before reusing them elsewhere. The marketing matrix filters or qualifies unverified wording.
6. **Future content.** No approved founder narrative was found. A short factual account could enrich About. Replace the real sample inbox and donor screenshots with mode-specific captures when available. Their sidebars or fields still include campaign terminology. Capture event registration and newsletter screens before adding illustrations to those guides.

## Verification

- Production build and prerendering passed with the Nx daemon disabled after a socket failure. The generator checked audience screenshot assets. No standalone claims validator was found. Reviewed claims against the registry and implementation.
- `nx run-many -t lint test -p website common`, root ESLint for edited TypeScript and HTML, Prettier and both website TypeScript projects passed. The website suite contains five new landing-page tests. Fixed an implicit return in the Vitest logging callback surfaced by the spec type check.
- Checked all 81 sitemap entries for local destinations, images, unique metadata, canonical URLs, Open Graph, JSON-LD and single H1s. All 53 local fragment references resolved.
- Rendered all 33 marketing pages at 1440 and 390 pixels in Chromium. Inspected text and screenshots. Checked for horizontal overflow and missing images. Tested keyboard selection of all audiences, signup destinations, feature navigation, the mobile menu, route changes, the monthly and annual price displays, subscriber slider and CAD display using a simulated exchange rate. The static build lacks the Cloudflare rates endpoint. The fallback displayed USD.
- No live signup, payment, email delivery, restore test, deployment, full accessibility audit or cross-browser certification was performed.

## Files

Added the following files. No tracked files were removed.

- `apps/website/AGENTS.md`
- `apps/website/src/app/home/home-page.spec.ts`
- `apps/website/src/app/features/feature-list.ts`
- `apps/website/src/app/features/feature-page.html`
- `apps/website/src/app/features/feature-page.ts`
- `docs/website-review.md`

Modified the following tracked files.

- `.claude/skills/pplcrm-website-claims/SKILL.md`
- `CLAUDE.md`
- `apps/website/project.json`
- `apps/website/src/app/app.routes.ts`
- `apps/website/src/app/canvassing/canvassing-content.ts`
- `apps/website/src/app/canvassing/canvassing-page.html`
- `apps/website/src/app/coming-soon/coming-soon-page.ts`
- `apps/website/src/app/company/about-page.html`
- `apps/website/src/app/company/about-page.ts`
- `apps/website/src/app/company/careers-page.html`
- `apps/website/src/app/company/careers-page.ts`
- `apps/website/src/app/company/data-ownership-page.html`
- `apps/website/src/app/company/data-ownership-page.ts`
- `apps/website/src/app/compare/compare-content.ts`
- `apps/website/src/app/compare/compare-page.html`
- `apps/website/src/app/compare/compare-page.ts`
- `apps/website/src/app/deliveries/deliveries-content.ts`
- `apps/website/src/app/deliveries/deliveries-page.html`
- `apps/website/src/app/districts/districts-content.ts`
- `apps/website/src/app/districts/districts-page.html`
- `apps/website/src/app/docs/docs-article.html`
- `apps/website/src/app/docs/docs-home.html`
- `apps/website/src/app/faq/faq-page.html`
- `apps/website/src/app/faq/faq-page.ts`
- `apps/website/src/app/home/audience-content.ts`
- `apps/website/src/app/home/home-page.html`
- `apps/website/src/app/home/home-page.ts`
- `apps/website/src/app/legal/security-content.ts`
- `apps/website/src/app/pricing/pricing-page.html`
- `apps/website/src/app/pricing/pricing-page.ts`
- `apps/website/src/app/switch/switch-content.ts`
- `apps/website/src/app/switch/switch-guide-page.html`
- `apps/website/src/app/switch/switch-page.html`
- `apps/website/src/app/ui/seo.ts`
- `apps/website/src/app/ui/site-footer.ts`
- `apps/website/src/app/ui/site-header.ts`
- `apps/website/src/app/ui/site-nav.ts`
- `apps/website/src/app/use-cases/use-case-page.html`
- `apps/website/src/app/use-cases/use-case-page.ts`
- `apps/website/src/app/use-cases/use-cases-content.ts`
- `apps/website/src/app/use-cases/use-cases-page.html`
- `apps/website/src/assets/og-card.png`
- `apps/website/src/index.html`
- `apps/website/src/styles.css`
- `apps/website/tools/generate-help-static.ts`
- `apps/website/tools/social/og-card.html`
- `apps/website/vite.config.ts`
- `libs/common/src/lib/help/articles/administration.ts`
- `libs/common/src/lib/help/articles/data-management.ts`
- `libs/common/src/lib/help/articles/engagement.ts`
- `libs/common/src/lib/help/articles/getting-started.ts`
- `libs/common/src/lib/help/articles/outreach.ts`
