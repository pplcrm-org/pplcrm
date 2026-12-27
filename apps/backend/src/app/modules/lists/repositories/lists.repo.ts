import type { DeleteResult, Kysely, Selectable, Transaction } from 'kysely';
import type { AnyQB } from '../../../lib/base.repo';
import { fullNameSql } from '../../../lib/full-name';
import { escapeLike } from '../../../lib/like-escape';
import { sql } from 'kysely';

import type { JoinedQueryParams, QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { resolvePageWindow } from '../../../lib/paging';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { GridFilterModel } from '../../../../../../../libs/common/src';

const IN_ANOTHER_CAMPAIGN = 'Another campaign';
const NUMERIC_ID = /^\d+$/;

/** What a refresh of a smart list depends on, and when the last one ended. */
export type ListRefreshBasis = Pick<
  Selectable<Models['lists']>,
  'campaign_id' | 'definition' | 'is_dynamic' | 'last_refreshed_at' | 'object'
>;

export class ListsRepo extends BaseRepository<'lists'> {
  constructor() {
    super('lists');
  }

  /** Every list of the campaign with this name, ignoring case: people or household, static or smart. */
  public findByNameInCampaign(
    input: { tenant_id: string; campaign_id: string; name: string },
    trx?: Transaction<Models>,
  ): Promise<Pick<Selectable<Models['lists']>, 'id' | 'name' | 'object' | 'is_dynamic'>[]> {
    return this.getSelect(trx)
      .select(['id', 'name', 'object', 'is_dynamic'])
      .where('tenant_id', '=', input.tenant_id)
      .where('campaign_id', '=', input.campaign_id)
      .where(sql`lower(name)`, '=', input.name.toLowerCase())
      .orderBy('id')
      .execute();
  }

  public override async getAllWithCounts(
    input: {
      tenant_id: string;
      options?: QueryParams<'lists' | 'map_lists_persons' | 'map_lists_households' | 'authusers'>;
    },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const options: JoinedQueryParams = input.options || {};
    const tenantId = input.tenant_id;
    const searchStr = this.normalizeSearch(options.searchStr);
    const filterModel = ((options as JoinedQueryParams)?.filterModel ?? {}) as GridFilterModel;

    const page = resolvePageWindow(options, 100);
    const campaignId = this.campaignScope(options);
    // A caller limited to one campaign sees that another campaign uses the list, not what it is
    // called. Leaving the row out instead would make a used list read "Not used yet".
    const pin = this.campaignPin();
    const usedInLabel = (alias: 'nl' | 'wf') =>
      pin === null
        ? sql`${sql.ref(`${alias}.name`)}`
        : sql`CASE WHEN ${sql.ref(`${alias}.campaign_id`)} = ${pin} THEN ${sql.ref(`${alias}.name`)} ELSE ${IN_ANOTHER_CAMPAIGN} END`;

    const applyFilters = <QB extends AnyQB>(qb: QB) =>
      qb
        .leftJoin('map_lists_persons', 'map_lists_persons.list_id', 'lists.id')
        .leftJoin('map_lists_households', 'map_lists_households.list_id', 'lists.id')
        .leftJoin('authusers', 'authusers.id', 'lists.createdby_id')
        .where('lists.tenant_id', '=', tenantId)
        // Campaigns §15 — the lists page shows the active context's segments.
        .$if(campaignId !== null, (qb) => qb.where('lists.campaign_id', '=', campaignId))
        .$if(!!searchStr, (qb) => {
          const text = searchStr;
          return qb.where(
            sql<boolean>`(
              LOWER(lists.name) LIKE ${text} OR
              LOWER(lists.description) LIKE ${text} OR
              LOWER(COALESCE(authusers.first_name, '')) LIKE ${text} OR
              LOWER(COALESCE(authusers.last_name, '')) LIKE ${text} OR
              LOWER(${fullNameSql('authusers')}) LIKE ${text}
            )`,
          );
        })
        // Column filters
        .$if(!!filterModel['name']?.value, (q) =>
          q.where('lists.name', 'ilike', `%${escapeLike(String(filterModel['name']?.value))}%`),
        )
        .$if(!!filterModel['description']?.value, (q) =>
          q.where('lists.description', 'ilike', `%${escapeLike(String(filterModel['description']?.value))}%`),
        )
        .$if(!!filterModel['object']?.value || typeof filterModel['object'] === 'string', (q) => {
          const raw: unknown = filterModel['object']?.value ?? filterModel['object'];
          const v = String(raw || '')
            .trim()
            .toLowerCase();
          if (!v) return q;
          if (v === 'people' || v === 'households') return q.where('lists.object', '=', v as 'people' | 'households');
          return q.where('lists.object', '=', v as 'people' | 'households');
        })
        .$if(!!filterModel['created_by']?.value || typeof filterModel['created_by'] === 'string', (q) => {
          const raw: unknown = filterModel['created_by']?.value ?? filterModel['created_by'];
          const val = String(raw || '').trim();
          if (!val) return q;
          const isNumeric = /^\d+$/.test(val);
          if (isNumeric) {
            return q.where(
              sql<boolean>`(
                ${fullNameSql('authusers')} ILIKE ${'%' + escapeLike(val) + '%'} OR
                lists.createdby_id = ${Number(val)}
              )`,
            );
          }
          return q.where(sql<boolean>`${fullNameSql('authusers')} ILIKE ${'%' + escapeLike(val) + '%'}`);
        })
        .$if(!!filterModel['updated_at']?.value, (q) =>
          q.where(
            sql<boolean>`CAST(lists.updated_at AS TEXT) ILIKE ${'%' + escapeLike(String(filterModel['updated_at']?.value)) + '%'}`,
          ),
        );

    const countResult = await applyFilters(this.getSelect(trx))
      .select(({ fn }) => [fn.count(sql`DISTINCT lists.id`).as('total')])
      .execute();
    const count = Number(countResult[0]?.['total'] || 0);

    const rowsRaw = await applyFilters(this.getSelect(trx))
      .select(() => [
        'lists.id',
        'lists.name',
        'lists.campaign_id',
        'lists.description',
        'lists.object',
        'lists.is_dynamic',
        'lists.updated_at',
        'lists.last_refreshed_at',
        // The stored rule definition — the frontend renders it as the human
        // "DEFINITION" sentence. Must be in GROUP BY below (Postgres does not
        // infer functional dependency from lists.id here), or the aggregate
        // query fails with "column lists.definition must appear in the GROUP BY".
        'lists.definition',
        // Built-in marker (§8) — drives the row's `deletable` flag below.
        'lists.system_key',
        sql<string>`COUNT(DISTINCT map_lists_persons.person_id)`.as('people_count'),
        sql<string>`COUNT(DISTINCT map_lists_households.household_id)`.as('household_count'),
        sql<string>`CONCAT(authusers.first_name, ' ', authusers.last_name)`.as('created_by'),
        // "LAST USED IN": the most recently created consumer that references
        // this list. Newsletters, forms and teams each link through their own
        // FK-backed junction table. Each arm is tenant-scoped to lists.tenant_id;
        // the outer query is already filtered to this tenant.
        sql<string | null>`(
          SELECT c.label FROM (
            SELECT ${usedInLabel('nl')} AS label, nl.created_at AS ts
              FROM public.map_newsletters_lists mnl
              JOIN public.newsletters nl ON nl.id = mnl.newsletter_id
              WHERE mnl.list_id = lists.id AND mnl.tenant_id = lists.tenant_id
            UNION ALL
            SELECT ${usedInLabel('wf')} AS label, wf.created_at AS ts
              FROM public.map_web_forms_lists mwl
              JOIN public.web_forms wf ON wf.id = mwl.web_form_id
              WHERE mwl.list_id = lists.id AND mwl.tenant_id = lists.tenant_id
            UNION ALL
            SELECT t.name AS label, t.created_at AS ts
              FROM public.map_teams_lists mtl
              JOIN public.teams t ON t.id = mtl.team_id
              WHERE mtl.list_id = lists.id AND mtl.tenant_id = lists.tenant_id
          ) c
          ORDER BY c.ts DESC
          LIMIT 1
        )`.as('last_used_in'),
      ])
      .groupBy([
        'lists.id',
        // tenant_id is referenced by the correlated last_used_in subquery, so it
        // must be grouped too — otherwise "subquery uses ungrouped column
        // lists.tenant_id from outer query".
        'lists.tenant_id',
        'lists.name',
        'lists.campaign_id',
        'lists.description',
        'lists.object',
        'lists.is_dynamic',
        'lists.updated_at',
        'lists.last_refreshed_at',
        'lists.definition',
        'lists.system_key',
        'authusers.first_name',
        'authusers.last_name',
      ])
      .$if(!!options.sortModel?.length, (qb) => {
        const sorts = options.sortModel ?? [];
        const createdSort = sorts.find((s) => s.colId === 'created_by');
        const listSizeSort = sorts.find((s) => s.colId === 'list_size');
        const usedInSort = sorts.find((s) => s.colId === 'used_in');
        const others = sorts.filter(
          (s) => s.colId !== 'created_by' && s.colId !== 'list_size' && s.colId !== 'used_in',
        );
        let acc = qb;
        // created_by sort: sort by full name of creator
        if (createdSort) {
          acc = acc.orderBy(fullNameSql('authusers'), createdSort.sort);
        }
        // list_size sort: derived from people_count vs household_count
        if (listSizeSort) {
          acc = acc.orderBy(
            sql`CASE WHEN lists.object = 'people' THEN COUNT(DISTINCT map_lists_persons.person_id) ELSE COUNT(DISTINCT map_lists_households.household_id) END`,
            listSizeSort.sort,
          );
        }
        // used_in sort: field is a UI placeholder; sort by a stable column instead (updated_at)
        if (usedInSort) {
          acc = acc.orderBy('lists.updated_at', usedInSort.sort);
        }
        for (const s of others) acc = acc.orderBy(s.colId, s.sort);
        return acc;
      })
      .orderBy('lists.id')
      .offset(page.offset)
      .limit(page.limit)
      .execute();

    const rows = rowsRaw.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      object: r.object,
      is_dynamic: r.is_dynamic,
      updated_at: r.updated_at,
      last_refreshed_at: r.last_refreshed_at,
      definition: r.definition,
      system_key: r.system_key ?? null,
      // The datagrid's generic non-deletable guard reads `deletable` (same
      // contract as tags): it drops the row from bulk delete and blocks
      // renaming it inline. Built-in lists (§8) are the only false here.
      deletable: r.system_key == null,
      // MEMBERS: the real snapshot/refreshed member count, tabular for both
      // smart and static lists (smart lists persist members after each refresh).
      list_size: r.object === 'people' ? Number(r.people_count) : Number(r.household_count),
      last_used_in: r.last_used_in ?? null,
      used_in: 0,
      created_by: r.created_by,
    }));

    return { rows, count };
  }

  /**
   * Refuse rules that filter by a list of a campaign other than the caller's. The rules of a smart list
   * are run again later by a job, which has no caller to follow, so they are checked when they are saved.
   */
  public async assertRuleListWithinPin(tenantId: string, definition: { listId?: string } | null | undefined) {
    const listId = definition?.listId;
    if (!listId || !NUMERIC_ID.test(listId)) return;
    await this.assertWithinPin({ tenant_id: tenantId, ids: [listId] });
  }

  /** The list with this name, limited to one campaign when `pin` is set. */
  public async findIdByName(
    tenantId: string,
    name: string,
    campaignId: string,
  ): Promise<Pick<Selectable<Models['lists']>, 'id'> | undefined> {
    return this.db
      .selectFrom('lists')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('name', '=', name)
      .where('campaign_id', '=', campaignId)
      .executeTakeFirst();
  }

  /** The rules of one list as they are stored now; undefined when the list no longer exists. */
  public findRefreshBasis(input: { tenant_id: string; id: string }): Promise<ListRefreshBasis | undefined> {
    return this.refreshBasisQuery(this.db, input).executeTakeFirst();
  }

  /**
   * As `findRefreshBasis`, and locks the list until the transaction ends. A second refresh, and a change
   * or a deletion of the list, wait. Adding a member, which only refers to the list, does not.
   */
  public lockRefreshBasis(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string },
  ): Promise<ListRefreshBasis | undefined> {
    return this.refreshBasisQuery(trx, input).forNoKeyUpdate().executeTakeFirst();
  }

  /** Record who changed a list, and when, for a change to its members and not to the list row itself. */
  public async markChanged(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string; user_id: string },
  ): Promise<void> {
    await trx
      .updateTable('lists')
      .set({ updated_at: new Date(), updatedby_id: input.user_id })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  private refreshBasisQuery(db: Kysely<Models>, input: { tenant_id: string; id: string }) {
    return db
      .selectFrom('lists')
      .select(['campaign_id', 'definition', 'is_dynamic', 'last_refreshed_at', 'object'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id);
  }

  /** Which of these lists are smart lists of people: the ones whose saved members can be out of date. */
  public async findSmartPeopleListIds(tenantId: string, ids: string[]): Promise<string[]> {
    if (ids.length === 0) return [];
    const rows = await this.db
      .selectFrom('lists')
      .select('id')
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', ids)
      .where('object', '=', 'people')
      .where('is_dynamic', '=', true)
      .execute();
    return rows.map((row) => String(row.id));
  }

  /** One list's name and built-in key (null for a list a user made). */
  public async findNameAndSystemKey(
    tenantId: string,
    id: string,
  ): Promise<Pick<Selectable<Models['lists']>, 'name' | 'system_key'> | undefined> {
    return this.db
      .selectFrom('lists')
      .select(['name', 'system_key'])
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
  }

  /** The names of the built-in lists among these ids. */
  public async findSystemListNames(
    tenantId: string,
    ids: string[],
  ): Promise<Pick<Selectable<Models['lists']>, 'name'>[]> {
    return this.db
      .selectFrom('lists')
      .select(['name'])
      .where('tenant_id', '=', tenantId)
      .where('id', 'in', ids)
      .where('system_key', 'is not', null)
      .execute();
  }

  /** Delete these list rows in the caller's transaction (membership rows are deleted separately). */
  public async deleteByIds(trx: Transaction<Models>, tenantId: string, ids: string[]): Promise<DeleteResult[]> {
    return trx.deleteFrom('lists').where('tenant_id', '=', tenantId).where('id', 'in', ids).execute();
  }

  public async getHouseholdsByListId(
    input: { tenant_id: string; list_id: string },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const campaignId = this.campaignPin();
    const qb = this.getSelect(trx)
      .innerJoin('map_lists_households as mlh', 'mlh.list_id', 'lists.id')
      .innerJoin('households', 'households.id', 'mlh.household_id')
      .where('lists.tenant_id', '=', input.tenant_id)
      .where('lists.id', '=', input.list_id)
      .$if(campaignId !== null, (b) => b.where('lists.campaign_id', '=', campaignId));

    const countResult = await qb
      .select(({ fn }) => [fn.count(sql`DISTINCT households.id`).as('total')])
      .executeTakeFirst();
    const total = countResult?.total;

    // Bounded by the standard page window (finding: this endpoint returned every member with no
    // LIMIT — a 100k-person list serialized tens of MB into one tRPC response). No caller pages
    // today, so the default window applies; `count` already carries the true total.
    const page = resolvePageWindow(undefined);
    const rows = await qb
      .select([
        'households.id',
        'households.street1',
        'households.street_num',
        'households.city',
        'households.state',
        'households.zip',
      ])
      .groupBy([
        'households.id',
        'households.street1',
        'households.street_num',
        'households.city',
        'households.state',
        'households.zip',
      ])
      .orderBy('households.id')
      .limit(page.limit)
      .execute();

    return { rows, count: Number(total || 0) };
  }

  public async getPersonsByListId(
    input: { tenant_id: string; list_id: string },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const campaignId = this.campaignPin();
    const qb = this.getSelect(trx)
      .innerJoin('map_lists_persons as mlp', 'mlp.list_id', 'lists.id')
      .innerJoin('persons', 'persons.id', 'mlp.person_id')
      .leftJoin('households', 'households.id', 'persons.household_id')
      .where('lists.tenant_id', '=', input.tenant_id)
      .where('lists.id', '=', input.list_id)
      .$if(campaignId !== null, (b) => b.where('lists.campaign_id', '=', campaignId));

    const countResult2 = await qb
      .select(({ fn }) => [fn.count(sql`DISTINCT persons.id`).as('total')])
      .executeTakeFirst();
    const total = countResult2?.total;

    // Same bound as getHouseholdsByListId above — never the whole membership in one response.
    const page = resolvePageWindow(undefined);
    const rows = await qb
      .select([
        'persons.id',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
        'persons.mobile',
        'persons.household_id',
        'households.city',
        'households.state',
        'households.street1',
        'households.street_num',
        'households.zip',
      ])
      .groupBy([
        'persons.id',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
        'persons.mobile',
        'persons.household_id',
        'households.city',
        'households.state',
        'households.street1',
        'households.street_num',
        'households.zip',
      ])
      .orderBy('persons.id')
      .limit(page.limit)
      .execute();

    return { rows, count: Number(total || 0) };
  }
}
