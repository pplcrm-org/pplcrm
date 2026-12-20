import type { Transaction } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

export class TaskSubtasksRepo extends BaseRepository<'task_subtasks'> {
  constructor() {
    super('task_subtasks');
  }

  /**
   * Ordered read for the task detail page — `position` asc is the manual drag
   * order; `created_at`/`id` are the deterministic tiebreak so brand-new subtasks
   * (all `position` 0 by default) still fall in a stable, oldest-first order.
   */
  public getByTaskIdOrdered(tenant_id: string, task_id: string, trx?: Transaction<Models>) {
    return this.getSelect(trx)
      .selectAll()
      .where('tenant_id', '=', tenant_id)
      .where('task_id', '=', task_id)
      .orderBy('position', 'asc')
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .execute();
  }

  /** The ids among `ids` that are subtasks of `task_id` in the tenant, read inside the reorder's transaction. */
  public findIdsOfTask(
    input: { tenant_id: string; task_id: string; ids: string[] },
    trx: Transaction<Models>,
  ): Promise<{ id: string }[]> {
    return trx
      .selectFrom('task_subtasks')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('task_id', '=', input.task_id)
      .where('id', 'in', input.ids)
      .execute();
  }

  /** Write one subtask's manual order position inside the reorder's transaction. */
  public async setPosition(
    input: { tenant_id: string; id: string; position: number; user_id: string },
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx
      .updateTable('task_subtasks')
      .set({ position: input.position, updatedby_id: input.user_id } as OperationDataType<'task_subtasks', 'update'>)
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .execute();
  }
}
