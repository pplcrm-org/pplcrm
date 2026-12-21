import type { Insertable, Selectable, Transaction } from 'kysely';

import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

export class EmailCommentsRepo extends BaseRepository<'email_comments'> {
  constructor() {
    super('email_comments');
  }

  public getForEmail(tenant_id: string, email_id: string) {
    return this.getManyBy('email_id', { tenant_id, value: email_id });
  }

  /** The email a comment was written on, and who wrote it. */
  public findEmailAndAuthorOfComment(
    tenant_id: string,
    comment_id: string,
  ): Promise<Pick<Selectable<Models['email_comments']>, 'email_id' | 'author_id'> | undefined> {
    return this.db
      .selectFrom('email_comments')
      .select(['email_id', 'author_id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', comment_id)
      .executeTakeFirst();
  }

  /** Queues a background job in the transaction that saved the comment it belongs to. */
  public async insertBackgroundJob(
    row: Insertable<Models['background_jobs']>,
    trx: Transaction<Models>,
  ): Promise<void> {
    await trx.insertInto('background_jobs').values(row).execute();
  }
}
