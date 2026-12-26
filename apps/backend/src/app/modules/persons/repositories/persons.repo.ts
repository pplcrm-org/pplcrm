import type { Selectable, Transaction } from 'kysely';
import { sql } from 'kysely';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { CompanionVolunteerStatus } from '../../../../../../../libs/common/src';
import { COMPANION_VOLUNTEER_STATUSES } from '../../../../../../../libs/common/src';
import type { QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { notDismissed } from '../../../lib/duplicate-queue';
import type { FullScanBatch } from '../../../lib/paging';
import { runAgainAfterCollision } from '../../../lib/run-again';
import { PersonsGridQueryRepo } from './persons-grid-query.repo';
import { MERGE_FILLED_FIELDS, PersonsMergeRepo } from './persons-merge.repo';
import { HouseholdRepo } from '../../households/repositories/households.repo';
import { anyElectoralAreaSubquery } from '../../households/electoral-areas';

/** What a bulk delete keeps about each person before the rows are removed. */
export type PersonDeletionSnapshot = Pick<Selectable<Models['persons']>, 'id' | 'email' | 'first_name' | 'last_name'>;

/** A team whose captain is one of a set of people. */
export type CaptainedTeam = Pick<Selectable<Models['teams']>, 'id' | 'name' | 'team_captain_id'>;

export class PersonsRepo extends BaseRepository<'persons'> {
  private readonly gridQuery = new PersonsGridQueryRepo();
  private readonly mergeQuery = new PersonsMergeRepo();

  constructor() {
    super('persons');
  }

  public async getIdsByFileId(
    input: { tenant_id: string; file_id: string },
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    if (!input.file_id) return [];
    const rows = await this.getSelect(trx)
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('file_id', '=', input.file_id)
      .execute();
    return rows.map((row) => (row.id != null ? String(row.id) : '')).filter((id) => id.length > 0);
  }

  public async clearFileIdForImport(
    input: { tenant_id: string; import_id: string; user_id: string },
    trx?: Transaction<Models>,
  ) {
    await this.getUpdate(trx)
      .set({
        file_id: null,
        updated_at: sql`now()`,
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('file_id', '=', input.import_id)
      .executeTakeFirst();
  }

  public async getByIds(
    input: { tenant_id: string; ids: string[]; requireVolunteer?: boolean },
    trx?: Transaction<Models>,
  ) {
    const ids = Array.from(new Set((input.ids ?? []).map((id) => String(id)).filter(Boolean)));
    if (!ids.length) return [];

    let query = this.getSelect(trx)
      .select(['persons.id', 'persons.first_name', 'persons.last_name', 'persons.email'])
      .where('persons.tenant_id', '=', input.tenant_id)
      .where('persons.id', 'in', ids);

    // Volunteer standing is a first-class person status (§15), no longer a tag —
    // any non-null status counts as "is a volunteer".
    if (input.requireVolunteer) {
      query = query.where('persons.volunteer_status', 'is not', null);
    }

    const rows = await query.execute();
    const map = new Map<string, { id: string; first_name: string; last_name: string; email: string | null }>();
    for (const row of rows) {
      const id = row.id != null ? String(row.id) : '';
      if (!id || map.has(id)) continue;
      map.set(id, {
        id,
        first_name: row.first_name ?? '',
        last_name: row.last_name ?? '',
        email: row.email ?? null,
      });
    }
    return Array.from(map.values());
  }

  /**
   * Promote people to an active volunteer standing when they are added to a team
   * (§15) — the structured-status replacement for the old auto-attach of the
   * `volunteer` tag. Only fills a NULL status, so an explicit
   * inactive/former/prospective classification is never clobbered.
   */
  public async promoteToActiveVolunteer(
    input: { tenant_id: string; ids: string[]; user_id: string },
    trx?: Transaction<Models>,
  ) {
    const ids = Array.from(new Set((input.ids ?? []).map((id) => String(id)).filter(Boolean)));
    if (!ids.length) return;
    await this.getUpdate(trx)
      .set({ volunteer_status: 'active', updated_at: sql`now()`, updatedby_id: input.user_id })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', ids)
      .where('volunteer_status', 'is', null)
      .execute();
  }

  public async getCreatedStats(input: { tenant_id: string; user_id: string }) {
    const row = await this.getSelect()
      .select(() => [sql<string>`count(*)`.as('total'), sql<Date>`max(created_at)`.as('last_created_at')])
      .where('tenant_id', '=', input.tenant_id)
      .where('createdby_id', '=', input.user_id)
      .executeTakeFirst();

    return {
      total: Number(row?.total ?? 0),
      last_created_at: row?.last_created_at ? new Date(row.last_created_at) : null,
    };
  }

  public async moveToNewHousehold(input: {
    tenant_id: string;
    person_id: string;
    user_id: string;
    campaign_id: string;
  }) {
    const households = new HouseholdRepo();
    return this.transaction().execute(async (trx) => {
      // Reuse existing blank household if available
      const existingBlank = await households.getBlankHousehold({ tenant_id: input.tenant_id }, trx);
      let targetId = existingBlank?.id as string | undefined;

      if (!targetId) {
        const newHousehold = await households.add(
          {
            row: {
              tenant_id: input.tenant_id,
              campaign_id: input.campaign_id,
              createdby_id: input.user_id,
              updatedby_id: input.user_id,
            } as OperationDataType<'households', 'insert'>,
          },
          trx,
        );
        targetId = newHousehold?.id as string | undefined;
      }

      await this.update(
        {
          tenant_id: input.tenant_id,
          id: input.person_id,
          row: { household_id: targetId, updatedby_id: input.user_id } as OperationDataType<'persons', 'update'>,
        },
        trx,
      );

      return { household_id: targetId };
    });
  }

  /**
   * The people grid's read, and the query a smart list's rules resolve through.
   *
   * Two shapes, and which one you get depends on `input.fullScan`:
   *
   * - Without it (every client request, because the tRPC router only ever fills `options`), the
   *   result is one page, capped at `MAX_PAGE_SIZE`, and `count` is the total number of matching
   *   people.
   * - With it (backend callers only — see `FullScanBatch`), the result is one batch of at most
   *   `FULL_SCAN_BATCH_SIZE` rows ordered by `persons.id`, starting after `fullScan.afterId`, and
   *   `count` is the size of that batch rather than the total. The caller loops until a short
   *   batch comes back. This is how list membership reads every matching person instead of the
   *   first 5000.
   */
  public async getAllWithAddress(
    input: {
      tenant_id: string;
      options?: QueryParams<'persons' | 'households' | 'tags' | 'map_peoples_tags'> & { issues?: string[] };
      tags?: string[];
      issues?: string[];
      /** Backend-only. Absent on every client-originated call; see `FullScanBatch`. */
      fullScan?: FullScanBatch;
      /**
       * Backend-only (set by `getMatchingIds`, never by client input — `getAllOptions` strips
       * unknown keys). Return only `persons.id` rows, in the caller's grid sort order, up to
       * `limit` — the ids-only answer "select all matching" and record navigation hold, where a
       * full row per match would be kilobytes each. `count` is still the true matched total, so
       * the caller can tell a capped answer from a complete one.
       */
      idsOnly?: { limit: number };
    },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    return this.gridQuery.getAllWithAddress(input, trx);
  }

  public getByHouseholdId(
    input: { id: string; tenant_id: string; options: QueryParams<'persons'> },
    trx?: Transaction<Models>,
  ) {
    return this.getSelectWithColumns(input.options, trx)
      .where('household_id', '=', input.id)
      .where('tenant_id', '=', input.tenant_id)
      .orderBy('persons.id')
      .execute();
  }

  /**
   * Everyone who lives in any of these households. The placeholder household answers with nobody:
   * it is never deleted, so its people must not be offered for deletion with it.
   */
  public async getIdsInHouseholds(input: {
    tenant_id: string;
    household_ids: string[];
  }): Promise<{ id: string; household_id: string }[]> {
    if (!input.household_ids.length) return [];
    const rows = await this.getSelect()
      .innerJoin('tenants', 'tenants.id', 'persons.tenant_id')
      .where('persons.tenant_id', '=', input.tenant_id)
      .where('persons.household_id', 'in', input.household_ids)
      .where(({ eb, ref }) =>
        eb.or([
          eb('tenants.placeholder_household_id', 'is', null),
          eb('persons.household_id', '!=', ref('tenants.placeholder_household_id')),
        ]),
      )
      .select(['persons.id', 'persons.household_id'])
      .orderBy('persons.id')
      .execute();
    return rows.map((row) => ({ id: String(row.id), household_id: String(row.household_id) }));
  }

  public getByCompanyId(
    input: { id: string; tenant_id: string; options: QueryParams<'persons'> },
    trx?: Transaction<Models>,
  ) {
    return this.getSelectWithColumns(input.options, trx)
      .where('company_id', '=', input.id)
      .where('tenant_id', '=', input.tenant_id)
      .orderBy('persons.id')
      .execute();
  }

  public async countByCompanyId(input: { id: string; tenant_id: string }): Promise<number> {
    const result = await this.getSelect()
      .select(({ fn }) => [fn.count<string>('id').as('total')])
      .where('company_id', '=', input.id)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirst();
    return Number(result?.total ?? 0);
  }

  /**
   * Tenant-scoped resolution by opaque public_id for /people/:slug URLs
   * (spec §1). `public_id` is the canonical person key — the decorative name in
   * the URL is ignored — so a stale name in an old link still resolves.
   */
  public getByPublicId(input: { tenant_id: string; public_id: string }) {
    return this.getSelect()
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('public_id', '=', input.public_id)
      .executeTakeFirst();
  }

  /** People linked to any company — powers the Companies grain sentence ("{n} people in {m} companies"). */
  public async countWithCompany(input: { tenant_id: string }): Promise<number> {
    const result = await this.getSelect()
      .select(({ fn }) => [fn.count<string>('id').as('total')])
      .where('company_id', 'is not', null)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirst();
    return Number(result?.total ?? 0);
  }

  public getDistinctTags(tenant_id: string, type: 'tag' | 'issue' = 'tag') {
    return this.getSelect()
      .innerJoin('map_peoples_tags', 'map_peoples_tags.person_id', 'persons.id')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .where('persons.tenant_id', '=', tenant_id)
      .where('tags.type', '=', type)
      .select('tags.name')
      .distinct()
      .execute();
  }

  public getTags(input: { id: string; tenant_id: string; type?: 'tag' | 'issue' }) {
    let q = this.getSelect()
      .innerJoin('map_peoples_tags', 'map_peoples_tags.person_id', 'persons.id')
      .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
      .where('persons.id', '=', input.id)
      .where('persons.tenant_id', '=', input.tenant_id);
    if (input.type) {
      q = q.where('tags.type', '=', input.type);
    }
    return q.select('tags.name').execute();
  }
  public async findByEmail(input: { tenant_id: string; email: string }) {
    return this.getSelect()
      .select(['id', 'email'])
      .where('tenant_id', '=', input.tenant_id)
      .where('email', '=', input.email.trim().toLowerCase())
      .executeTakeFirst();
  }

  /**
   * Batched email-identity lookup for the CSV import wizard's Review step
   * (spec §17) — given a set of candidate emails, return the existing person
   * each one matches (if any), so the wizard can show "3 rows match people
   * you already have" with a door to each matched person.
   */
  public async findManyByEmails(input: { tenant_id: string; emails: string[] }) {
    const normalized = Array.from(
      new Set(input.emails.map((email) => email.trim().toLowerCase()).filter((email) => email.length > 0)),
    );
    if (normalized.length === 0) return [];

    return this.getSelect()
      .select(['id', 'first_name', 'last_name', 'email', 'slug'])
      .where('tenant_id', '=', input.tenant_id)
      .where('email', 'in', normalized)
      .execute();
  }

  /**
   * The companion volunteer status of each of these people, for the ones that have a volunteer
   * row at all. `companion_volunteers` is UNIQUE (tenant_id, person_id), so there is at most one
   * status per person. Used to tell an operator, before they confirm a merge, whether that merge
   * will drop one of the two volunteer rows and the companion access it carries.
   */
  public async getCompanionVolunteerStatuses(
    tenant_id: string,
    person_ids: string[],
  ): Promise<Map<string, CompanionVolunteerStatus>> {
    const ids = Array.from(new Set(person_ids.filter((id) => id.length > 0)));
    if (ids.length === 0) return new Map();

    const rows = await this.db
      .selectFrom('companion_volunteers')
      .select(['person_id', 'status'])
      .where('tenant_id', '=', tenant_id)
      .where('person_id', 'in', ids)
      .execute();

    const byPerson = new Map<string, CompanionVolunteerStatus>();
    for (const row of rows) {
      // `status` is a plain text column in the Kysely model, so narrow it against the shared
      // vocabulary rather than asserting. A value outside it is treated as "no known status".
      const status = COMPANION_VOLUNTEER_STATUSES.find((known) => known === row.status);
      if (status) byPerson.set(String(row.person_id), status);
    }
    return byPerson;
  }

  public async getDuplicateCount(tenant_id: string): Promise<number> {
    // NOTE: unscoped by design — tenant_id filtered inside subquery
    // eslint-disable-next-line local/no-unscoped-db-query
    const countResult = await this.db
      .selectFrom((qb) =>
        qb
          .selectFrom('potential_duplicates')
          .innerJoin('persons', 'potential_duplicates.person_id', 'persons.id')
          .select('potential_duplicates.group_key')
          .where('potential_duplicates.tenant_id', '=', tenant_id)
          .where(notDismissed())
          .groupBy('potential_duplicates.group_key')
          .having(sql`count(potential_duplicates.id)`, '>', 1)
          .as('sub'),
      )
      .select([sql<string>`count(group_key)`.as('total')])
      .executeTakeFirst();
    return Number(countResult?.total ?? 0);
  }

  public async getPotentialDuplicates(
    tenant_id: string,
    options?: { page?: number; pageSize?: number },
  ): Promise<{ groups: unknown[]; total: number }> {
    const page = options?.page ?? 1;
    const pageSize = options?.pageSize ?? 20;

    // NOTE: unscoped by design — tenant_id filtered inside subquery
    // eslint-disable-next-line local/no-unscoped-db-query
    const countResult = await this.db
      .selectFrom((qb) =>
        qb
          .selectFrom('potential_duplicates')
          .innerJoin('persons', 'potential_duplicates.person_id', 'persons.id')
          .select('potential_duplicates.group_key')
          .where('potential_duplicates.tenant_id', '=', tenant_id)
          .where(notDismissed())
          .groupBy('potential_duplicates.group_key')
          .having(sql`count(potential_duplicates.id)`, '>', 1)
          .as('sub'),
      )
      .select([sql<string>`count(group_key)`.as('total')])
      .executeTakeFirst();
    const total = Number(countResult?.total ?? 0);

    if (total === 0) {
      return { groups: [], total: 0 };
    }

    const keysRows = await this.db
      .selectFrom('potential_duplicates')
      .innerJoin('persons', 'potential_duplicates.person_id', 'persons.id')
      .select('potential_duplicates.group_key')
      .where('potential_duplicates.tenant_id', '=', tenant_id)
      .where(notDismissed())
      .groupBy('potential_duplicates.group_key')
      .having(sql`count(potential_duplicates.id)`, '>', 1)
      .orderBy(sql`min(potential_duplicates.id)`)
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute();

    const groupKeys = keysRows.map((r) => r.group_key);

    if (groupKeys.length === 0) {
      return { groups: [], total };
    }

    const rows = await this.db
      .selectFrom('potential_duplicates')
      .innerJoin('persons', 'potential_duplicates.person_id', 'persons.id')
      .leftJoin('households', 'households.id', 'persons.household_id')
      .leftJoin('companies', (join) =>
        join.onRef('companies.id', '=', 'persons.company_id').onRef('companies.tenant_id', '=', 'persons.tenant_id'),
      )
      // The merge keeps only the kept person's value of each of these, so the page has to see them all.
      .select(MERGE_FILLED_FIELDS.map((field) => `persons.${field}` as const))
      .select([
        'potential_duplicates.group_key',
        'potential_duplicates.reason',
        'persons.id',
        'companies.name as company_name',
        'persons.household_id',
        'persons.created_at',
        // Replaces `households.ward`. The field-grid comparison shows where each candidate lives,
        // and a household is now in several boundaries at once, so this is every area it falls in
        // rather than one column that only ever held the last geocoding pass's answer. Named
        // `any_electoral_area` because that key means "all boundaries, joined" everywhere else,
        // while `electoral_area` means the single seat-set value.
        anyElectoralAreaSubquery().as('any_electoral_area'),
      ])
      .where('potential_duplicates.tenant_id', '=', tenant_id)
      .where('potential_duplicates.group_key', 'in', groupKeys)
      .execute();

    // Field-grid comparison (spec §9.3 pair card) wants each person's tags too — fetched
    // separately rather than joined in (a join would multiply the row per tag).
    const personIds = rows.map((r) => String(r.id));
    const tagsByPerson = new Map<string, string[]>();
    if (personIds.length > 0) {
      const tagRows = await this.db
        .selectFrom('map_peoples_tags')
        .innerJoin('tags', 'tags.id', 'map_peoples_tags.tag_id')
        .select(['map_peoples_tags.person_id', 'tags.name'])
        .where('map_peoples_tags.tenant_id', '=', tenant_id)
        .where('map_peoples_tags.person_id', 'in', personIds)
        .where('tags.type', '=', 'tag')
        .execute();
      for (const t of tagRows) {
        const key = String(t.person_id);
        const list = tagsByPerson.get(key) ?? [];
        list.push(t.name);
        tagsByPerson.set(key, list);
      }
    }

    const groupsMap = new Map<string, { reason: string; persons: Record<string, unknown>[] }>();
    for (const row of rows) {
      const groupKey = row.group_key;
      if (!groupsMap.has(groupKey)) {
        groupsMap.set(groupKey, {
          reason: row.reason,
          persons: [],
        });
      }
      groupsMap.get(groupKey)?.persons.push({
        ...row,
        id: String(row.id),
        tags: tagsByPerson.get(String(row.id)) ?? [],
      });
    }

    const sortedGroups = groupKeys
      .map((key) => {
        const group = groupsMap.get(key);
        return group ? { ...group, group_key: key } : undefined;
      })
      .filter((g): g is NonNullable<typeof g> => !!(g && g.persons.length > 1));

    return { groups: sortedGroups, total };
  }

  /**
   * A merge of the households or companies of these people locks the same rows in another order. The
   * database then cancels one of the two, and a cancelled merge is run again.
   */
  public async mergePersons(...args: Parameters<PersonsMergeRepo['mergePersons']>) {
    return runAgainAfterCollision(() => this.mergeQuery.mergePersons(...args));
  }

  /** Point every person of one household at another household, inside the caller's transaction. */
  public moveAllToHousehold(
    input: { tenant_id: string; old_household_id: string; new_household_id: string },
    trx: Transaction<Models>,
  ): Promise<Selectable<Models['persons']>[]> {
    return trx
      .updateTable('persons')
      .set({ household_id: input.new_household_id })
      .where('household_id', '=', input.old_household_id)
      .where('tenant_id', '=', input.tenant_id)
      .returningAll()
      .execute();
  }

  /** The id, email and name of each listed person, read before a bulk delete. */
  public findDeletionSnapshots(input: { tenant_id: string; ids: string[] }): Promise<PersonDeletionSnapshot[]> {
    return this.db
      .selectFrom('persons')
      .select(['id', 'email', 'first_name', 'last_name'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', 'in', input.ids)
      .execute();
  }

  /**
   * The name on a monthly gift Stripe can still charge for one of the listed people, or undefined
   * when there is none. `past_due` is being retried and `unpaid` can still be collected in Stripe, so
   * only `cancelled` is over. Not limited to the caller's campaign: a gift they cannot see still
   * charges.
   */
  public findPersonStillCharged(
    input: { tenant_id: string; person_ids: string[] },
    trx: Transaction<Models>,
  ): Promise<{ first_name: string | null; last_name: string | null } | undefined> {
    return trx
      .selectFrom('donation_pledges')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', 'in', input.person_ids)
      .where('status', '!=', 'cancelled')
      .where('stripe_subscription_id', 'is not', null)
      .where('stripe_subscription_id', 'not like', 'sub\\_mock\\_%')
      .limit(1)
      .executeTakeFirst();
  }

  /** The teams whose captain is one of the listed people, inside the caller's transaction. */
  public findTeamsCaptainedBy(
    input: { tenant_id: string; person_ids: string[] },
    trx: Transaction<Models>,
  ): Promise<CaptainedTeam[]> {
    return trx
      .selectFrom('teams')
      .select(['id', 'name', 'team_captain_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('team_captain_id', 'in', input.person_ids)
      .execute();
  }

  /** Remove the listed people as captain of every team they captain, inside the caller's transaction. */
  public async clearTeamCaptaincies(
    input: { tenant_id: string; person_ids: string[] },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('teams')
      .set({ team_captain_id: null })
      .where('tenant_id', '=', input.tenant_id)
      .where('team_captain_id', 'in', input.person_ids)
      .execute();
  }

  /** Delete every volunteer shift of the listed people, inside the caller's transaction. */
  public async deleteVolunteerShiftsOf(
    input: { tenant_id: string; person_ids: string[] },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .deleteFrom('volunteer_shifts')
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', 'in', input.person_ids)
      .execute();
  }
}
