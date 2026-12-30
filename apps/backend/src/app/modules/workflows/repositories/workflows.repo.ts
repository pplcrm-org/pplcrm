import type { WorkflowTriggerType } from '../../../../../../../libs/common/src';
import type { Kysely, Selectable, Transaction } from 'kysely';
import type { AnyQB } from '../../../lib/base.repo';
import { escapeLike } from '../../../lib/like-escape';
import { sql } from 'kysely';
import type { JoinedQueryParams, QueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import type { JobPayloadOf } from '../../../lib/jobs/job-payloads';
import { resolvePageWindow } from '../../../lib/paging';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

/** People per `trigger_tag_added` job, the same as a CSV import uses. */
const TAG_ADDED_JOB_SIZE = 500;

type WorkflowRow = Selectable<Models['workflows']>;

export class WorkflowsRepo extends BaseRepository<'workflows'> {
  constructor() {
    super('workflows');
  }

  public override async getAllWithCounts(
    input: {
      tenant_id: string;
      options?: QueryParams<'workflows'>;
    },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const options: JoinedQueryParams = input.options || {};
    const tenantId = input.tenant_id;
    const searchStr = this.normalizeSearch(options.searchStr);
    const filterModel = (options.filterModel ?? {}) as Record<string, Record<string, unknown>>;

    const page = resolvePageWindow(options, 100);

    const applyFilters = <QB extends AnyQB>(qb: QB) =>
      qb
        .where('workflows.tenant_id', '=', tenantId)
        .$if(!!searchStr, (qb) => {
          const text = searchStr;
          return qb.where(
            sql<boolean>`(
            LOWER(workflows.name) LIKE ${text} OR
            LOWER(workflows.description) LIKE ${text}
          )`,
          );
        })
        .$if(!!filterModel['name']?.['value'], (q) =>
          q.where('workflows.name', 'ilike', `%${escapeLike(String(filterModel['name']?.['value']))}%`),
        )
        .$if(!!filterModel['status']?.['value'], (q) =>
          q.where('workflows.status', '=', filterModel['status']?.['value']),
        )
        .$if(!!filterModel['trigger_type']?.['value'], (q) =>
          q.where('workflows.trigger_type', '=', filterModel['trigger_type']?.['value']),
        );

    const countResult = await applyFilters(this.getSelect(trx))
      .select(({ fn }) => [fn.count(sql`DISTINCT workflows.id`).as('total')])
      .execute();

    const count = Number(countResult[0]?.['total'] || 0);

    const rows = await applyFilters(this.getSelect(trx))
      .select([
        'workflows.id',
        'workflows.tenant_id',
        'workflows.name',
        'workflows.description',
        'workflows.trigger_type',
        'workflows.status',
        'workflows.createdby_id',
        'workflows.updatedby_id',
        'workflows.created_at',
        'workflows.updated_at',
      ])
      .select((eb) => [
        eb
          .selectFrom('workflow_steps')
          .select(({ fn }) => fn.count('workflow_steps.id').as('steps_count'))
          .whereRef('workflow_steps.workflow_id', '=', 'workflows.id')
          .as('steps_count'),
        eb
          .selectFrom('workflow_enrollments')
          .select(({ fn }) => fn.count('workflow_enrollments.id').as('active_enrollments_count'))
          .whereRef('workflow_enrollments.workflow_id', '=', 'workflows.id')
          .where('workflow_enrollments.status', '=', 'active')
          .as('active_enrollments_count'),
      ])
      .$if(!!options.sortModel?.length, (qb) =>
        (options.sortModel ?? []).reduce((acc, sort) => acc.orderBy(sql.ref(sort.colId), sort.sort), qb),
      )
      .orderBy('workflows.id')
      .offset(page.offset)
      .limit(page.limit)
      .execute();

    return {
      rows: rows.map((row) => ({
        ...row,
        id: String(row['id']),
        steps_count: Number(row['steps_count'] || 0),
        active_enrollments_count: Number(row['active_enrollments_count'] || 0),
      })),
      count,
    };
  }

  /** The trigger, status and trigger target stored for one workflow. */
  public findTriggerAndStatus(
    input: { tenant_id: string; id: string },
    trx?: Transaction<Models>,
  ): Promise<Pick<WorkflowRow, 'trigger_type' | 'status' | 'trigger_event_id'> | undefined> {
    return (trx ?? this.db)
      .selectFrom('workflows')
      .select(['trigger_type', 'status', 'trigger_event_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /** The trigger and message class stored for one workflow. */
  public findTriggerAndMessageClass(input: {
    tenant_id: string;
    id: string;
  }): Promise<Pick<WorkflowRow, 'trigger_type' | 'message_class'> | undefined> {
    return this.db
      .selectFrom('workflows')
      .select(['trigger_type', 'message_class'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /**
   * Locks one workflow until the transaction ends; undefined when it is not in the tenant. A second
   * save of its steps waits, and so does the automation job (it takes a shared lock). New enrollments
   * and runs, which only refer to the row, do not wait.
   */
  public lockWorkflow(
    input: { tenant_id: string; id: string },
    trx: Transaction<Models>,
  ): Promise<Pick<WorkflowRow, 'id'> | undefined> {
    return trx
      .selectFrom('workflows')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .forNoKeyUpdate()
      .executeTakeFirst();
  }

  /** The id, status and name of one workflow; undefined when it is not in the tenant. */
  public findWorkflowStatusAndName(
    input: { tenant_id: string; id: string },
    db: Transaction<Models> | Kysely<Models>,
  ): Promise<Pick<WorkflowRow, 'id' | 'status' | 'name'> | undefined> {
    return db
      .selectFrom('workflows')
      .select(['id', 'status', 'name'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /** The id and name of one workflow, read on the given transaction. */
  public findWorkflowName(
    input: { tenant_id: string; id: string },
    trx: Transaction<Models>,
  ): Promise<Pick<WorkflowRow, 'id' | 'name'> | undefined> {
    return trx
      .selectFrom('workflows')
      .select(['id', 'name'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /** The campaign whose facts the conditions of one automation read, or null. */
  public async findConditionsCampaign(input: { tenant_id: string; id: string }): Promise<string | null> {
    const row = await this.db
      .selectFrom('workflows')
      .select('conditions_campaign_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
    return row?.conditions_campaign_id == null ? null : String(row.conditions_campaign_id);
  }

  /** Write a workflow's status, recording who changed it. */
  public async setWorkflowStatus(
    input: { tenant_id: string; id: string; status: 'active' | 'paused'; user_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('workflows')
      .set({ status: input.status, updatedby_id: input.user_id, updated_at: new Date() })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }

  /**
   * The active workflows a trigger starts. With a trigger target, the workflows that name that
   * target and the workflows that name none; without one, only the workflows that name none.
   * `except_workflow_id` is left out: the automation whose own step caused the event.
   */
  public findActiveWorkflowsForTrigger(
    input: {
      tenant_id: string;
      trigger_type: WorkflowTriggerType;
      trigger_event_id: string | null | undefined;
      except_workflow_id?: string;
    },
    trx?: Transaction<Models> | Kysely<Models>,
  ): Promise<Pick<WorkflowRow, 'id' | 'name' | 'conditions' | 'conditions_campaign_id'>[]> {
    const db = trx || this.db;
    const triggerEventId = input.trigger_event_id;
    let query = db
      .selectFrom('workflows')
      .select(['id', 'name', 'conditions', 'conditions_campaign_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('trigger_type', '=', input.trigger_type)
      .where('status', '=', 'active');

    if (triggerEventId) {
      query = query.where((eb) =>
        eb.or([eb('trigger_event_id', 'is', null), eb('trigger_event_id', '=', triggerEventId)]),
      );
    } else {
      query = query.where('trigger_event_id', 'is', null);
    }
    if (input.except_workflow_id) query = query.where('id', '!=', input.except_workflow_id);

    return query.execute();
  }

  /** Queues `trigger_tag_added` jobs for these people, at most TAG_ADDED_JOB_SIZE in each. */
  public async queueTagAddedJobs(
    input: { tenant_id: string; tag_id: string; tag_name: string; personIds: string[]; by_workflow_id?: string },
    db: Transaction<Models> | Kysely<Models>,
  ): Promise<void> {
    const { tenant_id, tag_id, tag_name, personIds, by_workflow_id } = input;
    const payloads: JobPayloadOf<'trigger_tag_added'>[] = [];
    for (let i = 0; i < personIds.length; i += TAG_ADDED_JOB_SIZE) {
      payloads.push({
        type: 'trigger_tag_added',
        tenant_id,
        by_workflow_id,
        pairs: personIds.slice(i, i + TAG_ADDED_JOB_SIZE).map((person_id) => ({ person_id, tag_id, tag_name })),
      });
    }
    if (payloads.length === 0) return;
    await db
      .insertInto('background_jobs')
      .values(
        payloads.map((payload) => ({
          tenant_id,
          queue: 'default',
          status: 'pending' as const,
          payload: JSON.stringify(payload),
          run_at: new Date(),
        })),
      )
      .execute();
  }

  /** The tenant's admin user id (`tenants.admin_id`), and what decides whether its automations run. */
  public findTenantAdminId(
    tenant_id: string,
    trx?: Transaction<Models> | Kysely<Models>,
  ): Promise<Pick<Selectable<Models['tenants']>, 'admin_id' | 'subscription_plan' | 'demo_mode_at'> | undefined> {
    const db = trx || this.db;
    return db
      .selectFrom('tenants')
      .select(['admin_id', 'subscription_plan', 'demo_mode_at'])
      .where('id', '=', tenant_id)
      .executeTakeFirst();
  }

  /** Every workflow of the tenant with the columns the automations list shows, newest first. */
  public findWorkflowsForList(
    tenant_id: string,
  ): Promise<
    Pick<WorkflowRow, 'id' | 'name' | 'description' | 'trigger_type' | 'trigger_event_id' | 'status' | 'conditions'>[]
  > {
    return this.db
      .selectFrom('workflows')
      .select(['id', 'name', 'description', 'trigger_type', 'trigger_event_id', 'status', 'conditions'])
      .where('tenant_id', '=', tenant_id)
      .orderBy('created_at', 'desc')
      .execute();
  }
}
