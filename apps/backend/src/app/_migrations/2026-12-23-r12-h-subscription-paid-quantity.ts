import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The size a workspace has already paid for in its current billing period.
 *
 * `tenants.subscription_quantity` follows Stripe. A workspace that lowers its size keeps what it paid
 * for until the renewal, but Stripe reports the lower quantity at once, so the allowance fell at once.
 *
 * - `subscription_paid_quantity`: the higher quantity that is paid for.
 * - `subscription_paid_until`: the end of the period it is paid for. After this time the pair means
 *   nothing, so nothing has to run at the renewal.
 *
 * Until that time the allowance is the larger of the two quantities. Both NULL means that nothing
 * beyond `subscription_quantity` is paid for, which is true for every workspace at first: what was paid
 * before this migration is known to Stripe only.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.tenants
      ADD COLUMN subscription_paid_quantity integer,
      ADD COLUMN subscription_paid_until timestamptz,
      ADD CONSTRAINT chk_tenants_subscription_paid
        CHECK ((subscription_paid_quantity IS NULL) = (subscription_paid_until IS NULL)
          AND (subscription_paid_quantity IS NULL OR subscription_paid_quantity > 0))
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.tenants
      DROP COLUMN IF EXISTS subscription_paid_quantity,
      DROP COLUMN IF EXISTS subscription_paid_until
  `.execute(db);
}
