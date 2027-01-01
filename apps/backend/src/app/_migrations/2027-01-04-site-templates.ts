import type { Kysely } from 'kysely';
import { sql } from 'kysely';

/**
 * Three more templates for a workspace's one-page website (`SITE_TEMPLATES` in
 * libs/common/src/lib/sites.ts): community organization, single-issue campaign and event. The
 * table lists the templates it takes, so the list grows with them.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    ALTER TABLE public.sites
      DROP CONSTRAINT chk_sites_template,
      ADD CONSTRAINT chk_sites_template
        CHECK (template IN ('church', 'campaign', 'office', 'community', 'issue', 'event'))
  `.execute(db);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function down(db: Kysely<any>): Promise<void> {
  // A site of a template that goes away takes the first one, so that the old rule holds again.
  await sql`
    UPDATE public.sites SET template = 'church', accent = '#2F5D4A'
    WHERE template NOT IN ('church', 'campaign', 'office')
  `.execute(db);
  await sql`
    ALTER TABLE public.sites
      DROP CONSTRAINT chk_sites_template,
      ADD CONSTRAINT chk_sites_template CHECK (template IN ('church', 'campaign', 'office'))
  `.execute(db);
}
