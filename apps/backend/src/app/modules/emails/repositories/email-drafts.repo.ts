import { BaseRepository } from '../../../lib/base.repo';
import type { OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

export class EmailDraftsRepo extends BaseRepository<'email_drafts'> {
  constructor() {
    super('email_drafts');
  }

  public async countByUser(tenant_id: string, campaign_id: string, user_id: string): Promise<number> {
    const res = await this.getSelect()
      .select((eb) => eb.fn.count('id').as('count'))
      .where('tenant_id', '=', tenant_id)
      .where('campaign_id', '=', campaign_id)
      .where('user_id', '=', user_id)
      .executeTakeFirst();
    return Number(res?.count ?? 0);
  }

  /** One draft by id, tenant-scoped, with the row's real column types (the generic getOneBy infers `{}`). */
  public getByIdForTenant(tenant_id: string, id: string) {
    return this.getSelect().selectAll().where('tenant_id', '=', tenant_id).where('id', '=', id).executeTakeFirst();
  }

  public listByUser(tenant_id: string, campaign_id: string, user_id: string, limit?: number, offset?: number) {
    let q = this.getSelect()
      .selectAll()
      .where('tenant_id', '=', tenant_id)
      .where('campaign_id', '=', campaign_id)
      .where('user_id', '=', user_id)
      .orderBy('updated_at', 'desc')
      // Paging tiebreaker: `updated_at` alone is not unique, so limit/offset pages
      // could repeat or skip drafts when timestamps collide.
      .orderBy('id', 'desc');

    if (typeof limit === 'number') q = q.limit(limit);
    if (typeof offset === 'number') q = q.offset(offset);

    return q.execute();
  }

  public async saveDraft(
    tenant_id: string,
    campaign_id: string,
    user_id: string,
    draft: {
      id?: string;
      to_list: string[];
      cc_list?: string[];
      bcc_list?: string[];
      subject?: string;
      body_html?: string;
      body_delta?: unknown;
    },
  ) {
    const row: OperationDataType<'email_drafts', 'insert'> = {
      tenant_id,
      campaign_id,
      user_id,
      to_list: draft.to_list || [],
      cc_list: draft.cc_list || [],
      bcc_list: draft.bcc_list || [],
      subject: draft.subject ?? null,
      body_html: draft.body_html ?? null,
      body_delta: draft.body_delta ?? null,
      meta: null,
      thread_id: null,
      is_locked: false,
      createdby_id: user_id,
      updatedby_id: user_id,
    } as OperationDataType<'email_drafts', 'insert'>;

    if (draft.id) {
      const upd = row as OperationDataType<'email_drafts', 'update'>;
      return this.update({ tenant_id, id: draft.id, row: upd });
    }
    return this.add({ row });
  }
}
