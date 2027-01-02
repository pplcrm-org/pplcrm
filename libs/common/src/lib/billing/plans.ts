/**
 * Subscription plans — the single source of truth for tiers, prices and limits.
 *
 * Consumed by:
 *  - backend enforcement  (modules/billing/usage-limits.ts, controller.ts, trpc.router.ts)
 *  - the CRM billing page (experiences/settings/billing)
 *  - the marketing website pricing page + home teaser
 *
 * Pricing model (decision log, 2026-07-14 — supersedes the flat-price 5-column model):
 *  - Three FEATURE tiers (Free / Grassroots / Movement). Which tier you're on is a feature
 *    decision. Within a tier, PRICE scales smoothly by emailable-subscriber bracket instead of
 *    stair-stepping between tiers — the old model jumped a customer 3.4× (Starter $29 →
 *    Representative $99) the moment they crossed one subscriber count. `representative` is
 *    retired. Feature split (revised 2026-07-14): newsletters are table stakes on EVERY plan
 *    including Free; forms, donations, automations, lists (segments), volunteer management
 *    (teams & events) and API access & integrations (added 2026-07-27 — a free workspace with a
 *    scriptable write endpoint is the cheapest way to bulk-load a junk list into shared sending
 *    infrastructure) are the paid step-up (Grassroots and up); the field-ops surface — both
 *    companion apps (canvassing & deliveries), companion volunteer access & monitoring, yard
 *    signs, turf cutting, walk lists & routes, field reports, route optimization — is
 *    the CAMPAIGN ADD-ON (see below). The shared inbox is Movement-only since 2026-12-30, when
 *    Grassroots also went from 5 staff seats to 3: Movement is the plan for a team that works
 *    together, an office included. So it also has 500 address lookups a month, which is what shows an
 *    office the riding of a caller. They are used only when a household is opened (`looksUpEveryAddress`,
 *    2027-01-02), because an import would spend them on addresses nobody looks at. The add-on brings the 10,000 that canvassing needs.
 *  - Campaign add-on (2026-12-30): $99 a month at any list size, on either paid plan. An office or a
 *    small campaign needs field tools only before an election, so they are bought for some months and
 *    then removed, instead of being part of Movement all year. Always billed by the month, for annual
 *    customers too, and a started month is not refunded: otherwise it could be bought for one weekend.
 *    It is a Stripe subscription of its own (modules/billing/campaign-addon.ts). Data collected with it
 *    stays readable after it is removed.
 *  - Staff seats: Movement includes 5 and sells more at $20 a month each; the add-on brings 5 more on
 *    either plan. Grassroots sells no extra seats: the fourth person is a reason to move to Movement.
 *  - Meter the EMAILABLE-SUBSCRIBER count, NOT total contacts. A paid campaign can store its
 *    whole voter / canvassing universe (storage is cheap) and only pays for who it can actually
 *    email. This is the differentiator vs. contact-metered tools. Free stops at 10,000 contacts
 *    (2026-12-30): a large list with no subscribers would otherwise never need a paid plan.
 *    Since 2026-12-30 the meter counts only people SUBSCRIBED in a campaign (not everyone with an
 *    address): a contact nobody can email is free, and the import asks who agreed to get email.
 *  - Stripe never learns about "subscribers" — each purchasable tier has ONE graduated Stripe
 *    price, and the app reports `quantity = 1-based bracket index` (see `bracketIndexForSubscribers`).
 *    All bracket→price/subscriber-cap/email-cap logic lives here, in `plans.ts`, as inspectable
 *    data; Stripe just multiplies quantity by its graduated unit amounts.
 *  - Emails/month = 6× the bracket's subscriber cap on Grassroots and 8× on Movement (lowered
 *    2026-12-30 from 8× and 12×, which cost more to send than the largest brackets paid). A weekly
 *    newsletter uses up to 5× in a month with five sending days, so 6× is the floor for Grassroots:
 *    automation emails count too. Movement has room for extra sends before an election.
 *    Free keeps 2×. Enforced at send time since 2026-07-18 (send-guards.ts monthly allowance),
 *    not just alerted on.
 *  - Monthly send, storage and seat caps protect the real COGS: SendGrid (newsletters),
 *    Postmark (transactional, scales with seats/activity) and Azure Blob (files).
 *  - Companion volunteers carry an auth-SMS cost, and come with the campaign add-on, without a limit on
 *    their number. Staff-side volunteer management — teams & volunteer events — stays Grassroots.
 *  - Enterprise is dropped as a priced column (contact-us footnote only); the `enterprise`
 *    PlanKey stays valid internally for custom/negotiated tenants — `pricing: null` marks it.
 *  - All prices are USD.
 *  - Annual billing (added 2026-07-18): each purchasable tier also has a yearly Stripe price at
 *    exactly 10× the monthly unit amounts — "2 months free" (`ANNUAL_PRICE_MULTIPLIER`). The
 *    graduated ladder is linear in quantity, so 10× holds at every bracket and the whole
 *    quantity-as-bracket-index mechanism carries over unchanged. Display is the monthly
 *    equivalent rounded to the nearest dollar, with the EXACT annual total always alongside
 *    plus a rounding disclaimer ("$24 per month, billed annually as $290") — the checkable
 *    number is the annual total, which is what's actually charged. The website pricing page
 *    defaults to Annual (marketing convention: 2026-07-18); the in-app billing page keeps
 *    Monthly as its default for a first purchase (electoral campaigns end in November — don't
 *    nudge customers into prepay) and starts on the subscribed interval for a subscriber.
 *    Mid-year bracket GROWTH on an annual subscription is
 *    invoiced prorated immediately (see backend subscription-sync.ts); downgrades still defer
 *    to renewal on both intervals. Send/usage caps stay MONTHLY regardless of billing interval.
 *
 * Market calibration (revised 2026-12-30; competitor prices from third-party guides, monthly
 * billing). Grassroots stays below Mailchimp Essentials: $69 vs $75 at 5k, $89 vs $110 at 10k,
 * $239 vs $385 at 50k. Movement costs more than Mailchimp Standard up to 10k ($179 vs $135), which has
 * no shared inbox (Help Scout: $30 a user), and less from 15k up ($399 vs $450 at 50k, $659 vs $800 at
 * 100k). The add-on is priced against Ecanvasser, from $99 for 2,500 contacts and $199 for 20,000. At a bulk rate of about $0.53 per 1,000 emails every bracket covers its full email
 * allowance, on annual billing too.
 *
 * Stripe ops (manual, not code — one graduated recurring price per purchasable tier;
 * `quantity` = the bracket index from `bracketIndexForSubscribers`):
 *  - Grassroots: [{ up_to: 1, unit_amount: 2900 }, { up_to: 7, unit_amount: 2000 }, { up_to: 'inf', unit_amount: 9000 }]
 *    → qty 1 = $29, qty 2–7 add $20/step (→ $149), qty 8–10 add $90/step (→ $419; the
 *    piecewise step change at the 25,000-subscriber boundary — see GRASSROOTS_BRACKETS below).
 *  - Movement: [{ up_to: 1, unit_amount: 8900 }, { up_to: 7, unit_amount: 3000 }, { up_to: 10, unit_amount: 13000 }, { up_to: 'inf', unit_amount: 44000 }]
 *    → qty 1 = $89, qty 2–7 add $30/step (→ $269), qty 8–10 add $130/step (→ $659), qty 11 adds
 *    $440 (→ $1,099) — see MOVEMENT_BRACKETS below.
 *  - Grassroots annual (interval = year): [{ up_to: 1, unit_amount: 29000 }, { up_to: 7, unit_amount: 20000 }, { up_to: 'inf', unit_amount: 90000 }]
 *  - Movement annual (interval = year): [{ up_to: 1, unit_amount: 89000 }, { up_to: 7, unit_amount: 30000 }, { up_to: 10, unit_amount: 130000 }, { up_to: 'inf', unit_amount: 440000 }]
 *  - Campaign add-on: a plain monthly price of $99 (9900), quantity 1, in STRIPE_CAMPAIGN_ADDON_PRICE_ID.
 *    There is no annual one.
 *  - Extra staff seat on Movement: plain per-unit prices of $20 a month (2000) and $200 a year (20000),
 *    in STRIPE_EXTRA_SEAT_PRICE_ID and STRIPE_EXTRA_SEAT_ANNUAL_PRICE_ID. It is a second item on the
 *    plan's subscription, and one subscription needs one interval, hence the pair.
 *    The billing portal must not allow quantity changes or cancelling: the app does both, with its checks.
 *    The amounts of a Stripe price cannot be edited: these need NEW prices, and their IDs in the four
 *    STRIPE_PLAN_*_PRICE_ID variables, in the same release as this file. Until then Checkout charges
 *    the 2026-07-18 amounts. The paragraph below describes how those were set up.
 *    (exactly 10× the monthly unit amounts. Same graduated shape, same quantity semantics,
 *    exclusive tax on the price. Created 2026-07-18 in BOTH modes — test-mode IDs are set in
 *    .env.production, live-mode IDs are in its comments for the launch swap. A default billing
 *    portal configuration with subscription_update enabled (price switches only, proration
 *    always_invoice) exists in test mode so monthly customers can self-switch to annual; the
 *    live-mode portal needs the same configuration at launch alongside the sk_live swap.)
 *
 * Internal plan keys are persisted in `tenants.subscription_plan` and mapped to Stripe
 * price IDs. Display names are intentionally allowed to differ from keys, but here they are
 * kept aligned (`grassroots`→"Grassroots", `movement`→"Movement", …) except the free key,
 * which presents as "Free" (renamed from "Starter" in the 2026-07-14 overhaul —
 * `LEGACY_PLAN_ALIASES` resolves stale `starter` values written before the rename).
 */

export const GB = 1024 * 1024 * 1024;

/** Every plan key that can appear in `tenants.subscription_plan`. */
export type PlanKey = 'free' | 'grassroots' | 'movement' | 'enterprise';

/** Paid plans bought via self-serve Stripe checkout (excludes free and contact-sales enterprise). */
export const PURCHASABLE_PLAN_KEYS = ['grassroots', 'movement'] as const;
export type PurchasablePlanKey = (typeof PURCHASABLE_PLAN_KEYS)[number];

/** Billing intervals a purchasable plan can be bought on. Monthly is the default everywhere;
 * annual is 10× the monthly bracket price — "2 months free". */
export const BILLING_INTERVALS = ['month', 'year'] as const;
export type BillingInterval = (typeof BILLING_INTERVALS)[number];

/** Months a customer doesn't pay for on annual billing — the marketing claim "2 months free". */
export const ANNUAL_MONTHS_FREE = 2;

/**
 * `tenants.subscription_status` values that mean "this workspace has a settled plan".
 *
 * Free counts: `billing.selectFree` writes `active`/`free`, because choosing Free is a real
 * decision and the things that need one (leaving demo mode, verifying a sending identity) must
 * not be reserved for people who pay. The absence of a status — the state every brand-new
 * workspace starts in — is what "no plan chosen yet" means. `past_due` counts because Stripe is still
 * retrying the payment; `unpaid` does not, because Stripe has given up and the workspace is on Free.
 */
export const SETTLED_SUBSCRIPTION_STATUSES = ['active', 'trialing', 'past_due'] as const;

/** True when `tenants.subscription_status` means the workspace has settled on a plan. */
export function hasSettledPlan(subscriptionStatus: string | null | undefined): boolean {
  return (SETTLED_SUBSCRIPTION_STATUSES as readonly string[]).includes(subscriptionStatus ?? '');
}

/** Annual price = monthly bracket price × this. Derived from ANNUAL_MONTHS_FREE so the
 * marketing claim and the multiplier can't drift apart. */
export const ANNUAL_PRICE_MULTIPLIER = 12 - ANNUAL_MONTHS_FREE;

/** One row of a tier's price ladder. `upTo` is the inclusive emailable-subscriber cap; the
 * bracket's position in `TierPricing.brackets` (1-based) is the Stripe `quantity` billed for it. */
export interface PriceBracket {
  /** Emailable-subscriber cap of this bracket (inclusive). */
  readonly upTo: number;
  /** USD/month at this bracket (annual billing charges ×`ANNUAL_PRICE_MULTIPLIER` per year). */
  readonly price: number;
}

/** A purchasable (or free) tier's full price ladder. `null` on `PlanDef.pricing` means the
 * tier has no ladder at all — currently only `enterprise` (custom, negotiated pricing). */
export interface TierPricing {
  /** Ascending by `upTo`. Index + 1 = the Stripe `quantity` for that bracket; the last
   * bracket's `upTo` is the tier's hard subscriber max. */
  readonly brackets: readonly PriceBracket[];
  /** Monthly send cap = this × the current bracket's `upTo` (2 on Free, 6 on Grassroots, 8 on Movement). */
  readonly emailsPerSubscriber: number;
}

export interface PlanDef {
  readonly key: PlanKey;
  /** Customer-facing name (may differ from key). */
  readonly name: string;
  /** Display cadence, e.g. 'per month' / 'forever' / 'contact us'. */
  readonly cadence: string;
  readonly blurb: string;
  /** Bracket price ladder. `null` = enterprise custom pricing (no ladder, no Stripe quantity). */
  readonly pricing: TierPricing | null;
  /** People the workspace can hold (enforced in modules/billing/contact-limit.ts). null = unlimited. */
  readonly contacts: number | null;
  /** File-storage quota in bytes. null = unlimited / custom. */
  readonly storageBytes: number | null;
  /** Included staff seats. null = unlimited. What a workspace has is `staffSeatLimit`. */
  readonly seats: number | null;
  /** Whether more seats can be bought, at `EXTRA_SEAT_MONTHLY_PRICE` each. */
  readonly sellsExtraSeats: boolean;
  /**
   * Google address lookups in one calendar month (UTC), billed to us one by one. The Campaign add-on
   * brings more on top. What a workspace has is `addressLookupsPerMonth`.
   */
  readonly addressLookups: number;
  /**
   * CSV import cap: data rows one uploaded file may contain (enforced by the import job's
   * counting pass before anything is written; the wizard mirrors it client-side). Flat per tier
   * like seats/storage — 5,000 on Free, 100,000 on every paid tier (operator decision
   * 2026-08-04). The 50 MB file-size cap (MAX_IMPORT_FILE_BYTES) is plan-independent.
   *
   * Deliberately NOT surfaced in `features[]` or any apps/website copy
   * (operator decision 2026-08-05): the numbers confuse marketing readers, so the site says
   * only that big lists can be split, while the in-app wizard and the import job's failure
   * message state the workspace's own numeric limit.
   */
  readonly importRowsPerFile: number;
  /** Bought via self-serve Stripe checkout (false for free + enterprise). */
  readonly purchasable: boolean;
  /** Highlighted as the recommended tier. */
  readonly featured: boolean;
  /** Shown as a priced column on pricing surfaces (false = enterprise, footnote-only). */
  readonly displayed: boolean;
  /** Feature bullets shown on the billing cards in the app and the plan cards on the website. */
  readonly features: readonly string[];
}

/**
 * Grassroots ladder (2026-12-30 pricing) — $29 ≤1,000, +$20/bracket through 25,000, then
 * +$90/bracket to the 100,000 tier max (10 brackets). Bracket widths are non-uniform (1k → 2.5k
 * → 5k-wide steps → 25k-wide steps), so the ladder is spelled out literally rather than
 * generated. Price deltas stay Stripe-graduatable: +$20 ×6, then +$90 ×3 (see Stripe ops above).
 */
const GRASSROOTS_BRACKETS: readonly PriceBracket[] = [
  { upTo: 1_000, price: 29 },
  { upTo: 2_500, price: 49 },
  { upTo: 5_000, price: 69 },
  { upTo: 10_000, price: 89 },
  { upTo: 15_000, price: 109 },
  { upTo: 20_000, price: 129 },
  { upTo: 25_000, price: 149 },
  { upTo: 50_000, price: 239 },
  { upTo: 75_000, price: 329 },
  { upTo: 100_000, price: 419 },
];

/**
 * Movement ladder (2026-12-30 pricing) — $89 ≤1,000, +$30/bracket through 25,000, +$130/bracket
 * through 100,000, then +$440 to the 200,000 tier max (11 brackets). Same stops as Grassroots plus a
 * final 200,000 bracket, as wide as all the others together, hence its step. Price deltas stay Stripe-graduatable: +$30 ×6, +$130 ×3, +$440 ×1 (see Stripe ops above).
 */
const MOVEMENT_BRACKETS: readonly PriceBracket[] = [
  { upTo: 1_000, price: 89 },
  { upTo: 2_500, price: 119 },
  { upTo: 5_000, price: 149 },
  { upTo: 10_000, price: 179 },
  { upTo: 15_000, price: 209 },
  { upTo: 20_000, price: 239 },
  { upTo: 25_000, price: 269 },
  { upTo: 50_000, price: 399 },
  { upTo: 75_000, price: 529 },
  { upTo: 100_000, price: 659 },
  { upTo: 200_000, price: 1_099 },
];

export const PLANS: readonly PlanDef[] = [
  {
    key: 'free',
    name: 'Free',
    cadence: 'forever',
    blurb: 'For getting your bearings and running a small list.',
    pricing: { brackets: [{ upTo: 1_000, price: 0 }], emailsPerSubscriber: 2 },
    contacts: 10_000,
    storageBytes: 1 * GB,
    seats: 2,
    sellsExtraSeats: false,
    addressLookups: 0,
    importRowsPerFile: 5_000,
    purchasable: false,
    featured: false,
    displayed: true,
    features: [
      'Up to 10,000 contacts, unlimited households',
      'Demo workspace with sample data',
      'Up to 1,000 email subscribers',
      '2,000 emails / month',
      '2 staff seats · 1 GB storage',
      'People CRM & CSV import/export',
      'Newsletters, templates, scheduling & dynamic content',
      'AI deliverability check on every newsletter',
      'Custom reports & role-based access',
      'Community support',
    ],
  },
  {
    key: 'grassroots',
    name: 'Grassroots',
    cadence: 'per month',
    blurb: 'For a local candidate or small campaign getting to work.',
    pricing: { brackets: GRASSROOTS_BRACKETS, emailsPerSubscriber: 6 },
    contacts: null,
    storageBytes: 10 * GB,
    seats: 3,
    sellsExtraSeats: false,
    addressLookups: 0,
    importRowsPerFile: 100_000,
    purchasable: true,
    featured: false,
    displayed: true,
    features: [
      'Everything in Free, plus:',
      'Unlimited contacts',
      'Scales smoothly from $29/month as your list grows',
      'Save 2 months with annual billing',
      'Up to 100,000 email subscribers · 6× emails/month',
      '3 staff seats · 10 GB storage',
      'Forms & donations',
      'Automations & lists (segments)',
      'API access and integrations',
      'Volunteer management (teams & events)',
      'Email support',
    ],
  },
  {
    key: 'movement',
    name: 'Movement',
    cadence: 'per month',
    blurb: 'For offices and teams that answer email together.',
    pricing: { brackets: MOVEMENT_BRACKETS, emailsPerSubscriber: 8 },
    contacts: null,
    storageBytes: 200 * GB,
    seats: 5,
    sellsExtraSeats: true,
    addressLookups: 500,
    importRowsPerFile: 100_000,
    purchasable: true,
    featured: true,
    displayed: true,
    features: [
      'Everything in Grassroots, plus:',
      'Shared inbox with Gmail & Microsoft mailbox sync',
      'Scales smoothly from $89/month as your list grows',
      'Save 2 months with annual billing',
      'Up to 200,000 email subscribers · 8× emails/month',
      '5 staff seats, then $20/month each · 200 GB storage',
      'Boundary maps of ridings, wards and districts',
      '500 address lookups a month, to place addresses on them',
      'Priority support & onboarding',
    ],
  },
  {
    key: 'enterprise',
    name: 'Enterprise',
    cadence: 'contact us',
    blurb: 'For federations, parties and multi-office operations.',
    pricing: null,
    contacts: null,
    storageBytes: null,
    seats: null,
    sellsExtraSeats: false,
    addressLookups: 10_000,
    importRowsPerFile: 100_000,
    purchasable: false,
    featured: false,
    displayed: false,
    features: [
      'Everything in Movement and the Campaign add-on, plus:',
      'Unlimited subscribers & sends',
      'Multiple linked workspaces',
      'Single sign-on (SSO)',
      'Custom integrations',
      'SLA support & guided onboarding',
    ],
  },
];

/**
 * The field tools of an election, sold on top of either paid plan (see the pricing model above). Data
 * and not a `PlanDef`: it has no list size, no interval and no limits of its own beyond these.
 */
export const CAMPAIGN_ADDON = {
  name: 'Campaign add-on',
  /** USD a month, whatever the plan, its interval and the size of the list. */
  monthlyPrice: 99,
  /** Staff seats it adds to the plan's. */
  seats: 5,
  /** Google address lookups it adds to the plan's, in one calendar month (UTC). */
  addressLookups: 10_000,
  features: [
    'Door-to-door canvassing',
    'Yard signs and deliveries',
    'App for unlimited volunteers',
    'Boundary maps of ridings, wards and districts',
    '10,000 address lookups a month',
    '5 more staff seats',
  ],
} as const;

/**
 * A workspace's own domain (`www.example.org`) for its public pages, in place of `<slug>.pplforms.com`.
 * Sold on top of either paid plan, on the plan's billing interval. The yearly price follows
 * `ANNUAL_PRICE_MULTIPLIER`, as the plans do.
 *
 * Stripe ops: two plain recurring prices, quantity 1, in STRIPE_CUSTOM_DOMAIN_PRICE_ID ($10 a month,
 * 1000) and STRIPE_CUSTOM_DOMAIN_ANNUAL_PRICE_ID ($100 a year, 10000).
 */
export const CUSTOM_DOMAIN_ADDON = {
  name: 'Custom domain',
  /** USD a month on monthly billing. */
  monthlyPrice: 10,
  /** Domains a workspace can connect. */
  domains: 1,
} as const;

/** What the Custom domain add-on costs on an interval: '$10 a month' or '$100 a year'. */
export function customDomainPriceLabel(interval: BillingInterval): string {
  const monthly = CUSTOM_DOMAIN_ADDON.monthlyPrice;
  return interval === 'year' ? `${usdLabel(monthly * ANNUAL_PRICE_MULTIPLIER)} a year` : `${usdLabel(monthly)} a month`;
}

/**
 * Whether the stored `tenants.domain_addon_status` means that the workspace has the Custom domain
 * add-on. It keeps it while Stripe retries a failed payment, as it keeps its plan.
 */
export function customDomainAddonIsOn(status: string | null | undefined): boolean {
  return hasSettledPlan(status);
}

/** USD a month for each staff seat beyond the included ones, on a plan with `sellsExtraSeats`. */
export const EXTRA_SEAT_MONTHLY_PRICE = 20;

/** What one extra seat costs on an interval, e.g. '$20 a month' or '$200 a year'. */
export function extraSeatPriceLabel(count: number, interval: BillingInterval): string {
  const monthly = count * EXTRA_SEAT_MONTHLY_PRICE;
  return interval === 'year' ? `${usdLabel(monthly * ANNUAL_PRICE_MULTIPLIER)} a year` : `${usdLabel(monthly)} a month`;
}

export const PLANS_BY_KEY: Record<PlanKey, PlanDef> = PLANS.reduce(
  (acc, plan) => {
    acc[plan.key] = plan;
    return acc;
  },
  {} as Record<PlanKey, PlanDef>,
);

/** Stale plan values that must still resolve after the 2026-07-14 tier rename/retirement:
 * `representative` (retired, features split into grassroots/movement — nearest fit is
 * movement) and `starter` (renamed to `free`). Resolved case-insensitively by `getPlanDef`. */
export const LEGACY_PLAN_ALIASES: Readonly<Record<string, PlanKey>> = {
  representative: 'movement',
  starter: 'free',
};

/** Resolve a (possibly mixed-case, possibly legacy) stored plan value to its definition. */
export function getPlanDef(planName: string | null | undefined): PlanDef | undefined {
  if (!planName) return undefined;
  const key = planName.toLowerCase();
  const resolvedKey = LEGACY_PLAN_ALIASES[key] ?? key;
  return (PLANS_BY_KEY as Record<string, PlanDef | undefined>)[resolvedKey];
}

/** Customer-facing display name for a stored plan value (falls back to the raw value). */
export function planDisplayName(planName: string | null | undefined): string {
  return getPlanDef(planName)?.name ?? (planName ? planName : 'Free');
}

/**
 * 1-based Stripe quantity for an emailable-subscriber count on the given plan, or `null` when
 * the count exceeds the tier's max bracket (caller should treat this as "outgrown the tier").
 * A count of 0 still bills quantity 1 (every purchasable plan has a non-zero minimum charge).
 * Plans with no pricing ladder (enterprise) always return `null` — quantity is meaningless there.
 */
export function bracketIndexForSubscribers(key: PlanKey, count: number): number | null {
  const pricing = PLANS_BY_KEY[key].pricing;
  if (!pricing) return null;
  const normalizedCount = Math.max(count, 0);
  const index = pricing.brackets.findIndex((bracket) => normalizedCount <= bracket.upTo);
  return index === -1 ? null : index + 1;
}

/** The highest valid Stripe quantity (= number of brackets) for a plan. `Infinity` for plans
 * with no pricing ladder (enterprise — no quantity ceiling applies). */
export function maxQuantity(key: PlanKey): number {
  const pricing = PLANS_BY_KEY[key].pricing;
  return pricing ? pricing.brackets.length : Infinity;
}

/** The price bracket for a given Stripe quantity, clamping `qty` into the valid `[1, maxQuantity]`
 * range. Throws only if called against a plan with no pricing ladder (enterprise) — callers
 * should guard with `PLANS_BY_KEY[key].pricing !== null` first; purchasable/free plans always
 * have at least one bracket. */
export function bracketForQuantity(key: PlanKey, qty: number): PriceBracket {
  const pricing = PLANS_BY_KEY[key].pricing;
  if (!pricing) {
    throw new Error(`plan "${key}" has no pricing ladder (enterprise is custom-priced)`);
  }
  const max = pricing.brackets.length;
  const clampedIndex = Math.min(Math.max(qty, 1), max) - 1;
  const bracket = pricing.brackets[clampedIndex];
  if (!bracket) {
    // Unreachable: clampedIndex is always within [0, brackets.length - 1] above.
    throw new Error(`unreachable: no bracket at index ${clampedIndex} for plan "${key}"`);
  }
  return bracket;
}

/** Emailable-subscriber cap for a Stripe quantity on a plan. */
export function subscriberCapForQuantity(key: PlanKey, qty: number): number {
  return bracketForQuantity(key, qty).upTo;
}

/** Monthly email-send cap for a Stripe quantity on a plan (= subscriber cap × the plan's
 * `emailsPerSubscriber` multiplier). */
export function emailCapForQuantity(key: PlanKey, qty: number): number {
  const pricing = PLANS_BY_KEY[key].pricing;
  const multiplier = pricing?.emailsPerSubscriber ?? 0;
  return subscriberCapForQuantity(key, qty) * multiplier;
}

/** USD/month price for a Stripe quantity on a plan. */
export function priceForQuantity(key: PlanKey, qty: number): number {
  return bracketForQuantity(key, qty).price;
}

/** USD/year price for a Stripe quantity on a plan — exactly `ANNUAL_PRICE_MULTIPLIER`× the
 * monthly bracket price ("2 months free"). */
export function annualPriceForQuantity(key: PlanKey, qty: number): number {
  return priceForQuantity(key, qty) * ANNUAL_PRICE_MULTIPLIER;
}

/** Monthly-equivalent of an annual USD total, rounded to the nearest whole dollar (290 → 24).
 * The customer-facing framing for annual prices: "$24 per month, billed annually as $290" —
 * surfaces that show it must keep the exact annual total alongside and carry the rounding
 * disclaimer, since equivalent × 12 ≠ the billed total. */
export function monthlyEquivalentUsd(annualUsd: number): number {
  return Math.round(annualUsd / 12);
}

/** "$29" for whole dollars; tolerates cent amounts defensively ("$24.17"). */
function usdLabel(amount: number): string {
  return Number.isInteger(amount) ? `$${amount.toLocaleString('en-US')}` : `$${amount.toFixed(2)}`;
}

/** Cadence line for surfaces with a monthly/annual toggle. Non-purchasable plans keep their
 * static cadence ('forever' / 'contact us'); paid plans read 'per month' or
 * 'per month, billed annually'. */
export function cadenceLabel(plan: PlanDef, interval: BillingInterval): string {
  if (!plan.purchasable) return plan.cadence;
  return interval === 'year' ? 'per month, billed annually' : plan.cadence;
}

/** Short "starting at" label for a plan card, e.g. '$0' (free), 'From $29' (grassroots),
 * 'From $89' (movement), 'Custom' (enterprise). With `interval: 'year'`, paid plans show the
 * rounded monthly-equivalent of the annual price, e.g. 'From $24'. */
export function startingPriceLabel(plan: PlanDef, interval: BillingInterval = 'month'): string {
  const usd = startingPriceUsd(plan, interval);
  if (usd === null) return 'Custom';
  return usd === 0 ? '$0' : `From ${usdLabel(usd)}`;
}

/** Numeric USD "starting at" price for a plan (0 = free, `null` = enterprise/custom, no ladder).
 * The numeric sibling of `startingPriceLabel`, for surfaces that convert prices to another
 * display currency (the marketing site's home teaser). With `interval: 'year'`, returns the
 * rounded monthly-equivalent of the annual price. */
export function startingPriceUsd(plan: PlanDef, interval: BillingInterval = 'month'): number | null {
  if (!plan.pricing) return null;
  const first = plan.pricing.brackets[0];
  if (!first) {
    // Unreachable: every non-null TierPricing in PLANS has at least one bracket.
    throw new Error(`unreachable: plan "${plan.key}" pricing has no brackets`);
  }
  if (interval === 'year') return monthlyEquivalentUsd(first.price * ANNUAL_PRICE_MULTIPLIER);
  return first.price;
}

/** Live price label for a plan at a given emailable-subscriber count, e.g. '$69' (in-ladder),
 * 'Contact us' (past the tier's max bracket), 'Custom' (enterprise, no ladder). With
 * `interval: 'year'`, the label is the rounded monthly-equivalent of the annual price ('$58').
 * Used by the website pricing slider and the frontend billing upgrade cards. */
export function priceLabelAt(plan: PlanDef, subscribers: number, interval: BillingInterval = 'month'): string {
  if (!plan.pricing) return 'Custom';
  const index = bracketIndexForSubscribers(plan.key, subscribers);
  if (index === null) return 'Contact us';
  const monthly = priceForQuantity(plan.key, index);
  if (interval === 'year') {
    return usdLabel(monthlyEquivalentUsd(monthly * ANNUAL_PRICE_MULTIPLIER));
  }
  return usdLabel(monthly);
}

/** Capability ordering of the tiers — used by `planAllowsFeature` for min-plan gating. */
const PLAN_RANK: Record<PlanKey, number> = { free: 0, grassroots: 1, movement: 2, enterprise: 3 };

/**
 * Server-enforced feature gates. The backend's plan-gate middleware
 * (apps/backend modules/billing/plan-gate.ts) blocks mutations in a gated module for tenants
 * below the feature's minimum plan.
 */
export const GATED_FEATURES = {
  forms: { minPlan: 'grassroots', label: 'Forms' },
  // The shared inbox (Gmail / Microsoft mailbox sync). Paid-only since 2026-08-01: a synced
  // team inbox is a complete standalone product (Front's entry plan is $25/seat/month with no
  // free tier), its storage and sync cost grow without bound, and a workspace that only wants
  // an inbox never meets the levers that meter everything else (subscribers, sends) — so on
  // Free it was a permanent freeload. Unlike other gated features, ACCESS is blocked too, not
  // just mutations (operator decision 2026-08-01); the demo workspace's seeded inbox is exempt.
  // Movement-only since 2026-12-30: casework runs through it, so it is what brings a constituency
  // office to Movement. Synced mail is purged 30 days after a downgrade to any plan without the
  // inbox, Grassroots included (billing/inbox-purge).
  inbox: { minPlan: 'movement', label: 'Shared inbox (mailbox sync)' },
  // API access covers every keyed surface (Zapier, server-side form/RSVP/signup submits) AND
  // key issuance. Paid-only since 2026-07-27: a free workspace with a scriptable write endpoint
  // is the cheapest way to bulk-load a junk list into shared sending infrastructure, and the
  // per-tenant keyed rate limit is deliberately generous for real integrations.
  api: { minPlan: 'grassroots', label: 'API access & integrations' },
  donations: { minPlan: 'grassroots', label: 'Donations' },
  automations: { minPlan: 'grassroots', label: 'Automations' },
  lists: { minPlan: 'grassroots', label: 'Lists (segments)' },
  volunteers: { minPlan: 'grassroots', label: 'Volunteer management (teams, shifts and events)' },
  // Sold as the Campaign add-on, on any paid plan.
  canvassing: { minPlan: 'grassroots', label: 'Canvassing', campaignAddon: true },
  deliveries: { minPlan: 'grassroots', label: 'Deliveries', campaignAddon: true },
  companions: { minPlan: 'grassroots', label: 'Companion volunteer access', campaignAddon: true },
  // Adding, uploading, drawing and changing maps of ridings, wards and districts, and finding the areas of an
  // address in them. The same workspaces as address lookups (`workspaceAllowsGeocoding`), because an
  // address needs a position first (owner decision 2026-12-31). Looking at a map, checking it and deleting
  // it stays open to every plan, and so do area names that a CSV file brings.
  boundaryMaps: { minPlan: 'movement', label: 'Boundary maps', orCampaignAddon: true },
} as const satisfies Record<
  string,
  { minPlan: PlanKey; label: string; campaignAddon?: true; /** Comes with the add-on too. */ orCampaignAddon?: true }
>;

export type GatedFeature = keyof typeof GATED_FEATURES;

/** The gated features the plan alone does not decide. */
export type CampaignAddonFeature = 'canvassing' | 'deliveries' | 'companions';
/** The gated features that come with their plan and with the Campaign add-on. */
export type PlanOrAddonFeature = 'boundaryMaps';
/** The gated features the plan alone decides. */
export type PlanFeature = Exclude<GatedFeature, CampaignAddonFeature | PlanOrAddonFeature>;

export function isCampaignAddonFeature(feature: GatedFeature): feature is CampaignAddonFeature {
  return 'campaignAddon' in GATED_FEATURES[feature];
}

export function isPlanOrAddonFeature(feature: GatedFeature): feature is PlanOrAddonFeature {
  return 'orCampaignAddon' in GATED_FEATURES[feature];
}

/**
 * Days between a downgrade to a plan without the shared inbox and the permanent deletion of the workspace's synced
 * shared-inbox mail. Access is cut off at downgrade time (GATED_FEATURES.inbox above); this is
 * only the destruction delay. Upgrading within the window cancels the deletion and restores the
 * inbox intact; after it, the mail is unrecoverable even on re-upgrade, because a fresh mailbox
 * connection only backfills the initial-sync window. Stated in the in-app inbox lock panel, the
 * cancellation email and the Help Center — keep those in sync if this changes.
 */
export const INBOX_PURGE_DELAY_DAYS = 30;

/** Whether a (possibly legacy/mixed-case) stored plan value includes a feature that the plan alone decides. */
export function planAllowsFeature(planName: string | null | undefined, feature: PlanFeature): boolean {
  return planReaches(planName, GATED_FEATURES[feature].minPlan);
}

function planReaches(planName: string | null | undefined, minPlan: PlanKey): boolean {
  const plan = getPlanDef(planName) ?? PLANS_BY_KEY.free;
  return PLAN_RANK[plan.key] >= PLAN_RANK[minPlan];
}

/**
 * The tier a workspace GATES as while its seeded demo data is in place (2026-08-10 operator
 * decision): the demo exists so a new signup can try every part of the product, so feature
 * gating treats a demo workspace as the top self-serve tier. Billing state
 * (`tenants.subscription_plan`) is untouched and takes over again the moment the demo data is
 * removed. This is safe only because everything outward-facing is blocked during the demo by
 * separate, unconditional checks: sending newsletters, inviting teammates, mailbox connect and
 * Stripe Connect (backend demo-guard), audience-facing transactional mail (transactional send
 * guard), and drip-automation processing (the drip worker defers demo workspaces).
 */
export const DEMO_MODE_EFFECTIVE_PLAN: PlanKey = 'movement';

/**
 * The plan key to use for FEATURE GATING: `DEMO_MODE_EFFECTIVE_PLAN` while the workspace is in
 * demo mode (`tenants.demo_mode_at` set), otherwise the stored plan (unknown/absent fails
 * closed to free). Use it with `planAllowsFeature` and `planAllowsCompanyLookup`; never for billing display or usage caps — the import row limit and
 * the subscriber/send caps deliberately stay on the stored plan.
 */
export function effectivePlanKey(
  planName: string | null | undefined,
  demoModeAt: Date | string | null | undefined,
): PlanKey {
  if (demoModeAt != null) return DEMO_MODE_EFFECTIVE_PLAN;
  return (getPlanDef(planName) ?? PLANS_BY_KEY.free).key;
}

/**
 * Features the demo elevation must NOT unlock, each with the reason on record:
 *
 * - `api`: the scriptable write surface. The demo promise is "try everything, nothing reaches a
 *   real person" — but data loaded through a key is not demo data: it survives the demo exit,
 *   so an unpaid workspace could bulk-load a purchased list through the Zapier/person-upsert
 *   endpoints during the demo and then drop to Free with the list intact. That is exactly the
 *   abuse the paid gate on this feature exists to prevent (see its note in GATED_FEATURES above).
 */
export const DEMO_EXCLUDED_FEATURES: ReadonlySet<GatedFeature> = new Set<GatedFeature>(['api']);

/**
 * `effectivePlanKey`, except that features in `DEMO_EXCLUDED_FEATURES` always gate on the
 * stored plan. Use this — not `effectivePlanKey` — whenever the feature being gated is known.
 */
export function effectivePlanKeyForFeature(
  planName: string | null | undefined,
  demoModeAt: Date | string | null | undefined,
  feature: GatedFeature,
): PlanKey {
  if (DEMO_EXCLUDED_FEATURES.has(feature)) return (getPlanDef(planName) ?? PLANS_BY_KEY.free).key;
  return effectivePlanKey(planName, demoModeAt);
}

/** What decides which features a workspace has. */
export interface WorkspaceAccess {
  readonly plan: string | null | undefined;
  readonly demoModeAt: Date | string | null | undefined;
  /** Whether the workspace has the Campaign add-on now (`campaignAddonIsOn`). */
  readonly campaignAddon: boolean | undefined;
}

/**
 * Whether the stored `tenants.campaign_addon_status` means that the workspace has the add-on. It keeps
 * it while Stripe retries a failed payment, as it keeps its plan.
 */
export function campaignAddonIsOn(status: string | null | undefined): boolean {
  return hasSettledPlan(status);
}

/**
 * Whether the workspace has the field tools: it bought the add-on on a paid plan, is on Enterprise,
 * which includes it, or still has its demo data, which shows everything.
 */
export function hasCampaignTools({ plan, demoModeAt, campaignAddon }: WorkspaceAccess): boolean {
  if (demoModeAt != null) return true;
  const { key, purchasable } = getPlanDef(plan) ?? PLANS_BY_KEY.free;
  return key === 'enterprise' || (purchasable && campaignAddon === true);
}

/** Whether the workspace has a gated feature. Use it wherever a feature is allowed or refused. */
export function workspaceAllowsFeature(access: WorkspaceAccess, feature: GatedFeature): boolean {
  if (isCampaignAddonFeature(feature)) return hasCampaignTools(access);
  if (isPlanOrAddonFeature(feature)) {
    return (
      planReaches(effectivePlanKey(access.plan, access.demoModeAt), GATED_FEATURES[feature].minPlan) ||
      hasCampaignTools(access)
    );
  }
  return planAllowsFeature(effectivePlanKeyForFeature(access.plan, access.demoModeAt, feature), feature);
}

/** How many staff seats a workspace may use: the plan's, the add-on's and the bought ones. null = no limit. */
export function staffSeatLimit(
  planName: string | null | undefined,
  options: { campaignAddon: boolean; extraSeats: number },
): number | null {
  const plan = getPlanDef(planName) ?? PLANS_BY_KEY.free;
  if (plan.seats === null) return null;
  const addonSeats = plan.purchasable && options.campaignAddon ? CAMPAIGN_ADDON.seats : 0;
  return plan.seats + addonSeats + (plan.sellsExtraSeats ? options.extraSeats : 0);
}

/**
 * How many paid (Google) address lookups a workspace may make in one calendar month (UTC): the plan's
 * and the add-on's. Enforced in lib/gis/geocode-limits.ts. Without this limit every import would be
 * billed to us. Mock/test lookups are free and are not counted.
 */
export function addressLookupsPerMonth(access: WorkspaceAccess): number {
  const plan = PLANS_BY_KEY[effectivePlanKey(access.plan, access.demoModeAt)];
  const hasAddon = hasCampaignTools(access) && plan.purchasable;
  return plan.addressLookups + (hasAddon ? CAMPAIGN_ADDON.addressLookups : 0);
}

/** Whether paid (Google) address lookups may be made for a workspace at all. */
export function workspaceAllowsGeocoding(access: WorkspaceAccess): boolean {
  return addressLookupsPerMonth(access) > 0;
}

/**
 * Whether every new address is looked up by itself, in the background. Canvassing and deliveries need
 * that, so it comes with the campaign tools. Movement alone has too few lookups for a whole list: there
 * an address is looked up when somebody opens its household, and imports use none.
 */
export function looksUpEveryAddress(access: WorkspaceAccess): boolean {
  return workspaceAllowsGeocoding(access) && hasCampaignTools(access);
}

/**
 * Minimum plan for looking companies up on Google Places, which is billed per request. Kept OUT of
 * `GATED_FEATURES` deliberately: it is a backend cost control on one action, not a gate on the companies module. Adding, editing and importing
 * companies stays open to every plan. Stated in the Help Center's Companies article.
 */
export const COMPANY_LOOKUP_MIN_PLAN: PlanKey = 'movement';

/** Whether a plan value may incur paid Google Places company lookups. See `COMPANY_LOOKUP_MIN_PLAN`. */
export function planAllowsCompanyLookup(planName: string | null | undefined): boolean {
  const plan = getPlanDef(planName) ?? PLANS_BY_KEY.free;
  return PLAN_RANK[plan.key] >= PLAN_RANK[COMPANY_LOOKUP_MIN_PLAN];
}

/**
 * CSV import cap (data rows per uploaded file) for a stored — possibly legacy/mixed-case —
 * plan value. Unknown/absent plans fail closed to Free's cap, matching `planAllowsFeature`.
 * The backend import job enforces this in its counting pass; the wizard mirrors it client-side.
 */
export function importRowLimitFor(planName: string | null | undefined): number {
  const plan = getPlanDef(planName) ?? PLANS_BY_KEY.free;
  return plan.importRowsPerFile;
}

/** How many people a stored plan value includes, or null for no limit. Unknown/absent plans get Free's. */
export function contactLimitFor(planName: string | null | undefined): number | null {
  return (getPlanDef(planName) ?? PLANS_BY_KEY.free).contacts;
}

/**
 * Minimum plan for choosing where a workspace's data is stored (see ../data-residency.ts).
 *
 * Kept OUT of `GATED_FEATURES` for the same reason as `COMPANY_LOOKUP_MIN_PLAN`: that registry gates
 * tRPC MODULES through `planFeatureGate`, and residency is not a module — there is no procedure
 * to refuse. It is a provisioning attribute chosen once, at signup, before any plan has been
 * selected. Signup therefore records the answer from anyone and TELLS them it needs Movement;
 * it does not refuse the choice at a point where nobody could have paid yet.
 *
 * The signup form states this rule to every user, and the pricing page has to agree with it.
 */
export const DATA_RESIDENCY_MIN_PLAN: PlanKey = 'movement';

/** Whether a stored plan value includes choosing a data region — Movement and up. */
export function planAllowsDataResidency(planName: string | null | undefined): boolean {
  const plan = getPlanDef(planName) ?? PLANS_BY_KEY.free;
  return PLAN_RANK[plan.key] >= PLAN_RANK[DATA_RESIDENCY_MIN_PLAN];
}
