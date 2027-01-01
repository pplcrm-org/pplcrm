import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import { typedPattern } from '../../../lib/like-escape';
import type { OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import {
  type EmailAnswerLink,
  EmailAnswerLinkObj,
} from '../../../../../../../libs/common/src/lib/schemas/emails.schema';

/**
 * The email a draft answers, read from `email_drafts.meta` (`{ answering: { emailId, kind } }`).
 * Undefined when the draft answers nothing or the stored value is not one we wrote.
 */
export function answeringOfDraftMeta(meta: unknown): EmailAnswerLink | undefined {
  const value: unknown = typeof meta === 'string' ? safeJson(meta) : meta;
  if (typeof value !== 'object' || value === null || !('answering' in value)) return undefined;
  const parsed = EmailAnswerLinkObj.safeParse(value.answering);
  return parsed.success ? parsed.data : undefined;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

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

  /**
   * One of this user's own drafts, with the row's real column types (the generic getOneBy infers `{}`).
   *
   * Drafts are private to the person writing them — the Drafts folder lists only your own — so every
   * read, update and delete by id is limited to `user_id` as well. Another user's draft id finds nothing.
   */
  public getOwnDraft(tenant_id: string, user_id: string, id: string) {
    return this.getSelect()
      .selectAll()
      .where('tenant_id', '=', tenant_id)
      .where('user_id', '=', user_id)
      .where('id', '=', id)
      .executeTakeFirst();
  }

  /** Deletes one of this user's own drafts. Returns false when they have no draft with this id. */
  public async deleteOwnDraft(tenant_id: string, user_id: string, id: string): Promise<boolean> {
    const res = await this.getDelete()
      .where('tenant_id', '=', tenant_id)
      .where('user_id', '=', user_id)
      .where('id', '=', id)
      .executeTakeFirst();
    return Number(res.numDeletedRows ?? 0) > 0;
  }

  /** One page of the Drafts folder. Without the text: a draft can be megabytes, and the list does not show it. */
  public listByUser(
    tenant_id: string,
    campaign_id: string,
    user_id: string,
    limit?: number,
    offset?: number,
    search?: string,
  ) {
    let q = this.getSelect()
      .select(['id', 'to_list', 'subject', 'updated_at'])
      .where('tenant_id', '=', tenant_id)
      .where('campaign_id', '=', campaign_id)
      .where('user_id', '=', user_id)
      .orderBy('updated_at', 'desc')
      // Paging tiebreaker: `updated_at` alone is not unique, so limit/offset pages
      // could repeat or skip drafts when timestamps collide.
      .orderBy('id', 'desc');

    // A draft has no sender, so its recipients are searched instead. The list is a JSON array.
    if (search) {
      const pattern = `%${typedPattern(search)}%`;
      q = q.where((eb) =>
        eb.or([
          eb('subject', 'ilike', pattern),
          sql<boolean>`EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(to_list) = 'array' THEN to_list ELSE '[]' END) AS r(address)
            WHERE r.address ILIKE ${pattern})`,
        ]),
      );
    }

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
      /**
       * The email this draft answers (Reply / Reply all / Forward). `null` clears it; left out, an
       * update keeps what the draft had.
       */
      answering?: EmailAnswerLink | null;
    },
  ) {
    // The lists are jsonb. node-postgres sends a JS array as a Postgres ARRAY literal
    // ('{"a@x.org"}'), which is not valid JSON, so any draft with a recipient failed to save. An
    // empty array became '{}' (an empty JSON object), which is why drafts without recipients
    // worked and hid the fault. Send JSON text instead.
    const content = {
      to_list: JSON.stringify(draft.to_list || []),
      cc_list: JSON.stringify(draft.cc_list || []),
      bcc_list: JSON.stringify(draft.bcc_list || []),
      subject: draft.subject ?? null,
      body_html: draft.body_html ?? null,
      body_delta: draft.body_delta ?? null,
      // jsonb as JSON text, for the reason above.
      ...(draft.answering !== undefined
        ? { meta: draft.answering ? JSON.stringify({ answering: draft.answering }) : null }
        : {}),
    };

    if (draft.id) {
      // An update changes only the content. The owner and the campaign stay as they were: saving
      // must not hand someone else's draft to the caller, or move a draft to another campaign.
      return this.getUpdate()
        .set({ ...content, updatedby_id: user_id })
        .where('tenant_id', '=', tenant_id)
        .where('user_id', '=', user_id)
        .where('id', '=', draft.id)
        .returningAll()
        .executeTakeFirst();
    }

    const row: OperationDataType<'email_drafts', 'insert'> = {
      tenant_id,
      campaign_id,
      user_id,
      meta: null,
      ...content,
      thread_id: null,
      is_locked: false,
      createdby_id: user_id,
      updatedby_id: user_id,
    } as OperationDataType<'email_drafts', 'insert'>;
    return this.add({ row });
  }
}
