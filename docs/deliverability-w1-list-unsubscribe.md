# W1 — RFC 8058 one-click unsubscribe

Status: **implemented for newsletters and automation emails. Not yet checked with a real email** (see
"Check before launch").

## Why this matters

Gmail and Yahoo (since Feb 2024) and Microsoft (since May 2025) require bulk senders to include
`List-Unsubscribe` (mailto and/or https) **and** `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
headers.

On a shared sending domain all tenants count as one sender, so pplCRM crosses the threshold of 5,000
emails a day as a platform even when no single tenant does.

## What an unsubscribe does

It applies to the whole organization (owner decision 2026-12-24): no more newsletters or automation emails
from any campaign of the tenant, including campaigns created later. The contact stays, and only the person can
subscribe again. This replaced the earlier rule, in which a newsletter unsubscribe ended one campaign's
subscription. The `pplcrm-campaigns` skill describes what is stored and which queries must check it.

## The link

Every email has one address, `/api/unsubscribe/<token>`, signed and different for each recipient. It is used in
three places:

- the `List-Unsubscribe` header;
- the footer that the server adds;
- the `{UnsubscribeUrl}` merge field, when the sender puts it in the text.

The route (`modules/newsletters/routes/unsubscribe.route.ts`) satisfies RFC 8058. GET only shows a confirmation
page, because mail scanners open links. POST stores the opt-out. The route has its own form parser because a
one-click request arrives as `application/x-www-form-urlencoded`.

**The headers belong to each recipient, not to the message.** A request holds up to 1,000 recipients. A
message-level header would give all of them the first person's token.

**The footer link is a substitution.** The footer contains `{UnsubscribeUrl}`, and each recipient's
personalization holds the value.

**Click tracking is off for these links.** They are written as `<a clicktracking=off href="…">`, which is how
SendGrid documents it: without quotes, and before `href`. Otherwise SendGrid would replace the address and an
unsubscribe would count as a click.

| Token field    | Meaning                                                                          |
| -------------- | -------------------------------------------------------------------------------- |
| `newsletterId` | The newsletter whose report counts the unsubscribe. Absent in automation emails. |
| `campaignId`   | Only in older newsletter links. Ignored: they now stop every campaign too.       |

A test email contains `/api/unsubscribe/test`, which opens a page saying that the link works.

## SendGrid's own unsubscribe link is off

Every send, including tests, has `tracking_settings.subscription_tracking: { "enable": false }`. SendGrid keeps its
list for a whole account or subuser. All paid tenants use one account and all free tenants one subuser
(`SENDGRID_FREE_TIER_SUBUSER`), so its link could stop the email of unrelated organizations without pplCRM knowing.

Two things follow:

- SendGrid sends no `unsubscribe` events for new emails. The route stores a `newsletter_events` row itself, once
  for each person and newsletter, and recalculates the report (`countNewsletterUnsubscribe`).
- The webhook still handles `unsubscribe` and `group_unsubscribe`, for emails sent earlier. They store the same
  organization-wide opt-out.

## Check before launch

1. In SendGrid, open the global unsubscribe list of the main account and of the free-tier subuser. SendGrid keeps
   blocking the addresses on them, and pplCRM neither reads nor changes those lists.
2. Send a real newsletter (not a test) to a Gmail address you control, once from a tenant on the free-tier
   subuser and once from a paid tenant.
3. In Gmail choose ⋮ → **Show original**. There should be exactly one `List-Unsubscribe` header, with a pplCRM
   address, and the footer link should have the same address.

| Send path                                   | One header, ours | Footer has the same link | Checked on |
| ------------------------------------------- | ---------------- | ------------------------ | ---------- |
| Platform key + `SENDGRID_FREE_TIER_SUBUSER` | ☐                | ☐                        | —          |
| Paid tenant, main account                   | ☐                | ☐                        | —          |

## Website claim

The marketing site deliberately does not claim one-click unsubscribe today (see `pplcrm-website-claims` → known
intentional gaps). Once the check above is done, that can become a real claim.
