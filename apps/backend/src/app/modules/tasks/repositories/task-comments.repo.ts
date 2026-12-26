import type { Transaction } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

export class TaskCommentsRepo extends BaseRepository<'task_comments'> {
  constructor() {
    super('task_comments');
  }

  public getByTaskId(tenant_id: string, task_id: string) {
    return this.getManyBy('task_id', { tenant_id, value: task_id });
  }

  /**
   * Queue the job that notifies the people mentioned in a comment. Written on `trx` when the
   * caller has one, so a rolled-back comment leaves no job behind.
   */
  public async enqueueMentionsJob(
    input: { tenant_id: string; commentText: string; commentLink: string; authorId: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    await (trx ?? this.db)
      .insertInto('background_jobs')
      .values({
        tenant_id: input.tenant_id,
        queue: 'default',
        status: 'pending',
        payload: JSON.stringify({
          type: 'process_mentions',
          tenant_id: input.tenant_id,
          commentText: input.commentText,
          commentLink: input.commentLink,
          authorId: input.authorId,
        }),
        run_at: new Date(),
        max_attempts: 3,
      })
      .execute();
  }
}
