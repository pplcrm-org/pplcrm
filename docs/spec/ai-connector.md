# AI connector: read-only first release

**Status:** spike built (off by default), the rest is design · **Date:** 2026-12-30

Customers connect pplCRM to the AI app they already pay for (Claude, later ChatGPT) and ask questions about their
workspace from there. pplCRM runs a remote MCP server. The AI runs on the customer's subscription, so pplCRM pays no
model costs.

## Decisions already made

| Decision       | Choice                                                                                 |
| -------------- | -------------------------------------------------------------------------------------- |
| Free           | Not included                                                                           |
| Grassroots     | People, lists and tasks                                                                |
| Movement       | All of that, plus donations, newsletters, shared inbox, events, canvassing, deliveries |
| Existing lists | Grassroots can open any list the workspace has built, including ones based on giving   |
| New list rules | Grassroots cannot create or preview rules that use Movement-only data                  |
| First release  | Read-only                                                                              |

**Out of scope for good:** sending, publishing, deleting, merging, refunds and bulk export. These stay a click in pplCRM.

**Not possible:** powering AI buttons inside pplCRM from a customer's Claude subscription. Anthropic
[does not permit it](https://code.claude.com/docs/en/legal-and-compliance).

## What the customer sees

1. An admin turns on **AI connector** in workspace settings. It is off by default. The page says which data can leave
   pplCRM and that it goes to the AI provider each person uses.
2. A staff member adds the connector URL in Claude. Claude opens a pplCRM page, where they sign in, confirm with their
   password or passkey, and approve.
3. They ask questions. Each answer links to the records in pplCRM.
4. They can disconnect in personal settings. An admin can disconnect anyone, or turn the connector off for everyone.

On Claude Team plans, an Owner has to add the connector first. Claude Free allows one custom connector per person.

## Tools

Every tool is read-only and says so in its annotations. All are listed on both plans. On Grassroots, a Movement tool
returns "Donations through the AI connector are part of the Movement plan" (worded per area), so the AI can explain the
limit instead of saying pplCRM has no donations. It also means an upgrade works without reconnecting.

| Tool                  | Plan       | Returns                                                                 |
| --------------------- | ---------- | ----------------------------------------------------------------------- |
| `get_workspace`       | Grassroots | The caller's role and plan, campaigns they may use, tag and issue names |
| `search_people`       | Grassroots | People matching text, tags, issues, standing, volunteer status or area  |
| `get_person`          | Grassroots | One person: the allowed fields below and their tasks                    |
| `list_lists`          | Grassroots | Name, description, type, saved member count, last refreshed             |
| `get_list_members`    | Grassroots | One page of a list's people or households                               |
| `list_tasks`          | Grassroots | Tasks by assignee, status, priority, due date or person                 |
| `donation_summary`    | Movement   | Totals for a period                                                     |
| `newsletter_results`  | Movement   | Recent newsletters and their engagement                                 |
| `canvassing_progress` | Movement   | Turf status and field summary                                           |

Pages hold 25 records by default and 50 at most, with a cursor for the next one.

### The Grassroots boundary

Each tool builds its answer from a fixed list of fields, using its own Zod output schema. It must never pass a
repository row through.

This matters because the people query (`persons-grid-query.repo.ts`) adds giving, door-knock, newsletter-open, event and
shift history to **every page of results**, whether or not anyone asked.

| Person data                                                               | Grassroots      |
| ------------------------------------------------------------------------- | --------------- |
| Name, contact details, address, company, electoral areas                  | Yes             |
| Tags, issues, volunteer and staff status                                  | Yes             |
| Support level, voting status, email consent, do-not-contact, deceased     | Yes             |
| Tasks                                                                     | Yes             |
| Where a support level came from (it can say "canvass")                    | No              |
| Giving, emails, newsletter opens, events, shifts, door knocks, yard signs | No              |
| Free-text notes                                                           | No, on any plan |

- **Search filters are a closed list too.** `search_people` does not accept the app's general filter or sort model. None
  of the fields in `PERSON_STATS_RULE_FIELDS` can be filtered, sorted or named.
- **Lists return members, not reasons.** A giving-based list shows who is on it. It does not return the rule or any
  amounts. The list's own name may reveal the rule, which we accept.
- **Smart lists use saved membership.** The answer includes `last_refreshed_at`. The connector never triggers a refresh.

## Architecture

```
Claude ── POST /mcp + token ──> Fastify plugin ──> tool handler ──> existing controllers/repos ──> Postgres (RLS)
   │                               │ checks: token, user, role, campaign, plan, admin switch
   └── OAuth ──> /oauth/* on the API ──> approval page in the CRM
```

New code goes in `apps/backend/src/app/modules/ai-connector/`: one Fastify plugin for `/mcp`, one for OAuth, a service, a
repo and one file per tool. REST is right here because an outside client calls it. The settings and approval pages use a
normal tRPC router.

Handlers call existing controllers and repositories. Two gaps need work:

- **List members cannot be paged.** `getPersonsByListId` and `getHouseholdsByListId` take no page input and return only
  the first window. Both need a cursor.
- **Do not reuse `getMemberCount` for smart lists.** It reruns the whole rule. Count the saved members.

### Acting as the person, not the workspace

Workspace API keys are not suitable. The Zapier route runs each request as the first owner or admin, which would let a
Viewer see every campaign.

Each connector request instead does the following:

1. Look up the token hash inside `runAcrossTenants`, and do nothing else there.
2. Read the user, role and `campaign_id` from the database. Refuse a deactivated or deleted user, and a suspended or
   paused workspace.
3. Check that the admin switch is on, then the plan.
4. Resolve the campaign with `resolveCampaignPin`.
5. Run the tool inside `runWithTenant(tenantId, fn, pin)`.

Step 5 must not use `bindRequestTenant`. It sets the campaign to null, which would remove the campaign limit.

A pinned user who names another campaign is refused, as in tRPC. Admins and owners may pass a campaign. Without one,
the answer uses the office campaign and says so. Tasks have no campaign, so everyone sees the workspace's tasks, as they
do in the app.

Always pass `campaignId` to the people query. Without it, support level, voting status and consent come back empty, which
the AI would report as "unknown".

### Plan gates

Add two entries to `GATED_FEATURES`:

- `aiConnector`, minimum plan `grassroots`
- `aiConnectorFull`, minimum plan `movement`

Call `assertPlanFeature` in every tool. `planFeatureGate` is not enough, because it lets reads through. The connector does
not use the `api` gate, so it can be opened to other plans without opening the API.

## Sign-in (OAuth)

pplCRM acts as both the resource server and the authorization server.

| Endpoint                                    | Purpose                                                         |
| ------------------------------------------- | --------------------------------------------------------------- |
| `/.well-known/oauth-protected-resource/mcp` | Names the authorization server                                  |
| `/.well-known/oauth-authorization-server`   | Endpoints and supported options                                 |
| `GET /oauth/authorize`                      | Checks the request, then sends the browser to the approval page |
| `POST /oauth/token`                         | Exchanges a code or refresh token. Accepts form encoding        |
| `POST /oauth/revoke`                        | Ends a connection                                               |

- **PKCE with S256 is required.** Codes last 60 seconds and work once.
- **Tokens are opaque and stored hashed** (`lib/token-hash.ts`). Access tokens last 30 minutes. Refresh tokens last 30 days
  from last use and rotate each time. Reuse of an old one ends the connection, with a short grace period for retries.
- **Tokens only work here.** The `resource` value is stored and must match this server's URL. A CRM session token is refused
  at `/mcp`, and a connector token is refused everywhere else.
- **Only approved apps can connect.** Clients identify themselves with a Client ID Metadata Document, and we accept a short
  allowlist, starting with Claude. This prevents a look-alike app from asking staff for access. Redirect addresses must
  match exactly; Claude's is `https://claude.ai/api/mcp/auth_callback`. Fetching the document goes through
  `outbound-url-guard.ts`.
- **No open client registration.** Dynamic Client Registration is deprecated in the current MCP spec. Add it only if
  ChatGPT turns out to need it.
- **Approval needs re-authentication** through `assertReauthenticated`, because it creates lasting access.
- **Missing or expired tokens get a 401** with a `WWW-Authenticate` header, which Claude needs in order to start sign-in.
  Plan and permission refusals are tool errors, never a 401.

A password reset, or anything else that ends all of a user's sessions, also ends their connections.

### Protocol version

The newest MCP spec is 2026-07-28, which removes server sessions. Claude's documentation lists support up to 2025-11-25 for
authorization. Build stateless and support both. `@modelcontextprotocol/server` does this from one
endpoint, as the spike confirmed.

## Data

One new dated migration. Every table has `tenant_id` and the `tenant_isolation` policy.

| Table                  | Holds                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `ai_connections`       | User, client, created, last used, revoked                                               |
| `ai_connection_tokens` | Connection, hash, kind (code, access, refresh), resource, PKCE challenge, expiry, used  |
| `ai_connector_calls`   | User, connection, tool, record count, person id for a single-person view, outcome, time |

The admin switch is a workspace setting. Turning it on or off, connecting and disconnecting go in `user_activity`.

Call records are kept for 90 days, matching the activity log. They do not store the search text, which can contain a
supporter's name.

## Risks

| Risk                                                                                                      | Handling                                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Supporter data reaches an AI provider.** It includes political views and may leave Canada.              | Off by default, an admin turns it on, each person approves, every call is recorded.                                                                                                                 |
| **Text in a record instructs the AI.** A form entry can create a person with a hostile name.              | No tool can change anything. Notes are left out. Task details are plain text and shortened. This reduces the risk but cannot remove it: the user's AI may hold other connectors that can send data. |
| **Someone copies the whole database.**                                                                    | Small pages, 60 calls a minute per connection, and a durable limit of 5,000 records per user per day.                                                                                               |
| **A departing staff member keeps access.**                                                                | User status and role are read on every request.                                                                                                                                                     |
| **One customer's traffic blocks another's.** Requests from Claude come from Anthropic's shared addresses. | Limit by connection, not by IP as the Zapier route does. Limit OAuth endpoints with that in mind.                                                                                                   |

`/mcp` accepts requests with no `Origin` header, and refuses any origin that is not on the allowlist. Tokens are never
accepted in a URL or written to logs.

## Copy that must change in the same release

- **Privacy policy:** it says Anthropic receives only newsletter drafts. Explain that a workspace can choose to connect an AI
  app, what is shared, and that the provider's own terms then apply. Have a lawyer review this wording.
- **Security page:** the connector, its limits and its call log.
- **Pricing:** two `FEATURE_MATRIX` rows ("AI connector: people, lists and tasks" and "AI connector: everything else") and
  the matching `PlanDef.features` lines.
- **Help Center:** connecting, what each plan can reach, disconnecting. Regenerate the help index.
- **Skills:** `pplcrm-feature-catalog` and `pplcrm-website-claims`.

Advertise only the tools that have shipped. Until inbox, events and deliveries exist, the Movement row must not say
"everything else".

## Tests that must exist

- A Grassroots response contains no Movement field, checked for every tool against a person who has all of them.
- `search_people` refuses every field in `PERSON_STATS_RULE_FIELDS`.
- A giving-based list opens on Grassroots, without its rule or amounts.
- A pinned Editor and a Viewer cannot reach another campaign through any tool.
- Another workspace's token, ids and cursors return nothing.
- Free is refused. A downgrade takes effect on the next call.
- Turning the switch off, disconnecting, deactivating the user and resetting the password each stop the next call.
- OAuth: wrong redirect, missing PKCE, reused code, reused refresh token, wrong resource and unknown client all fail.
- A real connection from Claude, signed in as each role.

## Build order

1. **Spike:** a `/mcp` endpoint with one dummy tool and the OAuth flow, connected to real Claude. This settles the
   protocol questions before anything depends on them.
2. **Foundation:** migration, OAuth, approval page, settings, call log, limits.
3. **Grassroots tools**, behind a flag, then a few pilot workspaces.
4. **Movement summary tools:** donations, newsletters, canvassing. Start from `getLedgerSummary`, `getReport`, `getTurfs` and
   `getFieldSummary`. Confirm that each one limits a pinned user to their campaign; `getReport` takes only a tenant id.
5. **Launch** with the copy changes above.
6. **Later:** inbox, events, deliveries and giving filters on Movement, then ChatGPT, then drafts and task creation.

## Settled questions

1. **Demo workspaces:** the connector works there. They count as Movement by default, so neither new gate goes in
   `DEMO_EXCLUDED_FEATURES`.
2. **Notes:** not included, on any plan. They can hold anything, including donation details.
3. **Daily limit:** 5,000 records per user. Review it after the pilot.

## The spike

It lives in `apps/backend/src/app/modules/ai-connector/`, with the approval page at `/connect-ai`. It is registered only
when `AI_CONNECTOR_ENABLED=true`. Its one tool, `check_connection`, returns the person's own name, role, workspace, plan
and campaign. It returns no supporter data.

**What it proved**

- One endpoint serves both the 2025 protocol and 2026-07-28, with no session. Only `@modelcontextprotocol/server` is
  needed, not its Fastify helper. The spec signs in and calls the tool with the official client on both.
- Sign-in works without client registration, from a Client ID Metadata Document.
- A CRM session does not work at `/mcp`, and a connector token does not work in the CRM.

**What it leaves out on purpose**

- Sign-ins are in memory. A restart disconnects everyone, and it cannot run on more than one API process.
- No plan gate, admin switch, call log, daily limit, or list of connections to end.
- No password or passkey check on approval.
- A password reset does not end connections yet.
- A signed-out person signs in from another tab and then returns to the approval page.

Do not turn it on in production.

### Trying it with Claude Code

Claude Code can reach `localhost`, so this needs no public address.

1. Add `AI_CONNECTOR_ENABLED=true` to `.env.development`, then start the backend and frontend.
2. Run `claude mcp add --transport http pplcrm http://localhost:3000/mcp`.
3. In Claude Code, open `/mcp`, choose pplcrm and authenticate. Allow it on the page that opens.
4. Ask "Check my pplCRM connection".

For the Claude website, the API and the app both need public https addresses, for example through tunnels, with `API_URL`
and `APP_URL` set to them. The backend logs the app's `clientId` when sign-in starts. Note it: Claude's documentation gives
the document address only for Claude Code.

## Still to verify

- ChatGPT's plan and sign-in requirements. OpenAI's site was unreachable while this was written.
- A sign-in from a real Claude app. The spike was tested with the official MCP client and a stand-in for Claude's document.
- The client ID document that the Claude website presents.
- The MCP Security Considerations page, which was not read for this design.

## Sources

- [MCP specification 2026-07-28](https://github.com/modelcontextprotocol/modelcontextprotocol/tree/main/docs/specification/2026-07-28)
- [Claude connector authentication](https://claude.com/docs/connectors/building/authentication)
- [Claude custom connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
- [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
