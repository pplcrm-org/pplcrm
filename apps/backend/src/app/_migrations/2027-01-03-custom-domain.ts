import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * A workspace's own domain for its public pages (`www.example.org` in place of `<slug>.pplforms.com`),
 * sold as the Custom domain add-on.
 *
 * The add-on is a Stripe subscription of its own beside the plan's, like the Campaign add-on:
 *
 * - `domain_addon_subscription_id`: that subscription.
 * - `domain_addon_status`: its Stripe status. NULL means that the workspace does not have the add-on.
 * - `domain_addon_ends_at`: the end of the period that is paid for.
 * - `domain_addon_cancelled`: it ends then instead of renewing.
 *
 * The domain itself, one per workspace:
 *
 * - `custom_domain`: the host name, in lower case. Unique: a request names its workspace by it.
 * - `custom_domain_hostname_id`: the id of the custom hostname at Cloudflare, which issues the certificate.
 * - `custom_domain_status`: 'pending' until Cloudflare has seen the DNS record, then 'active'.
 * - `custom_domain_added_at`: when the workspace connected it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.tenants
      ADD COLUMN domain_addon_subscription_id text,
      ADD COLUMN domain_addon_status text,
      ADD COLUMN domain_addon_ends_at timestamptz,
      ADD COLUMN domain_addon_cancelled boolean NOT NULL DEFAULT false,
      ADD COLUMN custom_domain text,
      ADD COLUMN custom_domain_hostname_id text,
      ADD COLUMN custom_domain_status text,
      ADD COLUMN custom_domain_added_at timestamptz,
      ADD CONSTRAINT chk_tenants_custom_domain_lower CHECK (custom_domain = lower(custom_domain)),
      ADD CONSTRAINT chk_tenants_custom_domain_status
        CHECK ((custom_domain IS NULL) = (custom_domain_status IS NULL)
          AND (custom_domain_status IS NULL OR custom_domain_status IN ('pending', 'active')))
  `.execute(db);
  await sql`
    CREATE UNIQUE INDEX idx_tenants_custom_domain ON public.tenants (custom_domain) WHERE custom_domain IS NOT NULL
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  await sql`DROP INDEX IF EXISTS public.idx_tenants_custom_domain`.execute(db);
  await sql`
    ALTER TABLE public.tenants
      DROP COLUMN IF EXISTS domain_addon_subscription_id,
      DROP COLUMN IF EXISTS domain_addon_status,
      DROP COLUMN IF EXISTS domain_addon_ends_at,
      DROP COLUMN IF EXISTS domain_addon_cancelled,
      DROP COLUMN IF EXISTS custom_domain,
      DROP COLUMN IF EXISTS custom_domain_hostname_id,
      DROP COLUMN IF EXISTS custom_domain_status,
      DROP COLUMN IF EXISTS custom_domain_added_at
  `.execute(db);
}
