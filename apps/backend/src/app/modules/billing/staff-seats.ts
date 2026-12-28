import { sql, type Kysely } from 'kysely';
import { effectiveAuthRole, getPlanDef, PLANS_BY_KEY, type PlanDef, type PlanKey } from '@common';

import type { Models } from '../../../../../../libs/common/src/lib/kysely.models';
import { ForbiddenError, PreconditionFailedError } from '../../errors/app-errors';
import { getStripe, isMockMode } from '../../lib/stripe-platform-client';
import { logger } from '../../logger';
import {
  isEndedSubscriptionStatus,
  isModifiableSubscriptionStatus,
  plannedCancellation,
  UNPAID_STATUS,
} from './services/billing-shared';

const countOfUsers = (n: number): string => `${n} user${n === 1 ? '' : 's'}`;

/**
 * How many staff seats a workspace uses: every login that is not deactivated, deleted or due for
 * deletion. A pending invitation counts. The sample teammates of the demo data do not, because the
 * customer did not add them and they are deleted with the demo data.
 */
export async function countStaffSeats(tenantId: string, db: Kysely<Models>): Promise<number> {
  const row = await db
    .selectFrom('authusers')
    .select((eb) => eb.fn.countAll().as('cnt'))
    .where('tenant_id', '=', tenantId)
    .where('deletion_scheduled_at', 'is', null)
    .where('deactivated_at', 'is', null)
    .where('deleted_at', 'is', null)
    // `demo_seed_manifest` is DEMO_MANIFEST_SETTINGS_KEY (demo/demo-seed.ts), which lists what the demo created.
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
 * workspace could pay for one month, add users, move to a smaller plan and keep them all.
 */
export async function assertStaffFitPlan(tenantId: string, planKey: PlanKey, db: Kysely<Models>): Promise<void> {
  const plan = PLANS_BY_KEY[planKey];
  if (plan.seats === null) return;
  const used = await countStaffSeats(tenantId, db);
  if (used <= plan.seats) return;
  throw new PreconditionFailedError(
    `You have ${countOfUsers(used)}, including pending invitations, and the ${plan.name} plan includes ${plan.seats}. ` +
      `Deactivate or delete ${countOfUsers(used - plan.seats)} on the Users page first.`,
  );
}

/** Refuses when every staff seat is taken. `action` ends the sentence shown to the user. */
export async function assertSeatAvailable(tenantId: string, action: string, db: Kysely<Models>): Promise<void> {
  const tenant = await db
    .selectFrom('tenants')
    .select(['subscription_plan', 'subscription_status', 'stripe_subscription_id'])
    .where('id', '=', tenantId)
    .executeTakeFirst();
  const plan: PlanDef = getPlanDef(tenant?.subscription_plan) ?? PLANS_BY_KEY.free;
  const used = await countStaffSeats(tenantId, db);

  if (plan.seats !== null && used >= plan.seats) {
    throw new ForbiddenError(
      `Your plan includes ${plan.seats} staff seat${plan.seats === 1 ? '' : 's'}, all of which are in use. ` +
        `Upgrade your plan or deactivate a user before ${action}.`,
    );
  }

  // Once a cancellation is planned, the Free plan's seats apply already. Otherwise the users removed
  // to be allowed to cancel could be added back before the paid period ends.
  const freeSeats = PLANS_BY_KEY.free.seats;
  if (freeSeats === null || used < freeSeats || !tenant?.stripe_subscription_id) return;
  if (!isModifiableSubscriptionStatus(tenant.subscription_status)) return;
  if (await isCancellationPlanned(tenantId, tenant.stripe_subscription_id)) {
    throw new ForbiddenError(
      `This workspace is set to move to the Free plan, which includes ${freeSeats} staff seats, all of which are in use. ` +
        `Resume your subscription in Billing or deactivate a user before ${action}.`,
    );
  }
}

/** Stripe holds this, not the workspace row. When Stripe cannot be read, the user is not held up. */
async function isCancellationPlanned(tenantId: string, subscriptionId: string): Promise<boolean> {
  if (isMockMode) return false;
  try {
    return plannedCancellation(await getStripe().subscriptions.retrieve(subscriptionId)).planned;
  } catch (err) {
    logger.warn({ err }, `[assertSeatAvailable] Could not read a planned cancellation for tenant ${tenantId}`);
    return false;
  }
}

/**
 * How many users an owner has to remove before everybody may sign in again, or 0 when nobody is held
 * back. Only for a workspace whose paid plan ended (Stripe gave up collecting the payment, or the
 * subscription was cancelled in Stripe): every move to Free inside the app is refused until the users
 * fit, but nobody can be asked first when a payment fails. `returning` is 1 when the person signing in
 * holds no seat yet, because their account was due for deletion.
 */
export async function countUsersBeyondFree(tenantId: string, db: Kysely<Models>, returning = 0): Promise<number> {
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
  return Math.max(0, (await countStaffSeats(tenantId, db)) + returning - freeSeats);
}

/** Whether this user may not sign in now, because only owners may (see `countUsersBeyondFree`). */
export async function isHeldForOwners(tenantId: string, userId: string, db: Kysely<Models>): Promise<boolean> {
  const user = await db
    .selectFrom('authusers')
    .select(['role', 'previous_email', 'previous_role', 'verified', 'deletion_scheduled_at'])
    .where('id', '=', userId)
    .where('tenant_id', '=', tenantId)
    .executeTakeFirst();
  if (user && effectiveAuthRole(user) === 'owner') return false;
  return (await countUsersBeyondFree(tenantId, db, user?.deletion_scheduled_at ? 1 : 0)) > 0;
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
