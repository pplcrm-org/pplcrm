import type { Expression, RawBuilder, ReferenceExpression, Transaction, Selectable } from 'kysely';
import type { AnyQB } from '../../../lib/base.repo';
import { escapeLike } from '../../../lib/like-escape';
import { sql } from 'kysely';

import type { JoinedQueryParams, QueryParams } from '../../../lib/base.repo';
import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { BaseRepository } from '../../../lib/base.repo';
import { assertLabelsNotExcluded, labelExists } from '../../../lib/newsletter-audience';
import { resolvePageWindow } from '../../../lib/paging';
import {
  ISSUE_RULE_FIELDS,
  TAG_RULE_FIELDS,
  isJsonObject,
  normalizeLabelName,
  rewriteLabelRules,
} from '../../../lib/tag-rules';
import { resolveSeatSetId } from '../../households/electoral-areas';
import type {
  Models,
  OperationDataType,
  TypeId,
  TypeTenantId,
} from '../../../../../../../libs/common/src/lib/kysely.models';

const TAG_GONE_MESSAGE =
  'One of the two tags no longer exists. It may have been merged or deleted already. Reload the page and try again.';

/** Row shape for the §9.1/§9.2 admin pages (Tags admin / Issues admin). Not paginated —
 * tag/issue vocabularies are small (dozens, not thousands), so the admin page fetches
 * the whole list in one round trip and does its own client-side sentence/callout math. */
export interface TagAdminRow {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  deletable: boolean;
  type: 'tag' | 'issue';
  created_at: Date;
  created_by_name: string | null;
  use_count_people: number;
  use_count_households: number;
  last_applied_at: Date | null;
  /** New applications (person or household) in the trailing 30 days. Always >= 0 — there is
   * no removal-history table, so this approximates "trend" as new activity only. See
   * pplcrm-forms/pplcrm-trpc-backend skills note on `user_activity` if that ever changes. */
  recent_applications_30d: number;
  /**
   * The most common electoral area among the tagged people's households, read from
   * `household_districts` (one row per household per boundary set) rather than from a fixed
   * `households.ward` column. Areas are ranked inside ONE boundary set — the calling campaign's
   * own seat set when `getAdminList` is given a campaign (the same resolution the grids use,
   * `resolveSeatSetId`), otherwise the workspace's primary set (a seat-area set first, then the
   * set covering the most households) — because a household sits in several boundaries at once
   * and mixing sets would rank a riding against a precinct. Null when the workspace has no
   * boundary data yet.
   *
   * The property is still called `top_ward` because the Issues admin page reads that key; only the
   * column HEADING is jurisdiction-aware. Renaming it is a coordinated frontend change.
   */
  top_ward: string | null;
}

export class TagsRepo extends BaseRepository<'tags'> {
  constructor() {
    super('tags');
  }

  private lowercaseRow<R extends OperationDataType<'tags', 'insert' | 'update'>>(row: R): R {
    if (row && typeof row.name === 'string') {
      return {
        ...row,
        name: row.name.toLowerCase().trim(),
      };
    }
    return row;
  }

  public override async add(input: { row: OperationDataType<'tags', 'insert'> }, trx?: Transaction<Models>) {
    return super.add({ row: this.lowercaseRow(input.row) }, trx);
  }

  public override async addMany(input: { rows: OperationDataType<'tags', 'insert'>[] }, trx?: Transaction<Models>) {
    return super.addMany({ rows: input.rows.map((row) => this.lowercaseRow(row)) }, trx);
  }

  public override async addOrGet<K extends keyof Models['tags'] & string>(
    input: {
      row: OperationDataType<'tags', 'insert'>;
      onConflictColumn: K;
    },
    trx?: Transaction<Models>,
  ): Promise<Selectable<Models['tags']> | undefined> {
    const row = this.lowercaseRow(input.row);
    const type = row.type ?? 'tag';
    const insertResult = await this.getInsert(trx)
      .values(row)
      .onConflict((oc) => oc.columns(['tenant_id', 'name', 'type']).doNothing())
      .returningAll()
      .executeTakeFirst();

    if (insertResult) return insertResult as unknown as Selectable<Models['tags']>;

    return this.getSelect(trx)
      .selectAll()
      .where('tenant_id', '=', row.tenant_id)
      .where('name', '=', row.name)
      .where('type', '=', type)
      .executeTakeFirst();
  }

  public override async update(
    input: {
      tenant_id: TypeTenantId<'tags'>;
      id: TypeId<'tags'>;
      row: OperationDataType<'tags', 'update'>;
    },
    trx?: Transaction<Models>,
  ) {
    return super.update(
      {
        tenant_id: input.tenant_id,
        id: input.id,
        row: this.lowercaseRow(input.row),
      },
      trx,
    );
  }

  public override getAll(
    input: {
      tenant_id: TypeTenantId<'tags'>;
      options?: QueryParams<'tags'> & { type?: 'tag' | 'issue' };
    },
    trx?: Transaction<Models>,
  ) {
    let query = this.getSelectWithColumns(input.options, trx);
    query = query.where('tenant_id', '=', input.tenant_id);
    const type = input.options?.type;
    if (type) {
      query = query.where('type', '=', type);
    }
    return this.withStableOrder(query, input.options).execute();
  }

  public override async deleteMany(input: { tenant_id: TypeTenantId<'tags'>; ids: TypeId<'tags'>[] }) {
    return await this.transaction().execute(async (trx) => {
      if (!input.ids.length) return false;

      // Past imports no longer name the tag. Before the tags are locked: a running import locks its own
      // row before it adds tags, so the other order could end in a deadlock.
      await trx
        .updateTable('data_imports')
        .set({ tag_id: null })
        .where('tenant_id', '=', input.tenant_id)
        .where('tag_id', 'in', (eb) =>
          eb
            .selectFrom('tags')
            .select('tags.id')
            .where('tags.tenant_id', '=', input.tenant_id)
            .where('tags.id', 'in', input.ids)
            .where('tags.deletable', '=', true),
        )
        .execute();

      const deletableRows = await trx
        .selectFrom(this.table)
        .select(['id', 'name', 'type'])
        .where('tenant_id', '=', input.tenant_id)
        .where('id', 'in', input.ids)
        .where('deletable', '=', true)
        .orderBy('id')
        .forUpdate()
        .execute();

      if (!deletableRows.length) return false;

      const deletableIds = deletableRows.map((row) => row.id);
      await assertLabelsNotExcluded(trx, { tenant_id: input.tenant_id, labels: deletableRows });

      await trx
        .deleteFrom('map_households_tags')
        .where('tag_id', 'in', deletableIds)
        .where('tenant_id', '=', input.tenant_id)
        .execute();
      await trx
        .deleteFrom('map_peoples_tags')
        .where('tag_id', 'in', deletableIds)
        .where('tenant_id', '=', input.tenant_id)
        .execute();

      const result = await trx
        .deleteFrom(this.table)
        .where('id', 'in', deletableIds)
        .where('tenant_id', '=', input.tenant_id)
        .executeTakeFirst();

      return Number(result?.numDeletedRows ?? 0) > 0;
    });
  }

  public override async getAllWithCounts(
    input: {
      tenant_id: string;
      options?: QueryParams<'persons' | 'households' | 'tags' | 'map_peoples_tags' | 'map_households_tags'> & {
        type?: 'tag' | 'issue';
      };
    },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const options: JoinedQueryParams & { type?: 'tag' | 'issue' } = input.options || {};
    const tenantId = input.tenant_id;
    const searchStr = this.normalizeSearch(options.searchStr);
    const filterModel = (options.filterModel ?? {}) as Record<string, { value: unknown } | undefined>;
    const type = options.type;

    // Pagination defaults
    const page = resolvePageWindow(options, 100);

    // Shared filter/search logic for both queries
    const applyFilters = <QB extends AnyQB>(qb: QB) =>
      qb
        .where('tags.tenant_id', '=', tenantId)
        .$if(!!type, (qb) => qb.where('tags.type', '=', type ?? 'tag'))
        .$if(!!searchStr, (qb) => {
          const text = searchStr;
          return qb.where(
            sql<boolean>`(
            LOWER(tags.name) LIKE ${text} OR
            LOWER(tags.description) LIKE ${text}
          )`,
          );
        })
        .$if(!!filterModel['name']?.value, (q) =>
          q.where('tags.name', 'ilike', `%${escapeLike(String(filterModel['name']?.value))}%`),
        )
        .$if(!!filterModel['description']?.value, (q) =>
          q.where('tags.description', 'ilike', `%${escapeLike(String(filterModel['description']?.value))}%`),
        )
        .$if(!!filterModel['deletable']?.value || typeof filterModel['deletable'] === 'string', (q) => {
          const raw = filterModel['deletable']?.value ?? filterModel['deletable'];
          const v = String(raw || '')
            .trim()
            .toLowerCase();
          if (v === 'true' || v === '1' || v === 'yes') return q.where('tags.deletable', '=', true);
          if (v === 'false' || v === '0' || v === 'no') return q.where('tags.deletable', '=', false);
          return q;
        });

    // Count query (with filters/search)
    const countResult = await applyFilters(this.getSelect(trx))
      .select(({ fn }) => [fn.countAll().as('total')])
      .execute();

    const count = Number(countResult[0]?.['total'] || 0);

    // Data query (with filters/search, sorting, pagination). Each use count is its own correlated
    // subquery: joining both mapping tables pairs every tagged person with every tagged household,
    // and both counts then come out as the product of the two.
    const rows = await applyFilters(this.getSelect(trx))
      .select((eb) => [
        'tags.id',
        'tags.name',
        'tags.description',
        'tags.color',
        'tags.deletable',
        'tags.type',
        eb
          .selectFrom('map_peoples_tags')
          .select((e) => e.fn.countAll().as('cnt'))
          .whereRef('map_peoples_tags.tag_id', '=', 'tags.id')
          .where('map_peoples_tags.tenant_id', '=', tenantId)
          .as('use_count_people'),
        eb
          .selectFrom('map_households_tags')
          .select((e) => e.fn.countAll().as('cnt'))
          .whereRef('map_households_tags.tag_id', '=', 'tags.id')
          .where('map_households_tags.tenant_id', '=', tenantId)
          .as('use_count_households'),
      ])
      .$if(!!options.sortModel?.length, (qb) =>
        (options.sortModel ?? []).reduce(
          (acc, sort) => acc.orderBy(sort.colId as ReferenceExpression<any, any>, sort.sort),
          qb,
        ),
      )
      .orderBy('tags.id')
      .offset(page.offset)
      .limit(page.limit)
      .execute();

    return {
      rows,
      count,
    };
  }

  public getIdByName(input: { tenant_id: string; name: string; type?: 'tag' | 'issue' }, trx?: Transaction<Models>) {
    let q = this.getSelect(trx)
      .select('id')
      .where('name', '=', input.name.toLowerCase().trim())
      .where('tenant_id', '=', input.tenant_id);
    if (input.type) {
      q = q.where('type', '=', input.type);
    }
    return q.executeTakeFirst();
  }

  public findByNameAndType(
    input: { tenant_id: string; name: string; type: 'tag' | 'issue' },
    trx?: Transaction<Models>,
  ) {
    return this.getSelect(trx)
      .select(['name'])
      .where('tenant_id', '=', input.tenant_id)
      .where('name', 'ilike', escapeLike(input.name) + '%')
      .where('type', '=', input.type)
      .limit(3)
      .execute();
  }

  /**
   * The full §9.1 (Tags admin) / §9.2 (Issues admin) list: one round trip with counts,
   * last-applied timestamp, creator name, 30-day new-application count (the "trend" proxy —
   * see `TagAdminRow.recent_applications_30d`), and the most common electoral area among tagged
   * people's households. CTEs over raw SQL rather than the query builder because of the window
   * function (top area) and multi-table aggregation; every branch is tenant-scoped.
   */
  public async getAdminList(input: {
    tenant_id: string;
    type: 'tag' | 'issue';
    campaignId?: string | null;
  }): Promise<TagAdminRow[]> {
    // Which boundary set the top-area column ranks inside. With a campaign, the same resolution
    // rule the grid columns use (`resolveSeatSetId`) — its own seat map — so the ranking matches
    // the campaign-worded column heading. Without one, null, and the SQL below falls back to the
    // campaign-free choice: a seat-area set first, then the set covering the most households.
    const campaignSetId = input.campaignId ? await resolveSeatSetId(this.db, input.tenant_id, input.campaignId) : null;
    const rows = await sql<{
      id: string;
      name: string;
      description: string | null;
      color: string | null;
      deletable: boolean;
      type: 'tag' | 'issue';
      created_at: Date;
      created_by_name: string | null;
      use_count_people: string | number;
      use_count_households: string | number;
      last_applied_at: Date | null;
      recent_applications_30d: string | number;
      top_ward: string | null;
    }>`
      WITH base AS (
        SELECT t.id, t.name, t.description, t.color, t.deletable, t.type, t.created_at,
               NULLIF(TRIM(CONCAT_WS(' ', au.first_name, au.last_name)), '') AS created_by_name
        FROM tags t
        LEFT JOIN authusers au ON au.id = t.createdby_id
        WHERE t.tenant_id = ${input.tenant_id} AND t.type = ${input.type}
      ),
      people_counts AS (
        SELECT tag_id, count(*) AS cnt, max(created_at) AS last_applied
        FROM map_peoples_tags WHERE tenant_id = ${input.tenant_id} GROUP BY tag_id
      ),
      household_counts AS (
        SELECT tag_id, count(*) AS cnt, max(created_at) AS last_applied
        FROM map_households_tags WHERE tenant_id = ${input.tenant_id} GROUP BY tag_id
      ),
      recent_30d AS (
        SELECT tag_id, count(*) AS cnt FROM (
          SELECT tag_id, created_at FROM map_peoples_tags WHERE tenant_id = ${input.tenant_id}
          UNION ALL
          SELECT tag_id, created_at FROM map_households_tags WHERE tenant_id = ${input.tenant_id}
        ) recent
        WHERE created_at >= now() - interval '30 days'
        GROUP BY tag_id
      ),
      -- One boundary set to rank inside. A household is in several boundaries at once (a riding
      -- AND a ward AND a precinct), so ranking across all of them would compare areas that are
      -- not comparable. The campaign's own seat set wins when one was resolved above; otherwise
      -- prefer a seat-area set, then the set covering the most households.
      primary_set AS (
        SELECT COALESCE(
          ${campaignSetId}::bigint,
          (SELECT hd.set_id
           FROM household_districts hd
           JOIN boundary_sets bs ON bs.id = hd.set_id AND bs.tenant_id = hd.tenant_id
           WHERE hd.tenant_id = ${input.tenant_id}
           GROUP BY hd.set_id, bs.role
           ORDER BY (bs.role = 'seat_area') DESC, count(*) DESC, hd.set_id
           LIMIT 1)
        ) AS set_id
      ),
      ranked_area AS (
        SELECT mpt.tag_id, hd.name AS area, count(*) AS cnt,
               row_number() OVER (PARTITION BY mpt.tag_id ORDER BY count(*) DESC, hd.name) AS rn
        FROM map_peoples_tags mpt
        JOIN persons p ON p.id = mpt.person_id AND p.tenant_id = mpt.tenant_id
        JOIN household_districts hd ON hd.household_id = p.household_id AND hd.tenant_id = p.tenant_id
        WHERE mpt.tenant_id = ${input.tenant_id}
          AND hd.set_id = (SELECT set_id FROM primary_set)
          AND hd.name <> ''
        GROUP BY mpt.tag_id, hd.name
      ),
      top_area AS (
        SELECT tag_id, area FROM ranked_area WHERE rn = 1
      )
      SELECT
        base.id, base.name, base.description, base.color, base.deletable, base.type, base.created_at,
        base.created_by_name,
        COALESCE(people_counts.cnt, 0) AS use_count_people,
        COALESCE(household_counts.cnt, 0) AS use_count_households,
        GREATEST(people_counts.last_applied, household_counts.last_applied) AS last_applied_at,
        COALESCE(recent_30d.cnt, 0) AS recent_applications_30d,
        top_area.area AS top_ward
      FROM base
      LEFT JOIN people_counts ON people_counts.tag_id = base.id
      LEFT JOIN household_counts ON household_counts.tag_id = base.id
      LEFT JOIN recent_30d ON recent_30d.tag_id = base.id
      LEFT JOIN top_area ON top_area.tag_id = base.id
      ORDER BY COALESCE(people_counts.cnt, 0) DESC, base.name ASC
    `.execute(this.db);

    return rows.rows.map((r) => ({
      id: String(r.id),
      name: r.name,
      description: r.description,
      color: r.color,
      deletable: r.deletable,
      type: r.type,
      created_at: r.created_at,
      created_by_name: r.created_by_name,
      use_count_people: Number(r.use_count_people),
      use_count_households: Number(r.use_count_households),
      last_applied_at: r.last_applied_at,
      recent_applications_30d: Number(r.recent_applications_30d),
      top_ward: r.top_ward,
    }));
  }

  /** §9.2 Issues admin sentence wants unique PEOPLE, not total applications ("2,148 people
   * shared what they care about" — a person with 3 issues counts once, unlike the Tags admin
   * sentence's "applications" total which counts every application). */
  public async countDistinctPeople(input: { tenant_id: string; type: 'tag' | 'issue' }): Promise<number> {
    const result = await this.db
      .selectFrom('map_peoples_tags')
      .innerJoin('tags', (join) =>
        join
          .onRef('tags.id', '=', 'map_peoples_tags.tag_id')
          .onRef('tags.tenant_id', '=', 'map_peoples_tags.tenant_id'),
      )
      .select(({ fn }) => [fn.count(sql`DISTINCT map_peoples_tags.person_id`).as('cnt')])
      .where('map_peoples_tags.tenant_id', '=', input.tenant_id)
      .where('tags.type', '=', input.type)
      .executeTakeFirst();
    return Number(result?.cnt ?? 0);
  }

  /**
   * Rename a tag/issue in place and propagate the new name everywhere it's referenced by
   * value rather than by id: `web_forms.target_tags` (tags only — forms don't use issues),
   * `newsletters.segments` (tags and issues) and `lists.definition` (the dynamic-list
   * query-builder options; tags live under `.tags`, issues under `.issues`). Footer contract (spec §9.1): "Renames and merges apply everywhere
   * a tag is referenced — people, lists, automations and forms — in one pass." `map_peoples_tags`
   * / `map_households_tags` reference tags by id already, so they need no propagation on rename.
   * Automations hold the tag id too (`workflows.trigger_event_id` for the `tag_added` trigger,
   * `workflow_steps.config.tag_id` for the `add_tag` step), so a rename updates only the copy of
   * the name kept in the step's config. A merge moves the ids: see `mergeTags`.
   */
  public async renameTag(input: {
    tenant_id: string;
    id: string;
    new_name: string;
    user_id: string;
  }): Promise<Selectable<Models['tags']> | undefined> {
    return this.transaction().execute(async (trx) => {
      const existing = await this.getSelect(trx)
        .selectAll()
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', input.id)
        .executeTakeFirst();
      if (!existing) return undefined;

      const newName = input.new_name.toLowerCase().trim();
      if (newName === existing.name) return existing;

      const updated = await this.update(
        {
          tenant_id: input.tenant_id as TypeTenantId<'tags'>,
          id: input.id as TypeId<'tags'>,
          row: { name: newName, updatedby_id: input.user_id } as OperationDataType<'tags', 'update'>,
        },
        trx,
      );

      // `tags.type` is a `text` column (no DB CHECK constraint); it is only written when a tag is added,
      // and AddTagObj restricts it to 'tag' | 'issue', so this narrowing reflects that invariant.
      await this.propagateNameChange(trx, input.tenant_id, existing.type as 'tag' | 'issue', existing.name, newName);

      // The step keeps a copy of the name to show in the automation's summary.
      await this.repointAddTagSteps(trx, input.tenant_id, input.id, { id: input.id, name: newName });

      // `update()` returns `0` only when the row is empty (base.repo.ts) — never here, since we
      // always pass `name`/`updatedby_id`. Narrow it away so the return type stays honest.
      return typeof updated === 'number' ? undefined : updated;
    });
  }

  /**
   * The id of each tag, keyed by the name given, which must be in lower case. A tag that is missing is
   * added. `remembered` holds the ids an import found for its earlier rows: they are used as long as the
   * tag exists, so a tag renamed while the file is read stays one tag. The tags are taken in one order,
   * so that two imports with the same new tags wait for each other. Must run in a transaction.
   */
  public async findOrAddAll(
    trx: Transaction<Models>,
    input: { tenant_id: string; user_id: string; names: Iterable<string>; remembered: ReadonlyMap<string, string> },
  ): Promise<Map<string, string>> {
    const { tenant_id, user_id, remembered } = input;
    const names = [...new Set(input.names)].sort();
    const knownIds = names.flatMap((name) => remembered.get(name) ?? []);
    // Locked against deletion until this transaction ends.
    const existing = knownIds.length
      ? await this.getSelect(trx)
          .select('id')
          .where('tenant_id', '=', tenant_id)
          .where('id', 'in', knownIds)
          .orderBy('id')
          .forKeyShare()
          .execute()
      : [];
    const existingIds = new Set(existing.map((tag) => String(tag.id)));

    const idByName = new Map<string, string>();
    for (const name of names) {
      const known = remembered.get(name);
      if (known !== undefined && existingIds.has(known)) {
        idByName.set(name, known);
        continue;
      }
      const row = { name, tenant_id, deletable: true, createdby_id: user_id, updatedby_id: user_id };
      const tag = await this.addOrGet({ row, onConflictColumn: 'name' }, trx);
      if (tag) idByName.set(name, String(tag.id));
    }
    return idByName;
  }

  /**
   * Merge `source_id` into `target_id` (spec §9.1 "Move everyone to"): every person/household
   * carrying the source tag ends up carrying the target tag instead (fills, never duplicates —
   * a record that already has both just keeps one row), the source's name is replaced by the
   * target's name everywhere it was referenced by value, automations that name the source by id
   * name the target instead, and the source tag row is deleted. The people who are moved do not
   * start `tag_added` automations.
   * Both tags must be the same `type` and the source must be `deletable` (protects seeded
   * system tags/issues from being merged away, same guard as delete).
   */
  public async mergeTags(input: {
    tenant_id: string;
    source_id: string;
    target_id: string;
    user_id: string;
  }): Promise<Selectable<Models['tags']> | undefined> {
    if (input.source_id === input.target_id) {
      throw new BadRequestError('Choose two different tags to merge.');
    }

    return this.transaction().execute(async (trx) => {
      // The merges of one workspace take turns, so that each one reads what the one before it left. Two
      // that share a tag could otherwise move people, forms or automations to a tag the other deletes.
      // Only merges take this lock, and first of all, so it holds nothing else up.
      await sql`SELECT pg_advisory_xact_lock(hashtext(${`tag-merge:${input.tenant_id}`}))`.execute(trx);

      const [source, target] = await Promise.all([
        this.getSelect(trx)
          .selectAll()
          .where('tenant_id', '=', input.tenant_id)
          .where('id', '=', input.source_id)
          .executeTakeFirst(),
        this.getSelect(trx)
          .selectAll()
          .where('tenant_id', '=', input.tenant_id)
          .where('id', '=', input.target_id)
          .executeTakeFirst(),
      ]);

      if (!source || !target) {
        throw new NotFoundError(TAG_GONE_MESSAGE);
      }
      if (source.type !== target.type) {
        throw new BadRequestError('A tag and an issue can’t be merged with each other.');
      }
      if (!source.deletable) {
        throw new BadRequestError('This tag is protected and cannot be merged away.');
      }

      // Automations, whatever their status. The trigger type has to match: the same column holds
      // form, event and list ids for other triggers. Before the tag rows: a running automation holds its
      // own row while its steps add tags, so changing it afterwards could end in a deadlock.
      await trx
        .updateTable('workflows')
        .set({ trigger_event_id: String(input.target_id) })
        .where('tenant_id', '=', input.tenant_id)
        .where('trigger_type', '=', 'tag_added')
        .where('trigger_event_id', '=', String(input.source_id))
        .execute();
      await this.repointAddTagSteps(trx, input.tenant_id, input.source_id, { id: input.target_id, name: target.name });

      // Stops the kept tag from being deleted meanwhile. Requests that add this tag are not held up.
      const kept = await this.getSelect(trx)
        .select('id')
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', input.target_id)
        .forKeyShare()
        .executeTakeFirst();
      if (!kept) throw new NotFoundError(TAG_GONE_MESSAGE);

      await this.moveTagAssignments(trx, input);

      // Historical imports still labeled by the source tag now point at the survivor.
      await trx
        .updateTable('data_imports')
        .set({ tag_id: input.target_id })
        .where('tag_id', '=', input.source_id)
        .where('tenant_id', '=', input.tenant_id)
        .execute();

      // Same invariant as renameTag() above — `type` is enum-shaped by the write paths, not the column.
      await this.propagateNameChange(trx, input.tenant_id, source.type as 'tag' | 'issue', source.name, target.name);

      // Waits for the requests that are adding the source tag now, and moves the rows they wrote. Without
      // it those rows were deleted with the tag. Only here, after everything else: an import locks its
      // own row, changed above, before it adds tags, so holding the tag earlier could end in a deadlock.
      const removed = await this.getSelect(trx)
        .select('id')
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', input.source_id)
        .forUpdate()
        .executeTakeFirst();
      if (!removed) throw new NotFoundError(TAG_GONE_MESSAGE);
      await this.moveTagAssignments(trx, input);

      await trx.deleteFrom('tags').where('tenant_id', '=', input.tenant_id).where('id', '=', input.source_id).execute();

      return target;
    });
  }

  /** Gives every person and household that has the source tag the target tag instead. */
  private async moveTagAssignments(
    trx: Transaction<Models>,
    input: { tenant_id: string; source_id: string; target_id: string; user_id: string },
  ): Promise<void> {
    // Set-based, NOT the fetch-diff-insert-loop shape `mergePersons` uses: a person merge touches one
    // record's few associations, but a tag can sit on tens of thousands of people, and the loop shape
    // executed one INSERT round-trip per person inside this transaction — minutes of lock-holding on
    // the mapping table while the request timed out. Here no ids ever leave the database.
    // The rows added are exactly the rows deleted, in one statement: a row that another request saves
    // in between stays for the second call. A record that has the target tag, or is getting it from
    // another request, keeps one row.
    await trx
      .with('moved', (db) =>
        db
          .deleteFrom('map_peoples_tags')
          .where('tenant_id', '=', input.tenant_id)
          .where('tag_id', '=', input.source_id)
          .returning('person_id'),
      )
      .insertInto('map_peoples_tags')
      .columns(['tenant_id', 'person_id', 'tag_id', 'createdby_id', 'updatedby_id'])
      .expression((from) =>
        from
          .selectFrom('moved')
          .select((eb) => [
            eb.val(input.tenant_id).as('tenant_id'),
            eb.ref('moved.person_id').as('person_id'),
            eb.val(input.target_id).as('tag_id'),
            eb.val(input.user_id).as('createdby_id'),
            eb.val(input.user_id).as('updatedby_id'),
          ]),
      )
      .onConflict((oc) => oc.columns(['tenant_id', 'person_id', 'tag_id']).doNothing())
      .execute();
    await trx
      .with('moved', (db) =>
        db
          .deleteFrom('map_households_tags')
          .where('tenant_id', '=', input.tenant_id)
          .where('tag_id', '=', input.source_id)
          .returning('household_id'),
      )
      .insertInto('map_households_tags')
      .columns(['tenant_id', 'household_id', 'tag_id', 'createdby_id', 'updatedby_id'])
      .expression((from) =>
        from
          .selectFrom('moved')
          .select((eb) => [
            eb.val(input.tenant_id).as('tenant_id'),
            eb.ref('moved.household_id').as('household_id'),
            eb.val(input.target_id).as('tag_id'),
            eb.val(input.user_id).as('createdby_id'),
            eb.val(input.user_id).as('updatedby_id'),
          ]),
      )
      .onConflict((oc) => oc.columns(['tenant_id', 'household_id', 'tag_id']).doNothing())
      .execute();
  }

  /** Makes every `add_tag` automation step that names the tag `fromId` name `to` instead. */
  private async repointAddTagSteps(
    trx: Transaction<Models>,
    tenant_id: string,
    fromId: string,
    to: { id: string; name: string },
  ): Promise<void> {
    await sql`
      UPDATE workflow_steps
      SET config = config || jsonb_build_object('tag_id', ${to.id}::text, 'tag_name', ${to.name}::text)
      WHERE tenant_id = ${tenant_id} AND kind = 'add_tag' AND config ->> 'tag_id' = ${fromId}::text
    `.execute(trx);
  }

  /** Replace `oldName` with `newName` inside the JSON-by-value reference points. De-duplicates
   * the array in the same pass (a merge can otherwise leave `[donor, donor]` if a record already
   * had the target name spelled the same way as the renamed source). */
  private async propagateNameChange(
    trx: Transaction<Models>,
    tenant_id: string,
    type: 'tag' | 'issue',
    oldName: string,
    newName: string,
  ): Promise<void> {
    // Forms and lists match a name whatever its capital letters, so they are searched the same way.
    const oldLabel = normalizeLabelName(oldName);
    if (type === 'tag') {
      await sql`
        UPDATE web_forms
        SET target_tags = (
          SELECT COALESCE(jsonb_agg(DISTINCT elem), '[]'::jsonb)
          FROM (
            SELECT CASE WHEN lower(btrim(value)) = ${oldLabel} THEN ${newName} ELSE value END AS elem
            FROM jsonb_array_elements_text(target_tags)
          ) sub
        )
        WHERE tenant_id = ${tenant_id} AND ${namesLabel(sql.ref('target_tags'), oldLabel)}
      `.execute(trx);
    }
    await this.renameInsideNewsletters(trx, tenant_id, type, oldName, newName);

    const definitionKey = type === 'tag' ? 'tags' : 'issues';
    await sql`
      UPDATE lists
      SET definition = jsonb_set(
        definition,
        ARRAY[${definitionKey}]::text[],
        (
          SELECT COALESCE(jsonb_agg(DISTINCT elem), '[]'::jsonb)
          FROM (
            SELECT CASE WHEN lower(btrim(value)) = ${oldLabel} THEN ${newName} ELSE value END AS elem
            FROM jsonb_array_elements_text(definition -> ${definitionKey})
          ) sub
        )
      )
      WHERE tenant_id = ${tenant_id}
        AND ${namesLabel(sql`definition -> ${definitionKey}`, oldLabel)}
    `.execute(trx);

    await this.renameInsideListRules(trx, tenant_id, type, oldName, newName);
  }

  /**
   * `newsletters.segments` holds the included and excluded tags and issues by name, so without this a
   * renamed exclusion matches nobody and the excluded people are emailed. Every status is updated: a
   * sent newsletter is copied by Duplicate and by a resend, and one being sent is read again on a retry.
   *
   * The name does not say whether it is a tag or an issue. NewslettersRepo.buildRecipientQuery reads an
   * excluded name as both, and an included name as the tag, or as the issue when there is no such tag.
   */
  private async renameInsideNewsletters(
    trx: Transaction<Models>,
    tenant_id: string,
    type: 'tag' | 'issue',
    oldName: string,
    newName: string,
  ): Promise<void> {
    const rows = await trx
      .selectFrom('newsletters')
      .select(['id', 'segments'])
      .where('tenant_id', '=', tenant_id)
      .where('segments', 'is not', null)
      .execute();
    if (rows.length === 0) return;

    const otherType = type === 'tag' ? 'issue' : 'tag';
    const otherKeepsOldName = await labelExists(trx, { tenant_id, name: oldName, type: otherType });
    const newNameIsATag = type === 'issue' && (await labelExists(trx, { tenant_id, name: newName, type: 'tag' }));
    const rename: SegmentRename = {
      // Renaming an issue changes nothing when the old name means a tag. It also changes nothing when
      // the new name is a tag's: the newsletter would go to the people with that tag. The old name
      // then matches nobody.
      include: (name) => (type === 'issue' && (otherKeepsOldName || newNameIsATag) ? [name] : [newName]),
      // The excluded people may have either of the two, so both names are kept.
      exclude: (name) => (otherKeepsOldName ? [name, newName] : [newName]),
    };

    for (const row of rows) {
      const segments = renameInSegments(row.segments, oldName, rename);
      if (segments === row.segments) continue;
      await trx
        .updateTable('newsletters')
        .set({ segments: JSON.stringify(segments) })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', row.id)
        .execute();
    }
  }

  /**
   * Rule-builder conditions hold the tag BY NAME as the `value` of a rule whose `field` is one of
   * the tag fields, nested inside `definition -> 'advancedFilterModel'` (and the older
   * `definition -> 'filterModel' -> 'tags_expression'`). The two statements above never reach
   * them, so a rename used to leave the rule filtering on a name no record carries any more and
   * the smart list silently emptied.
   *
   * Walked in TypeScript rather than SQL because the rule tree nests groups to arbitrary depth and
   * because the value must be replaced only when it is the whole name — renaming "donor" must not
   * touch a rule for "donor-major". Capital letters do not matter: the rule itself ignores them.
   */
  private async renameInsideListRules(
    trx: Transaction<Models>,
    tenant_id: string,
    type: 'tag' | 'issue',
    oldName: string,
    newName: string,
  ): Promise<void> {
    // The builder offers Tags and Issues as separate fields. Both compare against tags.name.
    const fields = type === 'tag' ? TAG_RULE_FIELDS : ISSUE_RULE_FIELDS;
    const rows = await trx
      .selectFrom('lists')
      .select(['id', 'definition'])
      .where('tenant_id', '=', tenant_id)
      .where('definition', 'is not', null)
      .execute();

    for (const row of rows) {
      const definition = row.definition;
      if (!isJsonObject(definition)) continue;

      const changed = rewriteLabelRules(definition, fields, (value) =>
        normalizeLabelName(value) === normalizeLabelName(oldName) ? newName : value,
      );
      if (!changed) continue;
      await trx
        .updateTable('lists')
        .set({ definition: JSON.stringify(definition), updated_at: sql`now()` })
        .where('tenant_id', '=', tenant_id)
        .where('id', '=', row.id)
        .execute();
    }
  }
}

/** SQL: the JSON array holds `label`, whatever the capital letters. Anything but an array holds nothing. */
function namesLabel(array: RawBuilder<unknown> | Expression<unknown>, label: string): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(${array}) = 'array' THEN ${array} ELSE '[]'::jsonb END) AS named(value)
    WHERE lower(btrim(named.value)) = ${label}
  )`;
}

/** What takes the place of the old name among the included and among the excluded names. */
interface SegmentRename {
  include: (name: string) => string[];
  exclude: (name: string) => string[];
}

/**
 * `newsletters.segments` with one name replaced, or the same value when nothing changes. Reads every
 * form that `readSegmentNames` reads. A form without `include` and `exclude` holds included names.
 */
function renameInSegments(segments: unknown, oldName: string, rename: SegmentRename): unknown {
  if (Array.isArray(segments)) return replaceName(segments, oldName, rename.include);
  if (isJsonObject(segments)) {
    const include = replaceName(segments['include'], oldName, rename.include);
    const exclude = replaceName(segments['exclude'], oldName, rename.exclude);
    const same = include === segments['include'] && exclude === segments['exclude'];
    return same ? segments : { ...segments, include, exclude };
  }
  if (typeof segments !== 'string') return segments;

  let parsed: unknown;
  try {
    parsed = JSON.parse(segments);
  } catch {
    parsed = null;
  }
  if (typeof parsed === 'object' && parsed !== null) {
    const renamed = renameInSegments(parsed, oldName, rename);
    return renamed === parsed ? segments : JSON.stringify(renamed);
  }
  const names = segments.split(',').map((name) => name.trim());
  const renamed = replaceName(names, oldName, rename.include);
  return renamed === names || !Array.isArray(renamed) ? segments : renamed.join(',');
}

/** The names with `oldName` replaced and no name repeated, or the same value when nothing changes. */
function replaceName(names: unknown, oldName: string, replace: (name: string) => string[]): unknown {
  if (!Array.isArray(names) || !names.includes(oldName)) return names;
  const before: unknown[] = names;
  const after = [...new Set(before.flatMap((name) => (name === oldName ? replace(oldName) : [name])))];
  return after.length === before.length && after.every((name, i) => name === before[i]) ? names : after;
}
