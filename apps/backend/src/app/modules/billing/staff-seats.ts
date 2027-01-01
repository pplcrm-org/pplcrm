import { sql, type Kysely } from 'kysely';
import {
  campaignAddonIsOn,
  effectiveAuthRole,
  extraSeatPriceLabel,
  getPlanDef,
  PLANS_BY_KEY,
  staffSeatLimit,
  type PlanDef,
  type PlanKey,
} from '@common';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { ForbiddenError, PreconditionFailedError } from '../../errors/app-errors';
import { getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { logger } from '../../logger';
import {
  canChargeForSeats,
  currentSeatLimit,
  extraSeatsNeeded,
  readSeatColumns,
  seatLimitAfterCancelledAddon,
  setExtraSeats,
  type SeatColumns,
} from './extra-seats';
import {
  asBillingInterval,
  isEndedSubscriptionStatus,
  isModifiableSubscriptionStatus,
  plannedCancellation,
  UNPAID_STATUS,
} from './services/billing-shared';

export const countOfUsers = (n: number): string => `${n} user${n === 1 ? '' : 's'}`;

/**
 * How many staff seats a workspace uses: every login that is not deactivated or deleted. A pending
 * invitation counts. So does a user whose own account deletion is scheduled, until the account is
 * deleted: such a user can still work, and returns by signing in. The sample teammates of the demo
 * data do not count, because the customer did not add them and they are deleted with the demo data.
 */
export async function countStaffSeats(tenantId: string, db: Kysely<Models>): Promise<number> {
  const row = await db
    .selectFrom('authusers')
    .select((eb) => eb.fn.countAll().as('cnt'))
    .where('tenant_id', '=', tenantId)
    .where('deactivated_at', 'is', null)
    .where('deleted_at', 'is', null)
    // `demo_seed_manifest` is DEMO_MANIFEST_SETTINGS_KEY (lib/demo-manifest.ts), which lists what the demo created.
    .where(
      sql<boolean>`NOT EXISTS (
        SELECT 1 FROM settings s
        WHERE s.tenant_id = ${tenantId}
          AND s.key = 'demo_seed_manifest'
          AND jsonb_exists(s.value -> 'users', authusers.id::text)
      )`,
    )
    .executeTakeFirst();
  return Number(row?.cnt ?? 0);
}

/**
 * Refuses a move to a plan that includes fewer staff seats than the workspace uses. Without it a
 * workspace could pay for one month, add users, move to a smaller plan and keep them all. A plan that
 * sells seats never refuses: the missing ones are bought with it (`extraSeatsNeeded`).
 */
export async function assertStaffFitPlan(tenantId: string, planKey: PlanKey, db: Kysely<Models>): Promise<void> {
  const plan = PLANS_BY_KEY[planKey];
  if (plan.sellsExtraSeats) return;
  const row = await readSeatColumns(tenantId, db);
  const limit = staffSeatLimit(planKey, {
    campaignAddon: campaignAddonIsOn(row?.campaign_addon_status) && !row?.campaign_addon_cancelled,
    extraSeats: 0,
  });
  if (limit === null) return;
  const used = await countStaffSeats(tenantId, db);
  if (used <= limit) return;
  throw new PreconditionFailedError(
    `You have ${countOfUsers(used)}, including pending invitations, and the ${plan.name} plan includes ${limit}. ` +
      `Deactivate or delete ${countOfUsers(used - limit)} on the Users page first.`,
  );
}

/** Whether one more seat can be bought for this workspace now. */
function canBuySeat(row: SeatColumns | undefined): boolean {
  const plan: PlanDef = getPlanDef(row?.subscription_plan) ?? PLANS_BY_KEY.free;
  return row !== undefined && plan.sellsExtraSeats && canChargeForSeats(row) && !row.campaign_addon_cancelled;
}

/** What the pages about users show: seats used, the limit, and the price of a seat past it. */
export async function getSeatUsage(
  tenantId: string,
  db: Kysely<Models>,
): Promise<{ plan: string; seatLimit: number; seatsUsed: number; nextSeatCost: string | null }> {
  const row = await readSeatColumns(tenantId, db);
  const seatsUsed = await countStaffSeats(tenantId, db);
  const limit = currentSeatLimit(row);
  const mustBuy = limit !== null && seatsUsed >= limit && canBuySeat(row);
  return {
    plan: row?.subscription_plan || 'free',
    seatLimit: limit ?? Number.POSITIVE_INFINITY,
    seatsUsed,
    nextSeatCost: mustBuy ? extraSeatPriceLabel(1, asBillingInterval(row?.subscription_interval)) : null,
  };
}

/** Buy the seats that `requireSeat` asked for. Refuses when the card is declined, so nobody is added. */
export async function buyExtraSeats(tenantId: string, extraSeats: number | null): Promise<void> {
  if (extraSeats === null) return;
  if (await setExtraSeats(tenantId, extraSeats)) return;
  throw new PreconditionFailedError(
    'Your card was declined, so no seat was added. Update your payment method in Billing, then try again.',
  );
}

/**
 * Refuses when there is no staff seat for one more user. `action` ends the sentence shown to the user.
 *
 * On a plan that sells seats it returns how many have to be bought in all, once the caller has confirmed
 * the price (`confirmed`); buy them with `buyExtraSeats` right before the user is added. Null means that
 * a seat is free.
 */
export async function requireSeat(
  tenantId: string,
  { action, confirmed }: { action: string; confirmed: boolean },
  db: Kysely<Models>,
): Promise<number | null> {
  const tenant = await readSeatColumns(tenantId, db);
  const plan: PlanDef = getPlanDef(tenant?.subscription_plan) ?? PLANS_BY_KEY.free;
  const used = await countStaffSeats(tenantId, db);
  const limit = currentSeatLimit(tenant);
  const limitLater = seatLimitAfterCancelledAddon(tenant);

  // The seats of the add-on do not count any more once it is set to end. Otherwise users could be added
  // who do not fit a few days later.
  if (tenant?.campaign_addon_cancelled && limitLater !== null && used >= limitLater) {
    throw new ForbiddenError(
      `The Campaign add-on is set to end, and the ${countOfUsers(limitLater)} you keep are all in use. ` +
        `Keep the add-on in Billing or deactivate a user before ${action}.`,
    );
  }

  let extraSeats: number | null = null;
  if (limit !== null && used >= limit) {
    if (!canBuySeat(tenant)) {
      throw new ForbiddenError(
        plan.sellsExtraSeats
          ? `All ${countOfUsers(limit)} you pay for are in use, and your last payment did not go through. ` +
              `Update your payment method in Billing before ${action}.`
          : `Your plan includes ${limit} staff seat${limit === 1 ? '' : 's'}, all of which are in use. ` +
              `Upgrade your plan or deactivate a user before ${action}.`,
      );
    }
    if (!confirmed) {
      const cost = extraSeatPriceLabel(1, asBillingInterval(tenant?.subscription_interval));
      throw new PreconditionFailedError(
        `All ${countOfUsers(limit)} you pay for are in use. One more adds ${cost}. Reload the page and confirm the price.`,
      );
    }
    extraSeats = extraSeatsNeeded(plan.key, used + 1, campaignAddonIsOn(tenant?.campaign_addon_status));
  }

  // Once a cancellation is planned, the Free plan's seats apply already. Otherwise the users removed
  // to be allowed to cancel could be added back before the paid period ends.
  const freeSeats = PLANS_BY_KEY.free.seats;
  if (freeSeats === null || used < freeSeats || !tenant?.stripe_subscription_id) return extraSeats;
  if (!isModifiableSubscriptionStatus(tenant.subscription_status)) return extraSeats;
  if (await isCancellationPlanned(tenantId, tenant.stripe_subscription_id)) {
    throw new ForbiddenError(
      `This workspace is set to move to the Free plan, which includes ${freeSeats} staff seats, all of which are in use. ` +
        `Resume your subscription in Billing or deactivate a user before ${action}.`,
    );
  }
  return extraSeats;
}

/** Stripe holds this, not the workspace row. When Stripe cannot be read, the user is not held up. */
async function isCancellationPlanned(tenantId: string, subscriptionId: string): Promise<boolean> {
  if (isMockMode) return false;
  try {
    return plannedCancellation(await getStripe().subscriptions.retrieve(subscriptionId)).planned;
  } catch (err) {
    logger.warn({ err }, `[requireSeat] Could not read a planned cancellation for tenant ${tenantId}`);
    return false;
  }
}

/**
 * How many users an owner has to remove before everybody may sign in again, or 0 when nobody is held
 * back. Only for a workspace whose paid plan ended (Stripe gave up collecting the payment, or the
 * subscription was cancelled in Stripe): every move to Free inside the app is refused until the users
 * fit, but nobody can be asked first when a payment fails.
 */
export async function countUsersBeyondFree(tenantId: string, db: Kysely<Models>): Promise<number> {
  const freeSeats = PLANS_BY_KEY.free.seats;
  if (freeSeats === null) return 0;
  const tenant = await db
    .selectFrom('tenants')
    .select(['subscription_plan', 'subscription_status'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  const status = tenant?.subscription_status ?? '';
  if (tenant?.subscription_plan !== 'free') return 0;
  if (status !== UNPAID_STATUS && !isEndedSubscriptionStatus(status)) return 0;
  return Math.max(0, (await countStaffSeats(tenantId, db)) - freeSeats);
}

/** Whether this user may not sign in now, because only owners may (see `countUsersBeyondFree`). */
export async function isHeldForOwners(tenantId: string, userId: string, db: Kysely<Models>): Promise<boolean> {
  const user = await db
    .selectFrom('authusers')
    .select(['role', 'previous_email', 'previous_role', 'verified'])
    .where('id', '=', userId)
    .where('tenant_id', '=', tenantId)
    .executeTakeFirst();
  if (user && effectiveAuthRole(user) === 'owner') return false;
  return (await countUsersBeyondFree(tenantId, db)) > 0;
}

/** Call this on every path that signs a user in, before anything about the account is changed. */
export async function assertNotHeldForOwners(tenantId: string, userId: string, db: Kysely<Models>): Promise<void> {
  if (!(await isHeldForOwners(tenantId, userId, db))) return;
  throw new ForbiddenError(
    'This workspace’s paid plan has ended, and it has more users than the Free plan includes. ' +
      'Only an owner can sign in for now. Ask an owner to restore the plan or remove users.',
  );
}

/** Signs out everybody but the owners when the workspace has too many users for Free. */
export async function endSessionsHeldForOwners(tenantId: string, db: Kysely<Models>): Promise<void> {
  if ((await countUsersBeyondFree(tenantId, db)) === 0) return;
  const users = await db
    .selectFrom('authusers')
    .select(['id', 'role', 'previous_email', 'previous_role', 'verified'])
    .where('tenant_id', '=', tenantId)
    .execute();
  const held = users.filter((user) => effectiveAuthRole(user) !== 'owner').map((user) => user.id);
  if (held.length === 0) return;
  await db.deleteFrom('sessions').where('tenant_id', '=', tenantId).where('user_id', 'in', held).execute();
}
