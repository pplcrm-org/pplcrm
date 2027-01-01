import type { Selectable, Transaction } from 'kysely';

import type { SaveSiteType, SiteFormChoice, SiteStatus } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

export type SiteRow = Selectable<Models['sites']>;

/** What a site needs to know about a form it shows. */
export interface SiteFormRow {
  id: string;
  slug: string;
  status: 'draft' | 'published' | 'archived';
  /** True for a donation page, which has its own address and is linked to, not shown. */
  isDonation: boolean;
}

const DONATION_FORM_TYPES: readonly string[] = ['donation', 'recurring_donation'];

/** The one-page website of an organization: one row per workspace. */
export class SitesRepo extends BaseRepository<'sites'> {
  constructor() {
    super('sites');
  }

  public async findSite(tenantId: string, trx?: Transaction<Models>): Promise<SiteRow | null> {
    const row = await this.getSelect(trx).selectAll().where('tenant_id', '=', tenantId).executeTakeFirst();
    return row ?? null;
  }

  /**
   * Saves the site of the workspace, creating it as a draft the first time. The status is not
   * touched: saving a published site changes what visitors see at once.
   */
  public async save(tenantId: string, userId: string, site: SaveSiteType): Promise<SiteRow> {
    const values = {
      template: site.template,
      accent: site.accent,
      content: JSON.stringify(site.content),
      main_form_id: site.main_form_id,
      updates_form_id: site.updates_form_id,
      donation_form_id: site.donation_form_id,
      show_events: site.show_events,
      show_shifts: site.show_shifts,
      updatedby_id: userId,
    };
    return this.getInsert()
      .values({ ...values, tenant_id: tenantId, createdby_id: userId })
      .onConflict((conflict) => conflict.column('tenant_id').doUpdateSet(values))
      .returningAll()
      .executeTakeFirstOrThrow();
  }

  /** Makes the site public or takes it down. Null when the workspace has no site yet. */
  public async setStatus(tenantId: string, userId: string, status: SiteStatus): Promise<SiteRow | null> {
    const row = await this.getUpdate()
      .set({
        status,
        updatedby_id: userId,
        ...(status === 'published' ? { published_at: new Date() } : {}),
      })
      .where('tenant_id', '=', tenantId)
      .returningAll()
      .executeTakeFirst();
    return row ?? null;
  }

  /** The named forms that belong to the workspace. An id of another workspace is simply not returned. */
  public async findForms(tenantId: string, ids: readonly string[]): Promise<SiteFormRow[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .selectFrom('web_forms')
      .select(['id', 'slug', 'status', 'form_type'])
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', [...ids])
      .execute();
    return rows.map((row) => ({
      id: String(row.id),
      slug: row.slug,
      status: row.status,
      isDonation: DONATION_FORM_TYPES.includes(row.form_type),
    }));
  }

  /** The forms and donation pages a site can show: all of the workspace's that are not archived, by name. */
  public async listFormChoices(tenantId: string): Promise<SiteFormChoice[]> {
    const rows = await this.db
      .selectFrom('web_forms')
      .select(['id', 'name', 'slug', 'status', 'form_type'])
      .where('tenant_id', '=', tenantId)
      .where('status', 'in', ['draft', 'published'])
      .orderBy('name')
      .orderBy('id')
      .execute();
    return rows.map((row) => ({
      id: String(row.id),
      name: row.name,
      slug: row.slug,
      status: row.status === 'published' ? 'published' : 'draft',
      isDonation: DONATION_FORM_TYPES.includes(row.form_type),
    }));
  }

  /** The type of an uploaded picture of the workspace by its public id, or null when it has none. */
  public async findImageType(tenantId: string, publicId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('newsletter_images')
      .select('content_type')
      .where('tenant_id', '=', tenantId)
      .where('public_id', '=', publicId)
      .executeTakeFirst();
    return row?.content_type ?? null;
  }
}
