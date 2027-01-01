import type { StripeConnectCountry } from '../../../../../../libs/common/src/lib/schemas/donations.schema';
import { sql } from 'kysely';
import { env } from '../../../env';
import { stripeDisconnectBlockedMessage } from '@common';
import { PreconditionFailedError } from '../../errors/app-errors';
import { getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { runAcrossTenants } from '../../lib/tenant-context';
import { logger } from '../../logger';
import { assertNotDemoMode } from '../../lib/demo-guard';
import { SettingsRepo } from '../settings/repositories/settings.repo';

/** Settings keys for the tenant's Stripe Connect state. Written ONLY by this module (backend),
 * never by the generic frontend settings save — the frontend has no secret to enter anymore. */
export const STRIPE_ACCOUNT_ID_KEY = 'donations.stripe_account_id';
export const STRIPE_ACCOUNT_STATUS_KEY = 'donations.stripe_account_status';
/**
 * Every account the workspace connected and later disconnected (a JSON array of account ids).
 * Stripe keeps sending refunds and chargebacks for gifts made through such an account, and the
 * webhook route needs this record to know which workspace those gifts belong to. Written only by
 * `disconnect`; server-managed like the two keys above.
 */
export const STRIPE_PREVIOUS_ACCOUNT_IDS_KEY = 'donations.stripe_previous_account_ids';

export interface StripeConnectStatus {
  connected: boolean;
  accountId: string | null;
  detailsSubmitted: boolean;
  chargesEnabled: boolean;
  requirementsDue: string[];
  /** Monthly gifts Stripe can still charge. While there are any, Stripe cannot be disconnected. */
  chargeableMonthlyGifts: number;
  isMockMode: boolean;
}

interface CachedAccountStatus {
  detailsSubmitted: boolean;
  chargesEnabled: boolean;
}

const settingsRepo = new SettingsRepo();

const NOT_CONNECTED_MESSAGE =
  'Connect your Stripe account under Workspace → Donations before accepting card donations.';

/** Settings values may come back as a raw JSON string or already parsed (jsonb), same as the
 * billing settings reads — normalize both. */
function parseSettingValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

async function readSetting(tenantId: string, key: string): Promise<unknown> {
  const row = await settingsRepo.getByKey({ tenant_id: tenantId, key });
  return parseSettingValue(row?.value);
}

function asCachedStatus(value: unknown): CachedAccountStatus {
  if (value && typeof value === 'object') {
    const v = value as Record<string, unknown>;
    return {
      detailsSubmitted: v['detailsSubmitted'] === true,
      chargesEnabled: v['chargesEnabled'] === true,
    };
  }
  return { detailsSubmitted: false, chargesEnabled: false };
}

/** The tenant's connected account id, or undefined when Stripe isn't connected. */
export async function getConnectedAccountId(tenantId: string): Promise<string | undefined> {
  const value = await readSetting(tenantId, STRIPE_ACCOUNT_ID_KEY);
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Every Stripe account the workspace has had: those it disconnected, then the current one. */
export async function getStripeAccountIds(tenantId: string): Promise<Array<{ id: string; current: boolean }>> {
  const current = await getConnectedAccountId(tenantId);
  const previous = asAccountIdList(await readSetting(tenantId, STRIPE_PREVIOUS_ACCOUNT_IDS_KEY));
  return [
    ...previous.filter((id) => id !== current).map((id) => ({ id, current: false })),
    ...(current ? [{ id: current, current: true }] : []),
  ].filter(({ id }) => !id.startsWith('acct_mock_'));
}

/** Fast checkout-path gate: cached status only, no Stripe round-trip. Mock mode always passes so
 * local dev works without keys. */
export async function getCachedConnectState(
  tenantId: string,
): Promise<{ accountId: string | undefined; chargesEnabled: boolean }> {
  if (isMockMode) {
    return { accountId: undefined, chargesEnabled: true };
  }
  const accountId = await getConnectedAccountId(tenantId);
  if (!accountId) {
    return { accountId: undefined, chargesEnabled: false };
  }
  const cached = asCachedStatus(await readSetting(tenantId, STRIPE_ACCOUNT_STATUS_KEY));
  return { accountId, chargesEnabled: cached.chargesEnabled };
}

/** Throws the fail-closed "connect Stripe first" error unless the tenant has a connected account
 * with charges enabled (or we're in platform mock mode). Returns the account id for `{stripeAccount}`
 * request options (undefined only in mock mode). */
export async function assertStripeConnectReady(tenantId: string): Promise<string | undefined> {
  const state = await getCachedConnectState(tenantId);
  if (isMockMode) return undefined;
  if (!state.accountId || !state.chargesEnabled) {
    throw new PreconditionFailedError(NOT_CONNECTED_MESSAGE);
  }
  return state.accountId;
}

export async function updateCachedAccountStatus(
  tenantId: string,
  userId: string,
  status: CachedAccountStatus,
): Promise<void> {
  await settingsRepo.upsertMany({
    tenant_id: tenantId,
    user_id: userId,
    entries: [{ key: STRIPE_ACCOUNT_STATUS_KEY, value: status }],
  });
}

/**
 * Store the state of an account Stripe reported a change for. The account is read from Stripe, because
 * events can arrive in any order and an older one describes a state that has passed. An account the
 * workspace is no longer connected to is ignored: its events still arrive (see
 * resolveStripeAccountTenant), and they say nothing about the current one.
 */
export async function refreshAccountStatusAfterChange(
  tenantId: string,
  userId: string,
  accountId: string,
): Promise<void> {
  if ((await getConnectedAccountId(tenantId)) !== accountId) {
    logger.info({ tenantId, accountId }, '[StripeConnect] Ignoring a change to an account that is not connected now');
    return;
  }
  const account = await getStripe().accounts.retrieve(accountId);
  await updateCachedAccountStatus(tenantId, userId, {
    detailsSubmitted: account.details_submitted === true,
    chargesEnabled: account.charges_enabled === true,
  });
}

/** Live status for the settings page: retrieves the account from Stripe and refreshes the cache;
 * falls back to the cache if the retrieve fails. */
export async function getConnectStatus(tenantId: string, userId: string): Promise<StripeConnectStatus> {
  const chargeableMonthlyGifts = await countChargeableMonthlyGifts(tenantId);
  if (isMockMode) {
    return {
      connected: true,
      accountId: 'acct_mock_platform',
      detailsSubmitted: true,
      chargesEnabled: true,
      requirementsDue: [],
      chargeableMonthlyGifts,
      isMockMode: true,
    };
  }

  const accountId = await getConnectedAccountId(tenantId);
  if (!accountId) {
    return {
      connected: false,
      accountId: null,
      detailsSubmitted: false,
      chargesEnabled: false,
      requirementsDue: [],
      chargeableMonthlyGifts,
      isMockMode: false,
    };
  }

  try {
    const account = await getStripe().accounts.retrieve(accountId);
    const status: CachedAccountStatus = {
      detailsSubmitted: account.details_submitted === true,
      chargesEnabled: account.charges_enabled === true,
    };
    await updateCachedAccountStatus(tenantId, userId, status);
    return {
      connected: true,
      accountId,
      detailsSubmitted: status.detailsSubmitted,
      chargesEnabled: status.chargesEnabled,
      requirementsDue: account.requirements?.currently_due ?? [],
      chargeableMonthlyGifts,
      isMockMode: false,
    };
  } catch (err) {
    logger.error({ err }, `[StripeConnect] accounts.retrieve failed for tenant ${tenantId} — using cached status`);
    const cached = asCachedStatus(await readSetting(tenantId, STRIPE_ACCOUNT_STATUS_KEY));
    return {
      connected: true,
      accountId,
      detailsSubmitted: cached.detailsSubmitted,
      chargesEnabled: cached.chargesEnabled,
      requirementsDue: [],
      chargeableMonthlyGifts,
      isMockMode: false,
    };
  }
}

/**
 * Create the connected account on first call and return a Stripe-hosted onboarding URL.
 *
 * Account shape (verified against stripe-node v22 typings + current Connect docs): the legacy
 * `type: 'express'` param is deprecated — controller properties express the decided configuration:
 * Express dashboard UX, Stripe owns loss liability, and the campaign pays Stripe's processing fees
 * directly (`fees.payer: 'account'`), which keeps the platform's application fee (env
 * DONATIONS_PLATFORM_FEE_PERCENT) as clean margin.
 *
 * Gifts are direct charges and use only `card_payments`, but Stripe refuses that capability unless
 * `transfers` is requested with it. Creating accounts this way (POST /v1/accounts) also needs
 * "Accounts v1 support" switched on in the platform's Stripe Dashboard (deploy/PROD-CHECKLIST.md).
 */
export async function startOnboarding(
  tenantId: string,
  userId: string,
  country: StripeConnectCountry,
): Promise<{ url: string }> {
  // Connecting a real Stripe account is outward-facing setup — locked during the demo.
  await assertNotDemoMode(settingsRepo.db, tenantId);
  if (isMockMode) {
    await settingsRepo.upsertMany({
      tenant_id: tenantId,
      user_id: userId,
      entries: [
        { key: STRIPE_ACCOUNT_ID_KEY, value: `acct_mock_${tenantId}` },
        { key: STRIPE_ACCOUNT_STATUS_KEY, value: { detailsSubmitted: true, chargesEnabled: true } },
      ],
    });
    return { url: `${env.appUrl}/workspace/donations?stripe_connected=true&mock=true` };
  }

  const stripe = getStripe();
  let accountId = await getConnectedAccountId(tenantId);

  if (!accountId || accountId.startsWith('acct_mock_')) {
    const account = await stripe.accounts.create({
      country,
      controller: {
        fees: { payer: 'account' },
        losses: { payments: 'stripe' },
        requirement_collection: 'stripe',
        stripe_dashboard: { type: 'express' },
      },
      capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
      metadata: { tenantId },
    });
    accountId = account.id;
    await settingsRepo.upsertMany({
      tenant_id: tenantId,
      user_id: userId,
      entries: [
        { key: STRIPE_ACCOUNT_ID_KEY, value: accountId },
        { key: STRIPE_ACCOUNT_STATUS_KEY, value: { detailsSubmitted: false, chargesEnabled: false } },
      ],
    });
  }

  const link = await stripe.accountLinks.create({
    account: accountId,
    type: 'account_onboarding',
    refresh_url: `${env.appUrl}/workspace/donations?stripe_refresh=true`,
    return_url: `${env.appUrl}/workspace/donations?stripe_connected=true`,
  });

  return { url: link.url };
}

/** Express-dashboard login link for the "Open Stripe dashboard" button. */
export async function createDashboardLoginLink(tenantId: string): Promise<{ url: string }> {
  await assertNotDemoMode(settingsRepo.db, tenantId);
  if (isMockMode) {
    return { url: `${env.appUrl}/workspace/donations?mock_stripe_dashboard=true` };
  }
  const accountId = await getConnectedAccountId(tenantId);
  if (!accountId) {
    throw new PreconditionFailedError(NOT_CONNECTED_MESSAGE);
  }
  const link = await getStripe().accounts.createLoginLink(accountId);
  return { url: link.url };
}

/**
 * Monthly gifts Stripe can still charge: every pledge with a real subscription that is not cancelled.
 * `past_due` is being retried. `unpaid` is not charged by itself, and a new card does not change that,
 * but its subscription still exists in Stripe and can be collected or reactivated there.
 */
async function countChargeableMonthlyGifts(tenantId: string): Promise<number> {
  const row = await settingsRepo.db
    .selectFrom('donation_pledges')
    .select(({ fn }) => [fn.countAll<string>().as('total')])
    .where('tenant_id', '=', tenantId)
    .where('status', '!=', 'cancelled')
    .where('stripe_subscription_id', 'is not', null)
    .where('stripe_subscription_id', 'not like', 'sub\\_mock\\_%')
    .executeTakeFirst();
  return Number(row?.total ?? 0);
}

/** Subscription states in which Stripe will never charge again. */
const ENDED_SUBSCRIPTION_STATUSES = ['canceled', 'incomplete_expired'];
const STRIPE_PAGE_SIZE = 100;

export function isAccountAccessLost(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const type = 'type' in err ? err.type : undefined;
  const code = 'code' in err ? err.code : undefined;
  return type === 'StripePermissionError' || code === 'account_invalid';
}

/**
 * Monthly gifts Stripe holds for this workspace, after closing the checkout pages donors still have
 * open. A gift started a moment ago is in Stripe before its event reaches us, so the pledge table
 * alone would miss it.
 */
async function countMonthlyGiftsInStripe(tenantId: string, accountId: string): Promise<number> {
  const stripe = getStripe();
  const onAccount = { stripeAccount: accountId };
  try {
    const open = await stripe.checkout.sessions.list({ status: 'open', limit: STRIPE_PAGE_SIZE }, onAccount);
    for (const session of open.data.filter((s) => s.mode === 'subscription')) {
      try {
        await stripe.checkout.sessions.expire(session.id, {}, onAccount);
      } catch (err) {
        // The donor just paid: the subscription is in the list below.
        logger.info({ err, tenantId, sessionId: session.id }, '[StripeConnect] Checkout could not be closed');
      }
    }
    const subscriptions = await stripe.subscriptions.list({ limit: STRIPE_PAGE_SIZE }, onAccount);
    return subscriptions.data.filter(
      (s) => s.metadata?.['tenantId'] === tenantId && !ENDED_SUBSCRIPTION_STATUSES.includes(s.status),
    ).length;
  } catch (err) {
    // The organization already closed the account or removed our access, so there is nothing to check.
    if (isAccountAccessLost(err)) return 0;
    logger.error({ err, tenantId }, '[StripeConnect] Could not check for monthly gifts before disconnecting');
    throw new PreconditionFailedError(
      'Stripe did not answer, so we could not check for active monthly gifts. Stripe is still connected. Try again in a minute.',
      undefined,
      { cause: err },
    );
  }
}

/**
 * Forget the connection. The Stripe account itself belongs to the campaign — we never delete it;
 * reconnecting later creates a fresh account. Refused while a monthly gift can still be charged:
 * the donor would keep paying, and neither staff nor the donor could cancel it here.
 */
export async function disconnect(tenantId: string): Promise<void> {
  await assertNotDemoMode(settingsRepo.db, tenantId);
  const gifts = await countChargeableMonthlyGifts(tenantId);
  if (gifts > 0) throw new PreconditionFailedError(stripeDisconnectBlockedMessage(gifts));

  const accountId = await getConnectedAccountId(tenantId);
  if (!isMockMode && accountId && !accountId.startsWith('acct_mock_')) {
    if ((await countMonthlyGiftsInStripe(tenantId, accountId)) > 0) {
      throw new PreconditionFailedError(
        'Stripe has a monthly gift that is not in pplCRM yet. It may have just started. Stripe is still connected. Wait a few minutes, then cancel it under Donations → Monthly pledges.',
      );
    }
  }

  await settingsRepo.db.transaction().execute(async (trx) => {
    // Keep the account id, so refunds and chargebacks Stripe sends for it later still reach this
    // workspace's gifts (see resolveStripeAccountTenant).
    if (accountId) {
      const previousRow = await trx
        .selectFrom('settings')
        .select('value')
        .where('tenant_id', '=', tenantId)
        .where('key', '=', STRIPE_PREVIOUS_ACCOUNT_IDS_KEY)
        .forUpdate()
        .executeTakeFirst();
      const previous = asAccountIdList(parseSettingValue(previousRow?.value));
      if (!previous.includes(accountId)) {
        await trx
          .insertInto('settings')
          .values({
            tenant_id: tenantId,
            key: STRIPE_PREVIOUS_ACCOUNT_IDS_KEY,
            value: JSON.stringify([...previous, accountId]),
          })
          .onConflict((oc) =>
            oc.columns(['tenant_id', 'key']).doUpdateSet({
              value: (eb) => eb.ref('excluded.value'),
              updated_at: new Date(),
            }),
          )
          .execute();
      }
    }

    await trx
      .deleteFrom('settings')
      .where('tenant_id', '=', tenantId)
      .where('key', 'in', [STRIPE_ACCOUNT_ID_KEY, STRIPE_ACCOUNT_STATUS_KEY])
      .execute();
  });
}

function asAccountIdList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
}

/**
 * The workspace a connected account belongs to: the one connected to it now or, after a
 * disconnect, the one that was. Undefined when no workspace has ever connected it, or (which
 * pplCRM never does, because it creates every account for one workspace) when more than one claims
 * it — then no workspace gets its events.
 *
 * Cross-tenant by design: this decides which tenant owns the account (SECURITY-REVIEW.md 2.4).
 * Both keys are server-managed, so a workspace admin cannot claim another workspace's account.
 */
export async function resolveStripeAccountTenant(accountId: string): Promise<string | undefined> {
  const rows = await runAcrossTenants(() =>
    // eslint-disable-next-line local/no-unscoped-db-query
    settingsRepo.db
      .selectFrom('settings')
      .select('tenant_id')
      .where((eb) =>
        eb.or([
          eb.and([eb('key', '=', STRIPE_ACCOUNT_ID_KEY), eb('value', '=', JSON.stringify(accountId))]),
          eb.and([
            eb('key', '=', STRIPE_PREVIOUS_ACCOUNT_IDS_KEY),
            sql<boolean>`value @> ${JSON.stringify([accountId])}::jsonb`,
          ]),
        ]),
      )
      .execute(),
  );
  const tenantIds = [...new Set(rows.map((row) => String(row.tenant_id)))];
  if (tenantIds.length > 1) {
    logger.error({ accountId, tenantIds }, '[StripeConnect] A connected account is claimed by more than one workspace');
    return undefined;
  }
  return tenantIds[0];
}

/**
 * Every Stripe account that a workspace has connected now, or had before, over all workspaces. For the
 * daily check for missed events, so cross-tenant like `resolveStripeAccountTenant`, which says whose it is.
 */
export async function listStripeAccounts(): Promise<Array<{ id: string; current: boolean }>> {
  const rows = await runAcrossTenants(() =>
    // eslint-disable-next-line local/no-unscoped-db-query -- the job asks Stripe about the accounts of all workspaces
    settingsRepo.db
      .selectFrom('settings')
      .select(['key', 'value'])
      .where('key', 'in', [STRIPE_ACCOUNT_ID_KEY, STRIPE_PREVIOUS_ACCOUNT_IDS_KEY])
      .execute(),
  );
  const current = new Set<string>();
  const previous = new Set<string>();
  for (const row of rows) {
    const value = parseSettingValue(row.value);
    if (row.key === STRIPE_PREVIOUS_ACCOUNT_IDS_KEY) asAccountIdList(value).forEach((id) => previous.add(id));
    else if (typeof value === 'string' && value.length > 0) current.add(value);
  }
  return [
    ...[...current].map((id) => ({ id, current: true })),
    ...[...previous].filter((id) => !current.has(id)).map((id) => ({ id, current: false })),
  ].filter(({ id }) => !id.startsWith('acct_mock_'));
}
