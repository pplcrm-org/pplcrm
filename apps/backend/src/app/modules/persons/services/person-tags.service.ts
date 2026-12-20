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
   * per-person side effects attachTag performs (tag_added workflow trigger, Zapier trigger)
   * fire only for them. The activity log gets one entry with the count, not N entries.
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
    const db = this.personsRepo.db;

    const inserted = await db
      .insertInto('map_peoples_tags')
      .columns(['tenant_id', 'person_id', 'tag_id', 'createdby_id', 'updatedby_id'])
      .expression(
        db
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
          ),
      )
      .returning('person_id')
      .execute();
    const newlyTagged = inserted.map((r) => String(r.person_id));

    if (newlyTagged.length > 0) {
      for (const personId of newlyTagged) {
        try {
          // Starts the tag_added automations and tells Zapier.
          await emitDomainEvent({
            type: 'person.tag_added',
            tenantId: auth.tenant_id,
            personId,
            tagId,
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

    if (result && tag?.id) {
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
        metadata: { id: person_id, action: `attach_${type}`, name, ...(auth.source ? { source: auth.source } : {}) },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log attach tag activity');
    }

    return result;
  }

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

    if (tag?.id) {
      await this.mapPersonsTagRepo.deleteMapping({
        tenant_id: input.tenant_id,
        person_id: input.person_id,
        tag_id: tag.id,
      });
    }

    try {
      if (input.user_id) {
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
            ...(input.source ? { source: input.source } : {}),
          },
        });
      }
    } catch (e) {
      logger.error({ err: e }, 'Failed to log detach tag activity');
    }
    try {
      await emitDomainEvent({
        type: 'person.tag_removed',
        tenantId: input.tenant_id,
        personId: input.person_id,
        tagName: input.name,
        tagType: input.type ?? 'tag',
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to announce a removed tag to Zapier');
    }

    const isVolunteerTag = input.name.trim().toLowerCase() === 'volunteer';
    if (!isVolunteerTag) {
      return { removed_team_ids: [], removed_teams: [] };
    }

    const teams = await this.mapTeamsPersonsRepo.getTeamsForPerson({
      tenant_id: input.tenant_id,
      person_id: input.person_id,
    });

    if (!teams.length) {
      return { removed_team_ids: [], removed_teams: [] };
    }

    await this.mapTeamsPersonsRepo.deleteByPerson({ tenant_id: input.tenant_id, person_id: input.person_id });

    for (const team of teams) {
      if (team.is_captain && team.team_id) {
        await this.teamsRepo.clearCaptain({ tenant_id: input.tenant_id, team_id: team.team_id });
      }
    }

    const removedTeams = teams
      .filter((team) => team.team_id)
      .map((team) => ({
        id: team.team_id,
        name: team.team_name ?? '',
        was_captain: team.is_captain,
      }));

    return {
      removed_team_ids: removedTeams.map((team) => team.id),
      removed_teams: removedTeams,
    };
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

    return await this.mapPersonsTagRepo.add({
      row: row as OperationDataType<'map_peoples_tags', 'insert'>,
    });
  }
}
