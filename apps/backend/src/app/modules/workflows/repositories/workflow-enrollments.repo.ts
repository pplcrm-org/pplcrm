import type { QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { resolvePageWindow } from '../../../lib/paging';
import { sql } from 'kysely';
import type { Kysely, Selectable, Transaction } from 'kysely';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

type EnrollmentRow = Selectable<Models['workflow_enrollments']>;
type PersonRow = Selectable<Models['persons']>;

export class WorkflowEnrollmentsRepo extends BaseRepository<'workflow_enrollments'> {
  constructor() {
    super('workflow_enrollments');
  }

  public async getEnrollmentsWithPersonDetails(
    input: {
      tenant_id: string;
      workflow_id: string;
      options?: QueryParams<'workflow_enrollments'>;
    },
    trx?: Transaction<Models>,
  ) {
    const options = input.options || {};
    const page = resolvePageWindow(options, 50);

    const query = this.getSelect(trx)
      .innerJoin('persons', 'persons.id', 'workflow_enrollments.person_id')
      .select([
        'workflow_enrollments.id',
        'workflow_enrollments.tenant_id',
        'workflow_enrollments.workflow_id',
        'workflow_enrollments.person_id',
        'workflow_enrollments.status',
        'workflow_enrollments.current_step_number',
        'workflow_enrollments.next_run_at',
        'workflow_enrollments.enrolled_at',
        'workflow_enrollments.created_at',
        'workflow_enrollments.updated_at',
        'persons.first_name as person_first_name',
        'persons.last_name as person_last_name',
        'persons.email as person_email',
      ])
      .where('workflow_enrollments.tenant_id', '=', input.tenant_id)
      .where('workflow_enrollments.workflow_id', '=', input.workflow_id)
      .orderBy('workflow_enrollments.enrolled_at', 'desc')
      .orderBy('workflow_enrollments.id', 'desc')
      .offset(page.offset)
      .limit(page.limit);

    const rows = await query.execute();
    return rows.map((row) => ({
      ...row,
      id: String(row.id),
      workflow_id: String(row.workflow_id),
      person_id: String(row.person_id),
    }));
  }

  /** How many enrollments a workflow has in all, and how many of them are active. */
  public async countEnrollments(input: {
    tenant_id: string;
    workflow_id: string;
  }): Promise<{ total: number; active: number }> {
    const row = await this.db
      .selectFrom('workflow_enrollments')
      .select((eb) => [
        eb.fn.countAll<string>().as('total'),
        eb.fn.countAll<string>().filterWhere('status', '=', 'active').as('active'),
      ])
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', '=', input.workflow_id)
      .executeTakeFirstOrThrow();
    return { total: Number(row.total), active: Number(row.active) };
  }

  /**
   * Locks every active enrollment in one workflow until the transaction ends, in id order, and
   * returns its id and current step number. When another transaction is working on one of them, this
   * waits and returns what that transaction left.
   */
  public lockActiveEnrollmentSteps(
    input: { tenant_id: string; workflow_id: string },
    trx: Transaction<Models>,
  ): Promise<Pick<EnrollmentRow, 'id' | 'current_step_number'>[]> {
    return trx
      .selectFrom('workflow_enrollments')
      .select(['id', 'current_step_number'])
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', '=', input.workflow_id)
      .where('status', '=', 'active')
      .orderBy('id')
      .forUpdate()
      .execute();
  }

  /** Move one enrollment to another step number. */
  public async setCurrentStepNumber(
    input: { tenant_id: string; id: EnrollmentRow['id']; current_step_number: number },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('workflow_enrollments')
      .set({ current_step_number: input.current_step_number, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** Mark one enrollment completed and clear its next run time. */
  public async markCompleted(
    input: { tenant_id: string; id: EnrollmentRow['id'] },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('workflow_enrollments')
      .set({ status: 'completed', next_run_at: null, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** The person's active enrollment in one workflow, if there is one. */
  public findActiveEnrollmentId(
    input: { tenant_id: string; workflow_id: string; person_id: string },
    db: Transaction<Models> | Kysely<Models>,
  ): Promise<Pick<EnrollmentRow, 'id'> | undefined> {
    return db
      .selectFrom('workflow_enrollments')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', '=', input.workflow_id)
      .where('person_id', '=', input.person_id)
      .where('status', '=', 'active')
      .executeTakeFirst();
  }

  /**
   * Insert an active enrollment. Returns undefined when a unique index refuses the row: the person
   * already has an active enrollment in the workflow, or the event in `trigger_key` already enrolled
   * them.
   */
  public insertActiveEnrollment(
    row: OperationDataType<'workflow_enrollments', 'insert'>,
    db: Transaction<Models> | Kysely<Models>,
  ): Promise<EnrollmentRow | undefined> {
    return (
      db
        .insertInto('workflow_enrollments')
        .values(row)
        // No columns: Postgres accepts only one index by name here, and either may refuse the row.
        .onConflict((oc) => oc.doNothing())
        .returningAll()
        .executeTakeFirst()
    );
  }

  /** The workflow, person and status of one enrollment; undefined when it is not in the tenant. */
  public findEnrollmentStatus(
    input: { tenant_id: string; id: string },
    trx: Transaction<Models>,
  ): Promise<Pick<EnrollmentRow, 'id' | 'workflow_id' | 'person_id' | 'status'> | undefined> {
    return trx
      .selectFrom('workflow_enrollments')
      .select(['id', 'workflow_id', 'person_id', 'status'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /** Mark one enrollment cancelled and clear its next run time. */
  public async markCancelled(input: { tenant_id: string; id: string }, trx: Transaction<Models>): Promise<void> {
    await trx
      .updateTable('workflow_enrollments')
      .set({
        status: 'cancelled',
        next_run_at: null,
        updated_at: new Date(),
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /** The id, name and email address of one person; undefined when the person is not in the tenant. */
  public findPersonSummary(
    input: { tenant_id: string; person_id: string },
    db: Transaction<Models> | Kysely<Models>,
  ): Promise<Pick<PersonRow, 'id' | 'first_name' | 'last_name' | 'email'> | undefined> {
    return db
      .selectFrom('persons')
      .select(['id', 'first_name', 'last_name', 'email'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.person_id)
      .executeTakeFirst();
  }

  /** The name of one person; undefined when the person is not in the tenant. */
  public findPersonName(
    input: { tenant_id: string; person_id: PersonRow['id'] },
    trx: Transaction<Models>,
  ): Promise<Pick<PersonRow, 'first_name' | 'last_name'> | undefined> {
    return trx
      .selectFrom('persons')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.person_id)
      .executeTakeFirst();
  }

  /** Every column of one person; undefined when the person is not in the tenant. */
  public findPersonRow(
    input: { tenant_id: string; person_id: string },
    db: Transaction<Models> | Kysely<Models>,
  ): Promise<PersonRow | undefined> {
    return db
      .selectFrom('persons')
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.person_id)
      .executeTakeFirst();
  }

  /** Open the savepoint that confines one enrollment attempt on the caller's transaction. */
  public async openEnrollSavepoint(trx: Transaction<Models> | Kysely<Models>): Promise<void> {
    await sql`SAVEPOINT workflow_enroll_attempt`.execute(trx);
  }

  /** Release the enrollment savepoint after a successful attempt. */
  public async releaseEnrollSavepoint(trx: Transaction<Models> | Kysely<Models>): Promise<void> {
    await sql`RELEASE SAVEPOINT workflow_enroll_attempt`.execute(trx);
  }

  /** Undo a failed enrollment attempt back to the savepoint. */
  public async rollbackToEnrollSavepoint(trx: Transaction<Models> | Kysely<Models>): Promise<void> {
    await sql`ROLLBACK TO SAVEPOINT workflow_enroll_attempt`.execute(trx);
  }
}
