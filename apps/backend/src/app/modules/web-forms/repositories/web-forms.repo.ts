import type { Selectable, Transaction } from 'kysely';
import type { AnyQB } from '../../../lib/base.repo';
import { escapeLike } from '../../../lib/like-escape';
import { sql } from 'kysely';

import type { QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { resolvePageWindow } from '../../../lib/paging';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

export class WebFormsRepo extends BaseRepository<'web_forms'> {
  constructor() {
    super('web_forms');
  }

  /** Public lookup by slug within a known tenant (resolved from the subdomain — lib/public-tenant). */
  public async getBySlugPublic(tenantId: string, slug: string, trx?: Transaction<Models>) {
    return this.getSelect(trx)
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('slug', '=', slug)
      .executeTakeFirst();
  }

  public async slugExists(tenantId: string, slug: string, excludeId?: string): Promise<boolean> {
    let query = this.getSelect().select('id').where('tenant_id', '=', tenantId).where('slug', '=', slug);
    if (excludeId) {
      query = query.where('id', '!=', excludeId);
    }
    const row = await query.limit(1).executeTakeFirst();
    return !!row;
  }

  /**
   * Cards for the new Forms page: every form with a live submission count. Donation forms are
   * included here too so the list is unified, but the frontend routes clicks on them to their own
   * /donation-pages (Stripe) editor rather than the living-funnel inline editor.
   */
  public async listForms(tenantId: string, options?: { campaignId?: string }): Promise<Record<string, unknown>[]> {
    const campaignId = this.campaignScope(options);
    return (
      this.getSelect()
        .selectAll('web_forms')
        .select((eb) =>
          eb
            .selectFrom('form_submissions')
            .select((eb2) => eb2.fn.countAll<string>().as('c'))
            .whereRef('form_submissions.form_id', '=', 'web_forms.id')
            .where('form_submissions.tenant_id', '=', tenantId)
            .as('submission_count'),
        )
        .where('web_forms.tenant_id', '=', tenantId)
        .$if(campaignId !== null, (qb) => qb.where('web_forms.campaign_id', '=', campaignId))
        // Donation forms are surfaced in the unified Forms list too; the frontend routes clicks on
        // them to the Stripe-backed fundraising editor rather than the living-funnel inline editor.
        .orderBy('web_forms.updated_at', 'desc')
        .execute()
    );
  }

  public async countSubmissions(tenantId: string, formId: string): Promise<number> {
    const row = await this.db
      .selectFrom('form_submissions')
      .select((eb) => eb.fn.countAll<string>().as('c'))
      .where('tenant_id', '=', tenantId)
      .where('form_id', '=', formId)
      .executeTakeFirst();
    return Number(row?.c ?? 0);
  }

  /**
   * Entries of the form's sign-up sheet links that wait for a staff decision. Deleting the form would
   * delete them with it (`fk_stall_review_form` cascades), and they are in no other place.
   */
  public async countSheetEntriesWaiting(
    input: { tenant_id: string; form_id: string },
    trx?: Transaction<Models>,
  ): Promise<number> {
    const row = await (trx ?? this.db)
      .selectFrom('stall_review_entries')
      .select((eb) => eb.fn.countAll<string>().as('c'))
      .where('tenant_id', '=', input.tenant_id)
      .where('form_id', '=', input.form_id)
      .where('status', '=', 'pending')
      .executeTakeFirst();
    return Number(row?.c ?? 0);
  }

  /**
   * Ends the volunteer gate of every sign-up sheet link of the form by deleting its join code. Run this
   * in the transaction that deletes the form. A join code belongs to no form, so without this the code
   * on a printed sheet would go on letting new volunteers verify. The row is deleted and not only turned
   * off: the list of join links hides a sheet's code by its `stall_links` row, which goes with the form,
   * so a row that stayed would appear there as an ordinary turned-off link. The organizer links made for
   * the code go with it (ON DELETE CASCADE). A volunteer who signed up through the code keeps their
   * approval and can open no turf until staff assign one (`join_link_gone`). This module may not import
   * companion-access, so the delete is written here.
   */
  public async deleteSheetLinkGates(
    input: { tenant_id: string; form_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    const links = await trx
      .selectFrom('stall_links')
      .select('join_code_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('form_id', '=', input.form_id)
      .execute();
    const joinCodeIds = links.map((link) => String(link.join_code_id));
    if (joinCodeIds.length === 0) return;
    await trx
      .deleteFrom('campaign_join_codes')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', joinCodeIds)
      .execute();
  }

  public async getFormSubmissions(
    tenantId: string,
    formId: string,
    limit: number,
    offset: number,
  ): Promise<Record<string, unknown>[]> {
    return this.db
      .selectFrom('form_submissions')
      .leftJoin('persons', (join) =>
        join.onRef('persons.id', '=', 'form_submissions.person_id').on('persons.tenant_id', '=', tenantId),
      )
      .select([
        'form_submissions.id',
        'form_submissions.person_id',
        'form_submissions.answers',
        'form_submissions.created_at',
        'form_submissions.source',
        'form_submissions.submitted_at',
        'persons.first_name',
        'persons.last_name',
      ])
      .where('form_submissions.tenant_id', '=', tenantId)
      .where('form_submissions.form_id', '=', formId)
      .orderBy('form_submissions.created_at', 'desc')
      .orderBy('form_submissions.id', 'desc')
      .limit(limit)
      .offset(offset)
      .execute();
  }

  /** The lists a form adds its submitters to. */
  public async findTargetListIds(
    trx: Transaction<Models>,
    input: { tenant_id: string; web_form_id: string },
  ): Promise<Pick<Selectable<Models['map_web_forms_lists']>, 'list_id'>[]> {
    return (
      trx
        .selectFrom('map_web_forms_lists')
        .select('list_id')
        .where('tenant_id', '=', input.tenant_id)
        .where('web_form_id', '=', input.web_form_id)
        // One order, so that two submissions of one person cannot wait for each other.
        .orderBy('list_id')
        .execute()
    );
  }

  /**
   * Hold a form until the transaction ends, so that two staff members who save it at the same moment
   * replace its lists one after the other. Submissions are not held up: the weaker lock lets them
   * refer to the form. Does nothing when the form is gone.
   */
  public async lockForm(trx: Transaction<Models>, input: { tenant_id: string; id: string }): Promise<void> {
    await trx
      .selectFrom('web_forms')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .forNoKeyUpdate()
      .execute();
  }

  /** Those of these list ids that are lists of the workspace, with their kind and campaign. `ids` must not be empty. */
  public async findLiveListIds(
    trx: Transaction<Models>,
    input: { tenant_id: string; ids: string[] },
  ): Promise<Pick<Selectable<Models['lists']>, 'campaign_id' | 'id' | 'name' | 'object' | 'is_dynamic'>[]> {
    return trx
      .selectFrom('lists')
      .select(['campaign_id', 'id', 'name', 'object', 'is_dynamic'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
  }

  /** The campaign that a form belongs to. */
  public async findCampaignId(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string },
  ): Promise<string | undefined> {
    const form = await trx
      .selectFrom('web_forms')
      .select('campaign_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
    return form && String(form.campaign_id);
  }

  /** Remove every target list of a form. */
  public async deleteTargetLists(
    trx: Transaction<Models>,
    input: { tenant_id: string; web_form_id: string },
  ): Promise<void> {
    await trx
      .deleteFrom('map_web_forms_lists')
      .where('tenant_id', '=', input.tenant_id)
      .where('web_form_id', '=', input.web_form_id)
      .execute();
  }

  /** Give a form these target lists. `list_ids` must not be empty. */
  public async insertTargetLists(
    trx: Transaction<Models>,
    input: { tenant_id: string; web_form_id: string; list_ids: string[]; user_id: string },
  ): Promise<void> {
    await trx
      .insertInto('map_web_forms_lists')
      .values(
        input.list_ids.map((list_id) => ({
          tenant_id: input.tenant_id,
          web_form_id: input.web_form_id,
          list_id,
          createdby_id: input.user_id,
          updatedby_id: input.user_id,
        })),
      )
      .execute();
  }

  public override async getAllWithCounts(
    input: {
      tenant_id: string;
      options?: QueryParams<'web_forms'>;
    },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const options = input.options || {};
    const tenantId = input.tenant_id;
    const searchStr = this.normalizeSearch(options.searchStr);
    const filterModel = (options.filterModel ?? {}) as Record<string, { value: string } | undefined>;

    const page = resolvePageWindow(options, 100);
    const campaignId = this.campaignScope(options);

    const applyFilters = <QB extends AnyQB>(qb: QB) =>
      qb
        .where('web_forms.tenant_id', '=', tenantId)
        // Campaigns §15 — the forms page shows the active context's forms.
        .$if(campaignId !== null, (qb) => qb.where('web_forms.campaign_id', '=', campaignId))
        .$if(!!searchStr, (qb) => {
          const text = searchStr;
          return qb.where(
            sql<boolean>`(
            LOWER(web_forms.name) LIKE ${text} OR
            LOWER(web_forms.description) LIKE ${text}
          )`,
          );
        })
        .$if(!!filterModel['name']?.value, (q) =>
          q.where('web_forms.name', 'ilike', `%${escapeLike(String(filterModel['name']?.value))}%`),
        )
        .$if(!!filterModel['description']?.value, (q) =>
          q.where('web_forms.description', 'ilike', `%${escapeLike(String(filterModel['description']?.value))}%`),
        )
        .$if(!!filterModel['status']?.value, (q) => q.where('web_forms.status', '=', filterModel['status']?.value));

    const countResult = await applyFilters(this.getSelect(trx))
      .select(({ fn }) => [fn.count(sql`DISTINCT web_forms.id`).as('total')])
      .execute();

    const count = Number(countResult[0]?.['total'] || 0);

    const rows = await applyFilters(this.getSelect(trx))
      .select([
        'web_forms.id',
        'web_forms.tenant_id',
        'web_forms.campaign_id',
        'web_forms.name',
        'web_forms.description',
        'web_forms.redirect_url',
        'web_forms.target_tags',
        'web_forms.target_lists',
        'web_forms.status',
        'web_forms.createdby_id',
        'web_forms.updatedby_id',
        'web_forms.created_at',
        'web_forms.updated_at',
        'web_forms.send_confirmation',
        'web_forms.send_alert',
      ])
      .$if(!!options.sortModel?.length, (qb) =>
        (options.sortModel ?? []).reduce((acc, sort) => acc.orderBy(sql.ref(sort.colId), sort.sort), qb),
      )
      .orderBy('web_forms.id')
      .offset(page.offset)
      .limit(page.limit)
      .execute();

    const formattedRows = rows.map((row) => ({
      ...row,
      id: String(row['id']),
      target_tags: Array.isArray(row['target_tags'])
        ? row['target_tags']
        : JSON.parse(String(row['target_tags'] || '[]')),
      target_lists: Array.isArray(row['target_lists'])
        ? row['target_lists']
        : JSON.parse(String(row['target_lists'] || '[]')),
    }));

    return {
      rows: formattedRows,
      count,
    };
  }
}
