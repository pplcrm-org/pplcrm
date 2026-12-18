import { sql } from 'kysely';
import type { Transaction } from 'kysely';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { chunk } from '../../../lib/chunk';
import { LONG_STATEMENT_TIMEOUT_MS, withStatementTimeout } from '../../../lib/statement-timeout';
import { PersonsRepo } from '../repositories/persons.repo';
import { DuplicatesRepo } from '../../duplicates/repositories/duplicates.repo';

type DuplicateRow = OperationDataType<'potential_duplicates', 'insert'>;

/** Rows per INSERT. Each row binds at most six values, far below Postgres's 65,535 per statement. */
const INSERT_CHUNK_SIZE = 1000;

/** Keeps the advisory lock below apart from every other use of hashtext() as a lock key. */
const REBUILD_LOCK_PREFIX = 'recompute_duplicates:';

export class DuplicateMaintenanceService {
  private readonly personsRepo = new PersonsRepo();
  private readonly duplicatesRepo = new DuplicatesRepo();

  /**
   * Rebuilds the tenant's `potential_duplicates` queue from scratch, in one transaction: if any
   * step fails, the previous queue stays. Normally the nightly `recompute_all_duplicates` cron
   * calls this; pass `trx` to run it inside an open transaction (demo seeding at signup) so it
   * sees the rows that transaction just wrote.
   */
  public async recomputeAllDuplicates(tenantId: string, trx?: Transaction<Models>): Promise<void> {
    await withStatementTimeout(trx ?? this.personsRepo.db, LONG_STATEMENT_TIMEOUT_MS, async (db) => {
      // Two rebuilds of one workspace take turns. Otherwise the second cannot see the first one's
      // uncommitted rows, so it leaves them in place and fails on the table's unique indexes.
      await sql`select pg_advisory_xact_lock(hashtext(${REBUILD_LOCK_PREFIX + tenantId}))`.execute(db);
      // The slow part only reads. Nothing is locked against people edits or merges until replaceRows.
      await this.replaceRows(tenantId, await this.computeRows(tenantId, db), db);
    });
  }

  private async replaceRows(tenantId: string, computed: DuplicateRow[], db: Transaction<Models>): Promise<void> {
    // The records may have been merged or deleted since they were read, and inserting a row for a
    // missing one would fail the rebuild. Lock the ones that still exist: edits are not blocked, a
    // merge or delete of one waits until this commits. This comes before the delete because a merge
    // takes its locks in the same order (the person, then that person's duplicate rows); the other
    // way round the two could deadlock.
    const persons = await this.lockExisting('persons', tenantId, computed, (row) => row.person_id, db);
    const households = await this.lockExisting('households', tenantId, computed, (row) => row.household_id, db);
    const companies = await this.lockExisting('companies', tenantId, computed, (row) => row.company_id, db);

    // §9.3 rule: "'Not duplicates' remembered so the pair isn't re-flagged." Read late so that a
    // dismissal made while the rows were being computed counts.
    const dismissedGroupKeys = await this.duplicatesRepo.getDismissedGroupKeys(tenantId, db);

    const rows = computed.filter(
      (row) =>
        !dismissedGroupKeys.has(String(row.group_key)) &&
        (row.person_id == null || persons.has(String(row.person_id))) &&
        (row.household_id == null || households.has(String(row.household_id))) &&
        (row.company_id == null || companies.has(String(row.company_id))),
    );

    await db.deleteFrom('potential_duplicates').where('tenant_id', '=', tenantId).execute();
    for (const part of chunk(rows, INSERT_CHUNK_SIZE)) {
      await db.insertInto('potential_duplicates').values(part).execute();
    }
  }

  /** Locks the referenced records of one kind that still exist, and returns their ids. */
  private async lockExisting(
    table: 'companies' | 'households' | 'persons',
    tenantId: string,
    rows: DuplicateRow[],
    idOf: (row: DuplicateRow) => unknown,
    db: Transaction<Models>,
  ): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const row of rows) {
      const id = idOf(row);
      if (id != null) ids.add(String(id));
    }
    const existing = new Set<string>();
    for (const part of chunk([...ids])) {
      const found = await db
        .selectFrom(table)
        .select('id')
        .where('tenant_id', '=', tenantId)
        .where('id', 'in', part)
        .orderBy('id')
        .forKeyShare()
        .execute();
      for (const row of found) existing.add(String(row.id));
    }
    return existing;
  }

  /** Every row the queue should hold, before dismissals are applied. Reads only. */
  private async computeRows(tenantId: string, db: Transaction<Models>): Promise<DuplicateRow[]> {
    // 1. Fetch the placeholder household id
    const tenantRow = await db
      .selectFrom('tenants')
      .select('placeholder_household_id')
      .where('id', '=', tenantId)
      .executeTakeFirst();
    const placeholderHhId = tenantRow?.placeholder_household_id;

    // 2. Find duplicates using bulk queries (equivalent to the old findPotentialDuplicates logic)
    // Email duplicates
    const duplicateEmails = await db
      .selectFrom('persons')
      .select([sql<string>`lower(email)`.as('email_lower')])
      .select((eb) => [eb.fn.agg<string[]>('array_agg', ['persons.id']).as('ids')])
      .where('tenant_id', '=', tenantId)
      .where('email', 'is not', null)
      .where(sql`trim(email)`, '!=', '')
      .groupBy(sql`lower(email)`)
      .having(sql`count(persons.id)`, '>', 1)
      .execute();

    // Household name duplicates
    const duplicateNamesInSameHousehold = await db
      .selectFrom('persons')
      .select([
        sql<string>`lower(first_name)`.as('first_name_lower'),
        sql<string>`lower(last_name)`.as('last_name_lower'),
        'household_id',
      ])
      .select((eb) => [eb.fn.agg<string[]>('array_agg', ['persons.id']).as('ids')])
      .where('tenant_id', '=', tenantId)
      .where('first_name', 'is not', null)
      .where('last_name', 'is not', null)
      .where(sql`trim(first_name)`, '!=', '')
      .where(sql`trim(last_name)`, '!=', '')
      .where('household_id', 'is not', null)
      .$if(!!placeholderHhId, (qb) => qb.where('household_id', '!=', placeholderHhId as string))
      .groupBy([sql`lower(first_name)`, sql`lower(last_name)`, 'household_id'])
      .having(sql`count(persons.id)`, '>', 1)
      .execute();

    // Address name duplicates
    const duplicateNamesInSameAddress = await db
      .selectFrom('persons')
      .innerJoin('households', 'persons.household_id', 'households.id')
      .select([
        sql<string>`lower(persons.first_name)`.as('first_name_lower'),
        sql<string>`lower(persons.last_name)`.as('last_name_lower'),
        'households.address_fp_full',
      ])
      .select((eb) => [eb.fn.agg<string[]>('array_agg', ['persons.id']).as('ids')])
      .where('persons.tenant_id', '=', tenantId)
      .where('persons.first_name', 'is not', null)
      .where('persons.last_name', 'is not', null)
      .where(sql`trim(persons.first_name)`, '!=', '')
      .where(sql`trim(persons.last_name)`, '!=', '')
      .where('households.address_fp_full', 'is not', null)
      .where(sql`trim(households.address_fp_full)`, '!=', '')
      .groupBy([sql`lower(persons.first_name)`, sql`lower(persons.last_name)`, 'households.address_fp_full'])
      .having(sql`count(persons.id)`, '>', 1)
      // Only CROSS-household matches: two people with one name inside a single household are
      // already the "Same Household" group above, and flagging them here too would put the
      // identical pair on the Duplicates page twice under two different reasons.
      .having(sql`count(distinct persons.household_id)`, '>', 1)
      .execute();

    // 3. Collect names of people to construct friendly reasons
    const allMatchingPersonIds = new Set<string>();
    const collectIds = (groups: Array<{ ids: string[] }>) => {
      for (const g of groups) {
        if (Array.isArray(g.ids)) {
          g.ids.forEach((id) => allMatchingPersonIds.add(String(id)));
        }
      }
    };
    collectIds(duplicateEmails);
    collectIds(duplicateNamesInSameHousehold);
    collectIds(duplicateNamesInSameAddress);

    const personsMap = new Map<string, { first_name: string | null; last_name: string | null }>();
    for (const ids of chunk([...allMatchingPersonIds])) {
      const dbRows = await db
        .selectFrom('persons')
        .select(['id', 'first_name', 'last_name'])
        .where('tenant_id', '=', tenantId)
        .where('id', 'in', ids)
        .execute();
      for (const row of dbRows) {
        personsMap.set(String(row.id), { first_name: row.first_name, last_name: row.last_name });
      }
    }

    const inserts: DuplicateRow[] = [];

    // Email duplicates
    for (const group of duplicateEmails) {
      const email = group.email_lower;
      const key = `email:${email}`;
      const reason = `Matching Email: "${email}"`;
      for (const id of group.ids) {
        inserts.push({
          tenant_id: tenantId,
          group_key: key,
          person_id: String(id),
          reason,
        });
      }
    }

    // Household name duplicates
    for (const group of duplicateNamesInSameHousehold) {
      const key = `household:${group.household_id}:${group.first_name_lower}:${group.last_name_lower}`;
      const firstPerson = personsMap.get(String(group.ids[0]));
      const reason =
        `Matching Name at Same Household: "${firstPerson?.first_name || ''} ${firstPerson?.last_name || ''}"`
          .replace(/\s{2,}/g, ' ')
          .trim();
      for (const id of group.ids) {
        inserts.push({
          tenant_id: tenantId,
          group_key: key,
          person_id: String(id),
          reason,
        });
      }
    }

    // Address name duplicates
    for (const group of duplicateNamesInSameAddress) {
      const key = `address:${group.address_fp_full}:${group.first_name_lower}:${group.last_name_lower}`;
      const firstPerson = personsMap.get(String(group.ids[0]));
      const reason = `Matching Name at Same Address: "${firstPerson?.first_name || ''} ${firstPerson?.last_name || ''}"`
        .replace(/\s{2,}/g, ' ')
        .trim();
      for (const id of group.ids) {
        inserts.push({
          tenant_id: tenantId,
          group_key: key,
          person_id: String(id),
          reason,
        });
      }
    }
    // --- HOUSEHOLDS DUPLICATES ---
    const duplicateAddresses = await db
      .selectFrom('households')
      .select(['address_fp_full'])
      .select((eb) => [
        eb.fn.count('households.id').as('match_count'),
        eb.fn.agg<string[]>('array_agg', ['households.id']).as('ids'),
      ])
      .where('tenant_id', '=', tenantId)
      .where('address_fp_full', 'is not', null)
      .where(sql`trim(address_fp_full)`, '!=', '')
      .$if(!!placeholderHhId, (qb) => qb.where('id', '!=', placeholderHhId as string))
      .groupBy('address_fp_full')
      .having(sql`count(households.id)`, '>', 1)
      .execute();

    const hhIds = new Set<string>();
    for (const group of duplicateAddresses) {
      if (Array.isArray(group.ids)) {
        group.ids.forEach((id) => hhIds.add(String(id)));
      }
    }

    if (hhIds.size > 0) {
      const loadHouseholds = (ids: string[]) =>
        db
          .selectFrom('households')
          .select(['id', 'street_num', 'street1', 'street2', 'city', 'state', 'zip', 'country', 'apt'])
          .where('tenant_id', '=', tenantId)
          .where('id', 'in', ids)
          .execute();

      // Typed off the query itself rather than Record<string, unknown> — the frontend
      // type-checks this file through the tRPC router graph under
      // noPropertyAccessFromIndexSignature, where `first.street_num` on an index type fails.
      type HouseholdRow = Awaited<ReturnType<typeof loadHouseholds>>[number];
      const hhMap = new Map<string, HouseholdRow>();
      for (const ids of chunk([...hhIds])) {
        for (const row of await loadHouseholds(ids)) hhMap.set(String(row.id), row);
      }

      for (const group of duplicateAddresses) {
        const groupHouseholds = group.ids
          .map((id) => hhMap.get(String(id)))
          .filter((x): x is HouseholdRow => x != null);

        if (groupHouseholds.length > 1) {
          const first = groupHouseholds[0];
          const addrStr = [first?.street_num, first?.street1, first?.apt, first?.city, first?.state, first?.zip]
            .filter(Boolean)
            .join(' ');
          const reason = `Matching Address: "${addrStr}"`;
          const key = `household:fp:${group.address_fp_full}`;

          for (const hh of groupHouseholds) {
            inserts.push({
              tenant_id: tenantId,
              group_key: key,
              household_id: String(hh.id),
              person_id: null,
              reason,
            });
          }
        }
      }
    }

    // --- COMPANIES DUPLICATES ---
    const duplicateNames = await db
      .selectFrom('companies')
      .select([sql<string>`lower(trim(name))`.as('name_lower')])
      .select((eb) => [
        eb.fn.count('companies.id').as('match_count'),
        eb.fn.agg<string[]>('array_agg', ['companies.id']).as('ids'),
      ])
      .where('tenant_id', '=', tenantId)
      .where('name', 'is not', null)
      .where(sql`trim(name)`, '!=', '')
      .groupBy(sql`lower(trim(name))`)
      .having(sql`count(companies.id)`, '>', 1)
      .execute();

    const companyIds = new Set<string>();
    for (const group of duplicateNames) {
      if (Array.isArray(group.ids)) {
        group.ids.forEach((id) => companyIds.add(String(id)));
      }
    }

    if (companyIds.size > 0) {
      const loadCompanies = (ids: string[]) =>
        db
          .selectFrom('companies')
          .select(['id', 'name'])
          .where('tenant_id', '=', tenantId)
          .where('id', 'in', ids)
          .execute();

      type CompanyRow = Awaited<ReturnType<typeof loadCompanies>>[number];
      const companyMap = new Map<string, CompanyRow>();
      for (const ids of chunk([...companyIds])) {
        for (const row of await loadCompanies(ids)) companyMap.set(String(row.id), row);
      }

      for (const group of duplicateNames) {
        const groupCompanies = group.ids
          .map((id) => companyMap.get(String(id)))
          .filter((x): x is CompanyRow => x != null);

        if (groupCompanies.length > 1) {
          const first = groupCompanies[0];
          const reason = `Matching Company Name: "${first?.name}"`;
          const key = `company:name:${group.name_lower}`;

          for (const c of groupCompanies) {
            inserts.push({
              tenant_id: tenantId,
              group_key: key,
              company_id: String(c.id),
              person_id: null,
              reason,
            });
          }
        }
      }
    }

    return inserts;
  }
}
