import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * The monthly count of text messages, and a workspace's own limits.
 *
 * `sms_count` counts the texts queued in the month starting on `sms_month`. It is not in `rate_limits`,
 * whose rows are deleted after two days.
 *
 * `sms_monthly_limit` and `sms_daily_limit` replace the standard limits (`lib/sms/sms-limits.ts`) for one
 * workspace. NULL means the standard limit. The operator sets them by hand: deploy/PROD-CHECKLIST.md §9.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.tenants
      ADD COLUMN sms_month date,
      ADD COLUMN sms_count integer NOT NULL DEFAULT 0,
      ADD COLUMN sms_monthly_limit integer,
      ADD COLUMN sms_daily_limit integer,
      ADD CONSTRAINT chk_tenants_sms_limits CHECK (sms_monthly_limit >= 0 AND sms_daily_limit >= 0)
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.tenants
      DROP COLUMN IF EXISTS sms_month,
      DROP COLUMN IF EXISTS sms_count,
      DROP COLUMN IF EXISTS sms_monthly_limit,
      DROP COLUMN IF EXISTS sms_daily_limit
  `.execute(db);
}
