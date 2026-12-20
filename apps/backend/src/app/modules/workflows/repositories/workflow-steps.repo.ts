import type { Kysely, Selectable, Transaction } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

type WorkflowStepRow = Selectable<Models['workflow_steps']>;

export class WorkflowStepsRepo extends BaseRepository<'workflow_steps'> {
  constructor() {
    super('workflow_steps');
  }

  /** Every column of one workflow's steps, in step order. */
  public findStepsForWorkflow(
    input: { tenant_id: string; workflow_id: string },
    trx?: Transaction<Models>,
  ): Promise<WorkflowStepRow[]> {
    const db = trx || this.db;
    return db
      .selectFrom('workflow_steps')
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', '=', input.workflow_id)
      .orderBy('step_number', 'asc')
      .execute();
  }

  /** The step number and every content-bearing column of one workflow's steps, in step order. */
  public findStepContentForWorkflow(
    input: { tenant_id: string; workflow_id: string },
    trx: Transaction<Models>,
  ): Promise<
    Pick<
      WorkflowStepRow,
      | 'step_number'
      | 'kind'
      | 'config'
      | 'subject'
      | 'preview_text'
      | 'html_content'
      | 'plain_text_content'
      | 'delay_days'
      | 'delay_unit'
    >[]
  > {
    return trx
      .selectFrom('workflow_steps')
      .select([
        'step_number',
        'kind',
        'config',
        'subject',
        'preview_text',
        'html_content',
        'plain_text_content',
        'delay_days',
        'delay_unit',
      ])
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', '=', input.workflow_id)
      .orderBy('step_number', 'asc')
      .execute();
  }

  /** Remove all of one workflow's steps. */
  public async deleteStepsForWorkflow(
    input: { tenant_id: string; workflow_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .deleteFrom('workflow_steps')
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', '=', input.workflow_id)
      .execute();
  }

  /** Insert the given step rows. */
  public async insertSteps(
    rows: OperationDataType<'workflow_steps', 'insert'>[],
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx.insertInto('workflow_steps').values(rows).execute();
  }

  /** The lowest step number of one workflow; undefined when it has no steps. */
  public findFirstStepNumber(
    input: { tenant_id: string; workflow_id: string },
    db: Transaction<Models> | Kysely<Models>,
  ): Promise<Pick<WorkflowStepRow, 'step_number'> | undefined> {
    return db
      .selectFrom('workflow_steps')
      .select(['step_number'])
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', '=', input.workflow_id)
      .orderBy('step_number', 'asc')
      .executeTakeFirst();
  }

  /** The columns the automations list shows for the steps of the given workflows, in step order. */
  public findListStepsForWorkflows(input: {
    tenant_id: string;
    workflow_ids: string[];
  }): Promise<
    Pick<WorkflowStepRow, 'workflow_id' | 'step_number' | 'kind' | 'config' | 'delay_days' | 'delay_unit' | 'subject'>[]
  > {
    return this.db
      .selectFrom('workflow_steps')
      .select(['workflow_id', 'step_number', 'kind', 'config', 'delay_days', 'delay_unit', 'subject'])
      .where('tenant_id', '=', input.tenant_id)
      .where('workflow_id', 'in', input.workflow_ids)
      .orderBy('step_number', 'asc')
      .execute();
  }
}
