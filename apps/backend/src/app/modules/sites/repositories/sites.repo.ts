import type { Selectable, Transaction } from 'kysely';

import type { SaveSiteType, SiteFormChoice, SiteReadyForm, SiteStatus } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { slugifyRecordName } from '../../../../../../../libs/common/src';
import { BaseRepository } from '../../../lib/base.repo';
import { uniqueSlug } from '../../../lib/slug';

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
  public async save(tenantId: string, userId: string, site: SaveSiteType, trx?: Transaction<Models>): Promise<SiteRow> {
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
    return this.getInsert(trx)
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

  /** Turns the private preview link on with `token`, or off with null. Null when the workspace has no site yet. */
  public async setPreviewToken(tenantId: string, userId: string, token: string | null): Promise<SiteRow | null> {
    const row = await this.getUpdate()
      .set({ preview_token: token, updatedby_id: userId })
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

  /** The workspace's form of this name that is not archived, or null. The oldest, when there are several. */
  public async findFormNamed(tenantId: string, name: string, trx: Transaction<Models>): Promise<string | null> {
    const row = await trx
      .selectFrom('web_forms')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('name', '=', name)
      .where('form_type', '=', 'standard')
      .where('status', 'in', ['draft', 'published'])
      .orderBy('created_at')
      .limit(1)
      .executeTakeFirst();
    return row ? String(row.id) : null;
  }

  /** The campaign a new form of the site belongs to: the one asked for, or the office. Null when it is archived or not the workspace's. */
  public async findFormCampaign(
    tenantId: string,
    campaignId: string | null,
    trx: Transaction<Models>,
  ): Promise<string | null> {
    const campaigns = trx
      .selectFrom('campaigns')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('status', '=', 'active');
    const row = await (campaignId ? campaigns.where('id', '=', campaignId) : campaigns.where('kind', '=', 'office'))
      .orderBy('created_at')
      .orderBy('id')
      .executeTakeFirst();
    return row ? String(row.id) : null;
  }

  /**
   * Adds a form that a website comes with, as an ordinary form of the workspace. It is published from
   * the start, because a site shows a form only then.
   */
  public async addReadyForm(
    by: { tenantId: string; userId: string; campaignId: string },
    ready: SiteReadyForm,
    trx: Transaction<Models>,
  ): Promise<string> {
    const slug = await uniqueSlug(slugifyRecordName(ready.name, 'form'), async (candidate) => {
      const taken = await trx
        .selectFrom('web_forms')
        .select('id')
        .where('tenant_id', '=', by.tenantId)
        .where('slug', '=', candidate)
        .executeTakeFirst();
      return taken !== undefined;
    });
    const row = await trx
      .insertInto('web_forms')
      .values({
        tenant_id: by.tenantId,
        campaign_id: by.campaignId,
        name: ready.name,
        description: ready.description,
        target_tags: JSON.stringify([]),
        target_lists: JSON.stringify([]),
        fields: JSON.stringify(ready.fields),
        status: 'published',
        type: ready.type,
        form_type: 'standard',
        slug,
        submit_label: ready.submitLabel,
        thanks_title: 'Thank you!',
        thanks_body: ready.thanksBody,
        confirm_subject: ready.confirmSubject,
        confirm_body: ready.confirmBody,
        send_confirmation: true,
        // `send_alert` is what the email job reads; `notify_team_on` is what the Forms page shows.
        send_alert: ready.notifyTeam,
        notify_team_on: ready.notifyTeam,
        createdby_id: by.userId,
        updatedby_id: by.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    return String(row.id);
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
