import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import type { OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { InternalError } from '../../../errors/app-errors';
import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import { PersonsServiceBase } from './persons-service.base';

export class PersonTagsService extends PersonsServiceBase {
  /**
   * Attach one tag to many people in a single round trip — the grid's bulk "Add tag" action.
   * The mapping write is ONE INSERT … SELECT with a NOT EXISTS guard (same shape as the tag
   * merge in tags.repo.ts): selecting from `persons` also confirms every id belongs to this
   * tenant, and RETURNING person_id yields exactly the people who were NEWLY tagged, so the
   * tag_added automations and Zapier are told only about them, through background jobs. The activity log gets one entry with the count, not N entries.
   * The id array is capped at MAX_BULK_IDS by the router input.
   */
  public async attachTagToMany(
    person_ids: string[],
    name: string,
    type: 'tag' | 'issue' = 'tag',
    auth: IAuthKeyPayload,
  ): Promise<{ tagged: number }> {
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
    // The automation and Zapier jobs are queued in the same transaction as the tags, so neither
    // can be stored without the other.
    const newlyTagged = await this.personsRepo.transaction().execute(async (trx) => {
      const inserted = await trx
        .insertInto('map_peoples_tags')
        .columns(['tenant_id', 'person_id', 'tag_id', 'createdby_id', 'updatedby_id'])
        .expression(
          trx
            .selectFrom('persons as p')
            .select((eb) => [
              eb.val(auth.tenant_id).as('tenant_id'),
              eb.ref('p.id').as('person_id'),
              eb.val(tagId).as('tag_id'),
              eb.val(auth.user_id).as('createdby_id'),
              eb.val(auth.user_id).as('updatedby_id'),
            ])
            .where('p.tenant_id', '=', auth.tenant_id)
            .where('p.id', 'in', person_ids)
            .where((eb) =>
              eb.not(
                eb.exists(
                  eb
                    .selectFrom('map_peoples_tags as m')
                    .select('m.tag_id')
                    .where('m.tenant_id', '=', auth.tenant_id)
                    .whereRef('m.person_id', '=', 'p.id')
                    .where('m.tag_id', '=', tagId),
                ),
              ),
            )
            // Two bulk tags of the same people wait for each other's rows in the same order.
            .orderBy('p.id'),
        )
        // Another request may be saving the same tag: its rows are not visible to the check above.
        .onConflict((oc) => oc.columns(['tenant_id', 'person_id', 'tag_id']).doNothing())
        .returning('person_id')
        .execute();
      const personIds = inserted.map((r) => String(r.person_id));
      if (personIds.length > 0) {
        await emitDomainEvent(
          { type: 'people.tag_added', tenantId: auth.tenant_id, personIds, tagId, tagName: name, tagType: type },
          trx,
        );
      }
      return personIds;
    });

    if (newlyTagged.length > 0) {
      try {
        await this.userActivity.log({
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'persons',
          quantity: newlyTagged.length,
          metadata: {
            action: `bulk_attach_${type}`,
            name,
            count: newlyTagged.length,
            ...(auth.source ? { source: auth.source } : {}),
          },
        });
      } catch (e) {
        logger.error({ err: e }, 'Failed to log bulk attach tag activity');
      }
    }

    return { tagged: newlyTagged.length };
  }

  /**
   * Take one tag from many people in one call: the grid's bulk "Remove tag" action. Only people who
   * had the tag are counted, logged and announced. The id array is capped by the router input.
   */
  public async detachTagFromMany(
    person_ids: string[],
    name: string,
    type: 'tag' | 'issue' = 'tag',
    auth: IAuthKeyPayload,
  ): Promise<{ removed: number }> {
    const tag = await this.tagsRepo.getIdByName({ tenant_id: auth.tenant_id, name, type });
    if (!tag?.id) return { removed: 0 };
    const tag_id = String(tag.id);

    const personIds = await this.personsRepo.transaction().execute(async (trx) => {
      const removed = await this.mapPersonsTagRepo.deleteTagFromPersons(
        { tenant_id: auth.tenant_id, person_ids, tag_id },
        trx,
      );
      if (removed.length > 0) {
        await emitDomainEvent(
          { type: 'people.tag_removed', tenantId: auth.tenant_id, personIds: removed, tagName: name, tagType: type },
          trx,
        );
      }
      return removed;
    });

    if (personIds.length > 0) {
      try {
        await this.userActivity.log({
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'persons',
          quantity: personIds.length,
          metadata: {
            action: `bulk_detach_${type}`,
            name,
            count: personIds.length,
            ...(auth.source ? { source: auth.source } : {}),
          },
        });
      } catch (e) {
        logger.error({ err: e }, 'Failed to log bulk detach tag activity');
      }
    }

    return { removed: personIds.length };
  }

  public async attachTag(person_id: string, name: string, type: 'tag' | 'issue' = 'tag', auth: IAuthKeyPayload) {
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

    const result = await this.addToMap({
      tag_id: tag?.id as string | undefined,
      person_id,
      tenant_id: auth.tenant_id,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    });

    // The person already had the tag: nothing changed, so there is nothing to announce or log.
    if (!result) return result;

    if (tag?.id) {
      try {
        // Starts the tag_added automations and tells Zapier.
        await emitDomainEvent({
          type: 'person.tag_added',
          tenantId: auth.tenant_id,
          personId: person_id,
          tagId: String(tag.id),
          tagName: name,
          tagType: type,
          origin: 'crm',
        });
      } catch (err) {
        logger.error({ err }, 'Failed to announce an added tag to automations and Zapier');
      }
    }

    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'update',
        entity: 'persons',
        entity_id: person_id,
        quantity: 1,
        metadata: {
          id: person_id,
          action: `attach_${type}`,
          name,
          ...(await this.labelFor(auth.tenant_id, person_id)),
          ...(auth.source ? { source: auth.source } : {}),
        },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log attach tag activity');
    }

    return result;
  }

  /** Changes no team, whatever the tag is called: who can be in a team follows `volunteer_status`. */
  public async detachTag(input: {
    tenant_id: string;
    person_id: string;
    name: string;
    type?: 'tag' | 'issue';
    user_id?: string;
    source?: string;
  }) {
    const tag = await this.tagsRepo.getIdByName({
      tenant_id: input.tenant_id,
      name: input.name,
      type: input.type ?? 'tag',
    });

    // Log and announce only a real removal. Otherwise a Zap that starts on "tag removed" and removes
    // the same tag would start itself without end.
    const removed = tag?.id
      ? await this.mapPersonsTagRepo.deleteMapping({
          tenant_id: input.tenant_id,
          person_id: input.person_id,
          tag_id: tag.id,
        })
      : false;

    try {
      if (removed && input.user_id) {
        await this.userActivity.log({
          tenant_id: input.tenant_id,
          user_id: input.user_id,
          activity: 'update',
          entity: 'persons',
          entity_id: input.person_id,
          quantity: 1,
          metadata: {
            id: input.person_id,
            action: `detach_${input.type ?? 'tag'}`,
            name: input.name,
            ...(await this.labelFor(input.tenant_id, input.person_id)),
            ...(input.source ? { source: input.source } : {}),
          },
        });
      }
    } catch (e) {
      logger.error({ err: e }, 'Failed to log detach tag activity');
    }
    try {
      if (removed) {
        await emitDomainEvent({
          type: 'person.tag_removed',
          tenantId: input.tenant_id,
          personId: input.person_id,
          tagName: input.name,
          tagType: input.type ?? 'tag',
        });
      }
    } catch (e) {
      logger.error({ err: e }, 'Failed to announce a removed tag to Zapier');
    }

    return { removed };
  }

  private async addToMap(row: {
    tag_id: string | undefined;
    person_id: string;
    tenant_id: string;
    createdby_id: string;
    updatedby_id: string;
  }) {
    if (!row.tag_id) {
      throw new InternalError('Failed to add the tag');
    }

    return await this.mapPersonsTagRepo.addIfMissing(row as OperationDataType<'map_peoples_tags', 'insert'>);
  }
}
