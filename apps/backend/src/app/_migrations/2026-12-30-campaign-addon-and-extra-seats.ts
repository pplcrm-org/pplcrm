import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The Campaign add-on, extra staff seats, and the monthly count of address lookups.
 *
 * The add-on is a Stripe subscription of its own, always monthly, next to the one of the plan:
 *
 * - `campaign_addon_subscription_id`: that subscription.
 * - `campaign_addon_status`: its Stripe status. NULL means that the workspace does not have the add-on.
 * - `campaign_addon_ends_at`: the end of the month that is paid for.
 * - `campaign_addon_cancelled`: it ends then instead of renewing.
 *
 * `extra_staff_seats` is how many seats beyond the included ones are bought. It follows Stripe.
 *
 * `address_lookup_count` counts the Google lookups made in the month starting on `address_lookup_month`.
 * It is not in `rate_limits`, whose rows are deleted after two days.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.tenants
      ADD COLUMN campaign_addon_subscription_id text,
      ADD COLUMN campaign_addon_status text,
      ADD COLUMN campaign_addon_ends_at timestamptz,
      ADD COLUMN campaign_addon_cancelled boolean NOT NULL DEFAULT false,
      ADD COLUMN extra_staff_seats integer NOT NULL DEFAULT 0,
      ADD COLUMN address_lookup_month date,
      ADD COLUMN address_lookup_count integer NOT NULL DEFAULT 0,
      ADD CONSTRAINT chk_tenants_extra_staff_seats CHECK (extra_staff_seats >= 0)
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.tenants
      DROP COLUMN IF EXISTS campaign_addon_subscription_id,
      DROP COLUMN IF EXISTS campaign_addon_status,
      DROP COLUMN IF EXISTS campaign_addon_ends_at,
      DROP COLUMN IF EXISTS campaign_addon_cancelled,
      DROP COLUMN IF EXISTS extra_staff_seats,
      DROP COLUMN IF EXISTS address_lookup_month,
      DROP COLUMN IF EXISTS address_lookup_count
  `.execute(db);
}
