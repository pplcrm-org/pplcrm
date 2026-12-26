import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import type { OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { ForbiddenError, InternalError } from '../../../errors/app-errors';
import { logger } from '../../../logger';
import { HouseholdsServiceBase } from './households-service.base';

export class HouseholdTagsService extends HouseholdsServiceBase {
  public async attachTag(household_id: string, name: string, type: 'tag' | 'issue' = 'tag', auth: IAuthKeyPayload) {
    const placeholders = await this.getRepo().getPlaceholderIds(auth.tenant_id, [household_id]);
    if (placeholders.has(household_id)) {
      throw new ForbiddenError('Tags can’t be added to the placeholder household.');
    }

    const randomHexColor = () =>
      '#' +
      Math.floor(Math.random() * 0xffffff)
        .toString(16)
        .padStart(6, '0');
    const row = {
      name,
      color: randomHexColor(),
      tenant_id: auth.tenant_id,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
      type,
    };

    const tag = await this.tagsRepo.addOrGet({
      row: row as OperationDataType<'tags', 'insert'>,
      onConflictColumn: 'name',
    });

    return this.addToMap({
      tag_id: tag?.id as string | undefined,
      household_id,
      tenant_id: auth.tenant_id,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    });
  }

  /**
   * Attach one tag to many households in a single round trip — the grid's bulk "Add tag"
   * action. One INSERT … SELECT with a NOT EXISTS guard (the tag-merge shape): selecting from
   * `households` confirms tenant ownership of every id, and the placeholder household is
   * excluded rather than failing the whole batch the way the single attach refuses it.
   * The id array is capped at MAX_BULK_IDS by the router input.
   */
  public async attachTagToMany(
    household_ids: string[],
    name: string,
    type: 'tag' | 'issue' = 'tag',
    auth: IAuthKeyPayload,
  ): Promise<{ tagged: number }> {
    const placeholders = await this.getRepo().getPlaceholderIds(auth.tenant_id, household_ids);
    const targetIds = household_ids.filter((id) => !placeholders.has(id));
    if (targetIds.length === 0) return { tagged: 0 };

    const randomHexColor = () =>
      '#' +
      Math.floor(Math.random() * 0xffffff)
        .toString(16)
        .padStart(6, '0');
    const tag = await this.tagsRepo.addOrGet({
      row: {
        name,
        color: randomHexColor(),
        tenant_id: auth.tenant_id,
        createdby_id: auth.user_id,
        updatedby_id: auth.user_id,
        type,
      } as OperationDataType<'tags', 'insert'>,
      onConflictColumn: 'name',
    });
    if (!tag?.id) {
      throw new InternalError('Failed to add the tag');
    }
    const tagId = String(tag.id);
    const inserted = await this.mapHouseholdsTagRepo.addTagToHouseholdsMissingIt({
      tenant_id: auth.tenant_id,
      household_ids: targetIds,
      tag_id: tagId,
      user_id: auth.user_id,
    });

    return { tagged: inserted.length };
  }

  /**
   * Take one tag from many households in one statement: the grid's bulk "Remove tag" action.
   * Logs nothing, like the bulk attach. The id array is capped by the router input.
   */
  public async detachTagFromMany(
    household_ids: string[],
    name: string,
    type: 'tag' | 'issue' = 'tag',
    auth: IAuthKeyPayload,
  ): Promise<{ removed: number }> {
    const tag = await this.tagsRepo.getIdByName({ tenant_id: auth.tenant_id, name, type });
    if (!tag?.id) return { removed: 0 };
    const removed = await this.mapHouseholdsTagRepo.deleteTagFromHouseholds({
      tenant_id: auth.tenant_id,
      household_ids,
      tag_id: String(tag.id),
    });
    return { removed };
  }

  public async detachTag(
    tenant_id: string,
    household_id: string,
    tag_name: string,
    type: 'tag' | 'issue' = 'tag',
    userId?: string,
  ) {
    const placeholders = await this.getRepo().getPlaceholderIds(tenant_id, [household_id]);
    if (placeholders.has(household_id)) {
      throw new ForbiddenError('Tags can’t be removed from the placeholder household.');
    }

    const tag = await this.tagsRepo.getIdByName({ tenant_id, name: tag_name, type });
    if (tag?.id) {
      await this.mapHouseholdsTagRepo.deleteMapping(tenant_id, household_id, tag.id);
    }

    try {
      if (userId) {
        await this.userActivity.log({
          tenant_id,
          user_id: userId,
          activity: 'update',
          entity: 'households',
          entity_id: household_id,
          quantity: 1,
          metadata: { id: household_id, action: `detach_${type}`, name: tag_name },
        });
      }
    } catch (e) {
      logger.error({ err: e }, 'Failed to log detach tag activity');
    }
  }

  public getTags(id: string, auth: IAuthKeyPayload, type?: 'tag' | 'issue') {
    return this.getRepo().getTags(id, auth.tenant_id, type);
  }

  private async addToMap(row: {
    tag_id: string | undefined;
    household_id: string;
    tenant_id: string;
    createdby_id: string;
    updatedby_id: string;
  }) {
    if (!row.tag_id) {
      throw new InternalError('Failed to add the tag');
    }

    return await this.mapHouseholdsTagRepo.addIfMissing(row as OperationDataType<'map_households_tags', 'insert'>);
  }
}
