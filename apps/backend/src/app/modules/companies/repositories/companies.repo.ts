import type { ExpressionBuilder, Selectable, Transaction, UpdateResult } from 'kysely';
import { sql } from 'kysely';
import type { Models, OperationDataType, TypeTenantId } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { GridColumnFilter, GridFilterModel } from '../../../../../../../libs/common/src';
import {
  COMPANY_FILTER_FIELDS,
  isOfferedGridFilter,
  isValuelessFilterOperator,
  parseGridCount,
} from '../../../../../../../libs/common/src';
import { BadRequestError } from '../../../errors/app-errors';
import type { AnyQB, QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { notDismissed } from '../../../lib/duplicate-queue';
import { assertDifferentRecords, pickMergePair } from '../../../lib/merge-pair';

/** SQL comparison for each operator the People filter offers with a number. */
const COUNT_COMPARISONS = { equals: '=', gt: '>', lt: '<' } as const;

/**
 * The People filter as a comparison with a company's number of people, or null when it is not set.
 * Anything that is not a whole number is refused: ignoring it would show, and let "select all
 * matching" act on, every company.
 */
function peopleCountComparison(filter: GridColumnFilter | undefined): { op: '=' | '>' | '<'; count: number } | null {
  if (!filter) return null;
  const op = filter.op ?? '';
  if (!isValuelessFilterOperator(op) && String(filter.value ?? '').trim() === '') return null;
  const field = COMPANY_FILTER_FIELDS.fields['persons_count'];
  if (!field || !isOfferedGridFilter(field, filter)) {
    throw new BadRequestError('The People filter needs a whole number, such as 3.');
  }
  const comparison = op === 'equals' || op === 'gt' || op === 'lt' ? COUNT_COMPARISONS[op] : null;
  // "None" carries no number.
  return comparison ? { op: comparison, count: parseGridCount(filter.value) ?? 0 } : { op: '=', count: 0 };
}

/** The stored progress of one import: its resume offset, its counters and the reasons recorded so far. */
export type CompanyImportProgress = Pick<
  Selectable<Models['data_imports']>,
  'processed_row_offset' | 'inserted_count' | 'error_count' | 'skipped_count' | 'skip_reasons' | 'error_message'
>;

export class CompaniesRepo extends BaseRepository<'companies'> {
  constructor() {
    super('companies');
  }

  /** Same shape as web-forms slugExists — used by the shared uniqueSlug helper (lib/slug.ts). */
  public async slugExists(tenant_id: string, slug: string, excludeId?: string): Promise<boolean> {
    let query = this.getSelect().select('id').where('tenant_id', '=', tenant_id).where('slug', '=', slug);
    if (excludeId) {
      query = query.where('id', '!=', excludeId);
    }
    const row = await query.limit(1).executeTakeFirst();
    return !!row;
  }

  /**
   * Case-insensitive check for an existing company of the same name in the tenant.
   * Powers the "a company by that name already exists" hint on the add/edit form.
   * `excludeId` lets an edit ignore the record being edited.
   */
  public async nameExists(tenant_id: string, name: string, excludeId?: string): Promise<boolean> {
    let query = this.getSelect()
      .select('id')
      .where('tenant_id', '=', tenant_id)
      .where(sql<boolean>`lower(name) = lower(${name})`);
    if (excludeId) {
      query = query.where('id', '!=', excludeId);
    }
    const row = await query.limit(1).executeTakeFirst();
    return !!row;
  }

  /** Tenant-scoped slug resolution for /companies/:slug URLs (spec §1). */
  public getOneBySlug(input: { tenant_id: string; slug: string }) {
    return this.getSelect()
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('slug', '=', input.slug)
      .executeTakeFirst();
  }

  /**
   * Grid feed for the Companies list. Adds a per-company employee count (`persons_count`)
   * on top of the base column projection so the grid's "People" column can render
   * "N people". `persons.company_id` is the employer link (§7). The subquery is exposed
   * as a real SELECT alias so the grid can also sort by it. The search covers the text columns the
   * grid shows, and the rows and the count share one WHERE clause: "select all matching" followed
   * by Delete acts on exactly these rows.
   */
  public override async getAllWithCounts(
    input: { tenant_id: TypeTenantId<'companies'>; options?: QueryParams<'companies'> },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const tenant_id = input.tenant_id;
    const text = this.normalizeSearch(input.options?.searchStr);
    const filterModel = (input.options?.filterModel ?? {}) as GridFilterModel;
    const peopleCount = (eb: ExpressionBuilder<Models, 'companies'>) =>
      eb
        .selectFrom('persons')
        .whereRef('persons.company_id', '=', 'companies.id')
        .where('persons.tenant_id', '=', tenant_id)
        .select(({ fn }) => fn.count<string>('persons.id').as('persons_count'));
    const peopleFilter = peopleCountComparison(filterModel['persons_count']);
    const applyFilters = <QB extends AnyQB>(qb: QB) => {
      let q = qb.where('companies.tenant_id', '=', tenant_id).$if(!!text, (builder) =>
        builder.where(
          sql<boolean>`(
            LOWER(companies.name) LIKE ${text} OR
            LOWER(companies.website) LIKE ${text} OR
            LOWER(companies.description) LIKE ${text}
          )`,
        ),
      );
      for (const column of ['name', 'website', 'description']) {
        q = this.applyColumnFilter(q, `companies.${column}`, filterModel[column], { keepBlanks: true });
      }
      if (peopleFilter) {
        q = q.where((eb: ExpressionBuilder<Models, 'companies'>) =>
          eb(peopleCount(eb), peopleFilter.op, String(peopleFilter.count)),
        );
      }
      return q;
    };

    const [rows, counted] = await Promise.all([
      applyFilters(this.getSelectWithColumns(input.options, trx))
        .select((eb) => [peopleCount(eb).as('persons_count')])
        // Many companies have the same number of people. Without a last, unique sort key a page
        // boundary among them could repeat or skip a company.
        .orderBy('companies.id')
        .execute(),
      applyFilters(this.getSelect(trx))
        .select(({ fn }) => [fn.countAll<string>().as('total')])
        .executeTakeFirst(),
    ]);
    return { rows: rows as Record<string, unknown>[], count: Number(counted?.total ?? 0) };
  }

  public async getDuplicateCount(tenant_id: string): Promise<number> {
    // Note: tenant ID is taken in the subquery
    // eslint-disable-next-line local/no-unscoped-db-query
    const countResult = await this.db
      .selectFrom((qb) =>
        qb
          .selectFrom('potential_duplicates')
          .innerJoin('companies', 'potential_duplicates.company_id', 'companies.id')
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

  public async getPotentialDuplicates(tenant_id: string, options?: { page?: number; pageSize?: number }) {
    const page = options?.page ?? 1;
    const pageSize = options?.pageSize ?? 20;

    // Note: tenant ID is taken in the subquery
    // eslint-disable-next-line local/no-unscoped-db-query
    const countResult = await this.db
      .selectFrom((qb) =>
        qb
          .selectFrom('potential_duplicates')
          .innerJoin('companies', 'potential_duplicates.company_id', 'companies.id')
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
      .innerJoin('companies', 'potential_duplicates.company_id', 'companies.id')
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
      .innerJoin('companies', 'potential_duplicates.company_id', 'companies.id')
      .select([
        'potential_duplicates.group_key',
        'potential_duplicates.reason',
        'companies.id',
        'companies.name',
        'companies.description',
        'companies.website',
        'companies.email',
        'companies.phone',
        'companies.industry',
        'companies.notes',
        'companies.created_at',
      ])
      .where('potential_duplicates.tenant_id', '=', tenant_id)
      .where('potential_duplicates.group_key', 'in', groupKeys)
      .execute();

    const companyIds = rows.map((r) => String(r.id));
    if (companyIds.length === 0) {
      return { groups: [], total };
    }

    const persons = await this.db
      .selectFrom('persons')
      .select(['id', 'first_name', 'last_name', 'email', 'company_id'])
      .where('tenant_id', '=', tenant_id)
      .where('company_id', 'in', companyIds)
      .execute();

    const companyToPersons = new Map<string, typeof persons>();
    for (const p of persons) {
      const compId = String(p.company_id);
      let companyPersons = companyToPersons.get(compId);
      if (!companyPersons) {
        companyPersons = [];
        companyToPersons.set(compId, companyPersons);
      }
      companyPersons.push(p);
    }

    const groupsMap = new Map<
      string,
      { reason: string; companies: ((typeof rows)[number] & { persons: typeof persons })[] }
    >();
    for (const row of rows) {
      const groupKey = row.group_key;
      let group = groupsMap.get(groupKey);
      if (!group) {
        group = {
          reason: row.reason,
          companies: [],
        };
        groupsMap.set(groupKey, group);
      }
      group.companies.push({
        ...row,
        id: String(row.id),
        persons: companyToPersons.get(String(row.id)) || [],
      });
    }

    const sortedGroups = groupKeys
      .map((key) => {
        const group = groupsMap.get(key);
        return group ? { ...group, group_key: key } : undefined;
      })
      .filter((g): g is NonNullable<typeof g> => !!(g && g.companies.length > 1));

    return { groups: sortedGroups, total };
  }

  public async mergeCompanies(input: { tenant_id: string; target_id: string; source_id: string; user_id: string }) {
    assertDifferentRecords(input, 'company');
    return this.transaction().execute(async (trx) => {
      const locked = await trx
        .selectFrom('companies')
        .selectAll()
        .where('tenant_id', '=', input.tenant_id)
        .where('id', 'in', [input.target_id, input.source_id])
        .orderBy('id')
        .forUpdate()
        .execute();
      const { target, source } = pickMergePair(locked, input, 'company');

      // 1. Merge fields (copy null/empty fields from source to target)
      const targetUpdate: OperationDataType<'companies', 'update'> = {};
      const fields = ['name', 'description', 'website', 'email', 'phone', 'industry', 'notes'] as const;

      for (const field of fields) {
        const targetVal = target[field];
        const sourceVal = source[field];
        if (
          (targetVal == null || String(targetVal).trim() === '') &&
          sourceVal != null &&
          String(sourceVal).trim() !== ''
        ) {
          targetUpdate[field] = sourceVal;
        }
      }

      // `file_id` names the import that created a company, and deleting that import can delete every
      // company carrying its id. So the kept company never takes the other one's id, and keeps its own
      // only when both came from the same import. The person and household merges follow the same rule.
      if (target.file_id != null && (source.file_id == null || String(source.file_id) !== String(target.file_id))) {
        targetUpdate.file_id = null;
      }

      if (Object.keys(targetUpdate).length > 0) {
        const row = {
          ...targetUpdate,
          updatedby_id: input.user_id,
          updated_at: sql`now()`,
        } as unknown as OperationDataType<'companies', 'update'>;
        await this.update({ tenant_id: input.tenant_id, id: input.target_id, row }, trx);
      }

      // 2. Reassign people (persons.company_id)
      await trx
        .updateTable('persons')
        .set({ company_id: input.target_id, updated_at: sql`now()`, updatedby_id: input.user_id })
        .where('tenant_id', '=', input.tenant_id)
        .where('company_id', '=', input.source_id)
        .execute();

      // 3. The activity log names a company by its id with no foreign key, so the source's entries would
      // keep naming a company that is gone. Older entries carry the singular name.
      await trx
        .updateTable('user_activity')
        .set({ entity_id: String(target.id), updated_at: sql`now()`, updatedby_id: input.user_id })
        .where('tenant_id', '=', input.tenant_id)
        .where('entity', 'in', ['company', 'companies'])
        .where('entity_id', '=', String(source.id))
        .execute();

      // 4. Delete source company
      await this.delete({ tenant_id: input.tenant_id, id: input.source_id }, trx);

      return { success: true };
    });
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
        updatedby_id: input.user_id,
      } as unknown as OperationDataType<'companies', 'update'>)
      .where('tenant_id', '=', input.tenant_id)
      .where('file_id', '=', input.import_id)
      .executeTakeFirst();
  }

  /** Queue a Google Places lookup for one company. `force` is left out of the payload when not given. */
  public async enqueueGoogleEnrichmentJob(input: {
    tenant_id: string;
    company_id: string;
    force?: boolean;
  }): Promise<void> {
    await this.db
      .insertInto('background_jobs')
      .values({
        tenant_id: input.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'enrich_company_google',
          company_id: input.company_id,
          tenant_id: String(input.tenant_id),
          force: input.force,
        }),
        run_at: new Date(),
        max_attempts: 3,
      })
      .execute();
  }

  /** The company's id when it belongs to the tenant, otherwise undefined. */
  public findIdInTenant(input: { tenant_id: string; id: string }): Promise<{ id: string } | undefined> {
    return this.db
      .selectFrom('companies')
      .select('id')
      .where('id', '=', input.id)
      .where('tenant_id', '=', input.tenant_id)
      .executeTakeFirst();
  }

  /** The resume offset, counters and recorded reasons of one import. */
  public findImportProgress(input: {
    tenant_id: string;
    import_id: string;
  }): Promise<CompanyImportProgress | undefined> {
    return this.db
      .selectFrom('data_imports')
      .select([
        'processed_row_offset',
        'inserted_count',
        'error_count',
        'skipped_count',
        'skip_reasons',
        'error_message',
      ])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.import_id)
      .executeTakeFirst();
  }

  /**
   * Move an import's row cursor from `from_offset` to `to_offset` by compare-and-set, inside the
   * chunk's transaction. No row is updated when the stored offset is no longer `from_offset`.
   */
  public advanceImportCursor(
    input: { tenant_id: string; import_id: string; from_offset: number; to_offset: number },
    trx: Transaction<Models>,
  ): Promise<UpdateResult> {
    return trx
      .updateTable('data_imports')
      .set({ processed_row_offset: input.to_offset })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.import_id)
      .where('processed_row_offset', '=', input.from_offset)
      .executeTakeFirst();
  }

  /** Insert one chunk of imported company rows inside the chunk's transaction. */
  public async insertImportedCompanies(
    rows: OperationDataType<'companies', 'insert'>[],
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx.insertInto('companies').values(rows).execute();
  }

  /**
   * Record the counters, reasons and cursor of a chunk that committed no rows, by the same
   * compare-and-set on the cursor as {@link advanceImportCursor}.
   */
  public recordUncommittedImportChunk(input: {
    tenant_id: string;
    import_id: string;
    from_offset: number;
    to_offset: number;
    inserted_count: number;
    error_count: number;
    skipped_count: number;
    skip_reasons: string;
    user_id: string;
  }): Promise<UpdateResult> {
    return this.db
      .updateTable('data_imports')
      .set({
        inserted_count: input.inserted_count,
        error_count: input.error_count,
        skipped_count: input.skipped_count,
        skip_reasons: input.skip_reasons,
        processed_row_offset: input.to_offset,
        updatedby_id: input.user_id,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.import_id)
      .where('processed_row_offset', '=', input.from_offset)
      .executeTakeFirst();
  }
}
