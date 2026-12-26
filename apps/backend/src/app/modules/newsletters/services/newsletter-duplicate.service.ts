import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Selectable, Transaction } from 'kysely';

import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { readSegmentNames } from '../../../lib/newsletter-audience';
import {
  duplicateExcludesHouseholdsMessage,
  duplicateLostExclusionsMessage,
  readTargetListIds,
  type TargetListIds,
} from '../target-lists';
import { NewsletterService } from './newsletter-service.base';

const NUMERIC_ID = /^\d+$/;

export class NewsletterDuplicateService extends NewsletterService {
  /**
   * A new draft with the content, the audience and the sender of a stored newsletter, in the same
   * campaign. Delivery figures and the send date are not copied.
   *
   * Refused when something the newsletter excludes can no longer be applied: the copy would go to
   * people who were left out before, and nothing on it would say so.
   */
  public async duplicate(tenant_id: string, id: string, userId: string): Promise<{ id: string; name: string }> {
    const original = (await this.getOneById({ tenant_id, id })) as Selectable<Models['newsletters']> | undefined;
    if (!original) throw new NotFoundError('We couldn’t find that newsletter. It may have been deleted.');
    if (original.resend_of_id != null) {
      throw new BadRequestError(
        'This newsletter is a resend, which leaves out the people who opened the original. A copy would go to them ' +
          'too, so it cannot be duplicated. Duplicate the original newsletter instead.',
      );
    }

    const name = `${original.name} (copy)`;
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const targetLists = await this.keptTargetLists(tenant_id, original, trx);
        const row = {
          tenant_id,
          campaign_id: String(original.campaign_id),
          name,
          status: 'draft',
          subject: original.subject,
          preview_text: original.preview_text,
          summary: original.summary,
          html_content: original.html_content,
          plain_text_content: original.plain_text_content,
          audience_description: original.audience_description,
          // Null means the workspace default, for the copy as for the original.
          from_name: original.from_name,
          from_email: original.from_email,
          target_lists: JSON.stringify(targetLists),
          segments: original.segments == null ? null : JSON.stringify(readSegmentNames(original.segments)),
          createdby_id: userId,
          updatedby_id: userId,
        } as OperationDataType<'newsletters', 'insert'>;
        const copy = await this.add(row, trx);
        return { id: String(copy.id), name };
      });
  }

  /**
   * The lists the copy includes and excludes. The lists are locked until the transaction ends, so none
   * can be deleted in the meantime. An included list that is gone, or that holds households, reached
   * nobody and is left out; an exclusion is never left out.
   */
  private async keptTargetLists(
    tenant_id: string,
    original: Selectable<Models['newsletters']>,
    trx: Transaction<Models>,
  ): Promise<TargetListIds> {
    const targets = await this.getRepo().findTargetListModes({ tenant_id, newsletter_id: String(original.id) }, trx);
    const idsOf = (mode: string): string[] => targets.filter((t) => t.mode === mode).map((t) => String(t.list_id));
    const include = idsOf('include');
    // The rows of a deleted list are gone; the target_lists column still has its id.
    const stored = readTargetListIds(original.target_lists).exclude.filter((listId) => NUMERIC_ID.test(listId));
    const exclude = [...new Set([...idsOf('exclude'), ...stored])];

    const ids = [...new Set([...include, ...exclude])];
    const found = ids.length === 0 ? [] : await this.getRepo().findExistingLists({ tenant_id, ids }, trx);
    const foundById = new Map(found.map((list) => [String(list.id), list]));

    const lostLists = exclude.filter((listId) => !foundById.has(listId));
    const { names: lostNames } = await this.getRepo().findLostExclusions(
      { tenant_id, names: [...new Set(readSegmentNames(original.segments).exclude)], list_ids: [] },
      trx,
    );
    if (lostNames.length + lostLists.length > 0) {
      throw new BadRequestError(duplicateLostExclusionsMessage(lostNames, lostLists.length));
    }

    const isOfPeople = (listId: string): boolean => foundById.get(listId)?.object === 'people';
    const households = exclude.filter((listId) => !isOfPeople(listId));
    if (households.length > 0) {
      throw new BadRequestError(
        duplicateExcludesHouseholdsMessage(households.map((listId) => foundById.get(listId)?.name ?? listId)),
      );
    }
    return { include: include.filter(isOfPeople), exclude };
  }
}
