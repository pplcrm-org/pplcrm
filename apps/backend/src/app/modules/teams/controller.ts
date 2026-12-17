import type { AddTeamType, UpdateTeamType, getAllOptionsType } from '../../../../../../libs/common/src';
import type { IAuthKeyPayload } from '../../../../../../libs/common/src';

import type { Selectable, Transaction } from 'kysely';

import { BadRequestError, NotFoundError } from '../../errors/app-errors';
import { BaseController } from '../../lib/base.controller';
import { PersonsRepo } from '../persons/repositories/persons.repo';
import { MapTeamsPersonsRepo } from './repositories/map-teams-persons.repo';
import { MapTeamsListsRepo } from './repositories/map-teams-lists.repo';
import { TeamsRepo } from './repositories/teams.repo';
import type { Models, OperationDataType, TypeTenantId } from '../../../../../../libs/common/src/lib/kysely.models';
import type { QueryParams } from '../../lib/base.repo';

export class TeamsController extends BaseController<'teams', TeamsRepo> {
  private readonly mapRepo = new MapTeamsPersonsRepo();
  private readonly mapListsRepo = new MapTeamsListsRepo();
  private readonly personsRepo = new PersonsRepo();

  constructor() {
    super(new TeamsRepo());
  }

  public async addTeam(auth: IAuthKeyPayload, input: AddTeamType) {
    const repo = this.getRepo();
    return repo.transaction().execute(async (trx) => {
      const volunteerIds = this.normalizeVolunteerIds(input.volunteer_ids, input.team_captain_id);
      await this.ensureVolunteerStatus(auth.tenant_id, volunteerIds, auth.user_id, trx);
      const volunteers = await this.fetchVolunteers(auth.tenant_id, volunteerIds, trx);
      if (volunteers.length !== volunteerIds.length) {
        throw new BadRequestError('Volunteers must have a volunteer status');
      }

      const captainId = input.team_captain_id ? String(input.team_captain_id) : null;
      if (captainId) {
        const captain = volunteers.find((v) => v.id === captainId);
        if (!captain) throw new BadRequestError('Team captain must have a volunteer status');
      }

      const row = {
        tenant_id: auth.tenant_id,
        name: input.name,
        description: input.description ?? null,
        team_captain_id: captainId,
        team_lead_user_id: input.team_lead_user_id ? String(input.team_lead_user_id) : null,
        createdby_id: auth.user_id,
        updatedby_id: auth.user_id,
      } as OperationDataType<'teams', 'insert'>;

      const created = await repo.add({ row }, trx);
      if (!created) throw new NotFoundError('Failed to create team');

      if (volunteerIds.length) {
        await this.mapRepo.replaceVolunteers(
          {
            tenant_id: auth.tenant_id,
            team_id: String(created.id),
            person_ids: volunteers.map((person) => person.id),
            user_id: auth.user_id,
          },
          trx,
        );
      }

      if (input.list_ids) {
        await this.mapListsRepo.replaceLists(
          {
            tenant_id: auth.tenant_id,
            team_id: String(created.id),
            list_ids: input.list_ids,
            user_id: auth.user_id,
          },
          trx,
        );
      }

      const captainName = captainId ? this.resolveCaptainName(created, volunteers) : undefined;
      const leadUserName = input.team_lead_user_id
        ? await this.resolveLeadUserName(auth.tenant_id, String(input.team_lead_user_id), trx)
        : undefined;

      const finalListIds = input.list_ids ?? [];
      let lists: Array<{
        id: string;
        name: string;
        description: string | null;
        object: string | null;
        is_dynamic: boolean | null;
      }> = [];
      if (finalListIds.length > 0) {
        const rawLists = await trx
          .selectFrom('lists')
          .select(['id', 'name', 'description', 'object', 'is_dynamic'])
          .where('tenant_id', '=', auth.tenant_id)
          .where('id', 'in', finalListIds)
          .execute();
        lists = rawLists.map((l) => ({
          id: String(l.id),
          name: l.name,
          description: l.description,
          object: l.object,
          is_dynamic: l.is_dynamic,
        }));
      }

      return {
        ...this.sanitizeTeam(created, captainName ?? undefined, leadUserName ?? undefined),
        volunteers: volunteers.map((person) => ({
          id: person.id,
          first_name: person.first_name,
          last_name: person.last_name,
          email: person.email,
        })),
        list_ids: finalListIds,
        lists,
      };
    });
  }

  public async deleteTeam(auth: IAuthKeyPayload, id: string) {
    await this.mapRepo.deleteByTeam({ tenant_id: auth.tenant_id, team_id: id });
    await this.mapListsRepo.deleteByTeam({ tenant_id: auth.tenant_id, team_id: id });
    return this.delete(auth.tenant_id as TypeTenantId<'teams'>, id);
  }

  public getAllTeams(tenant: string, options?: getAllOptionsType) {
    return this.getRepo().getAllWithCounts({
      tenant_id: tenant,
      options: options as QueryParams<'teams' | 'persons' | 'map_teams_persons'>,
    });
  }

  public async getTeamsForVolunteer(auth: IAuthKeyPayload, personId: string) {
    const rows = await this.mapRepo.getTeamsForPerson({ tenant_id: auth.tenant_id, person_id: personId });
    return rows
      .filter((row) => row.team_id)
      .map((row) => ({
        id: row.team_id,
        name: row.team_name,
        is_captain: row.is_captain,
      }));
  }

  public async getAssignedLists(auth: IAuthKeyPayload, teamId: string) {
    const listIds = await this.mapListsRepo.getListIds({ tenant_id: auth.tenant_id, team_id: teamId });
    if (!listIds.length) return [];
    const lists = await this.getRepo()
      .db.selectFrom('lists')
      .select(['id', 'name', 'description', 'object', 'is_dynamic'])
      .where('tenant_id', '=', auth.tenant_id)
      .where('id', 'in', listIds)
      .execute();
    return lists.map((l) => ({
      id: String(l.id),
      name: l.name,
      description: l.description,
      object: l.object,
      is_dynamic: l.is_dynamic,
    }));
  }

  public async getById(auth: IAuthKeyPayload, id: string) {
    const team = (await this.getRepo().getOneBy('id', { tenant_id: auth.tenant_id, value: id })) as
      Selectable<Models['teams']> | undefined;
    if (!team) throw new NotFoundError('Team not found');

    const volunteerIds = await this.mapRepo.getVolunteerIds({ tenant_id: auth.tenant_id, team_id: id });
    const volunteers = await this.fetchVolunteers(auth.tenant_id, volunteerIds);
    const captainName = this.resolveCaptainName(team, volunteers);
    const leadUserName = await this.resolveLeadUserName(
      auth.tenant_id,
      team.team_lead_user_id ? String(team.team_lead_user_id) : null,
    );
    const teamWithUsers = await this.resolveCreatorAndUpdater(auth.tenant_id, team);
    const sanitized = this.sanitizeTeam(teamWithUsers, captainName ?? undefined, leadUserName ?? undefined);

    const listIds = await this.mapListsRepo.getListIds({ tenant_id: auth.tenant_id, team_id: id });
    let lists: Array<{
      id: string;
      name: string;
      description: string | null;
      object: string | null;
      is_dynamic: boolean | null;
    }> = [];
    if (listIds.length > 0) {
      const rawLists = await this.getRepo()
        .db.selectFrom('lists')
        .select(['id', 'name', 'description', 'object', 'is_dynamic'])
        .where('tenant_id', '=', auth.tenant_id)
        .where('id', 'in', listIds)
        .execute();
      lists = rawLists.map((l) => ({
        id: String(l.id),
        name: l.name,
        description: l.description,
        object: l.object,
        is_dynamic: l.is_dynamic,
      }));
    }

    const captainStillVolunteer = sanitized.team_captain_id
      ? volunteers.some((v) => v.id === sanitized.team_captain_id)
      : true;

    return {
      ...(captainStillVolunteer ? sanitized : { ...sanitized, team_captain_id: null, team_captain_name: null }),
      volunteers: volunteers.map((person) => ({
        id: person.id,
        first_name: person.first_name,
        last_name: person.last_name,
        email: person.email,
      })),
      list_ids: listIds,
      lists,
    };
  }

  public async updateTeam(auth: IAuthKeyPayload, id: string, input: UpdateTeamType) {
    const existing = (await this.getRepo().getOneBy('id', { tenant_id: auth.tenant_id, value: id })) as
      Selectable<Models['teams']> | undefined;
    if (!existing) throw new NotFoundError('Team not found');

    const row: Record<string, unknown> = {};
    if (input.name !== undefined) row['name'] = input.name;
    if (input.description !== undefined) row['description'] = input.description ?? null;
    if (input.team_captain_id !== undefined) row['team_captain_id'] = input.team_captain_id ?? null;
    if (input.team_lead_user_id !== undefined) row['team_lead_user_id'] = input.team_lead_user_id ?? null;
    row['updated_at'] = new Date();
    row['updatedby_id'] = auth.user_id;

    const repo = this.getRepo();
    return repo.transaction().execute(async (trx) => {
      let result = existing;
      if (Object.keys(row).length > 0) {
        const updatedRow = await repo.update(
          {
            tenant_id: auth.tenant_id,
            id,
            row: row as OperationDataType<'teams', 'update'>,
          },
          trx,
        );
        if (updatedRow) result = updatedRow as typeof existing;
      }

      let volunteerIds =
        input.volunteer_ids !== undefined
          ? this.normalizeVolunteerIds(input.volunteer_ids)
          : await this.mapRepo.getVolunteerIds({ tenant_id: auth.tenant_id, team_id: id }, trx);

      const currentCaptainId = result?.team_captain_id != null ? String(result.team_captain_id) : null;
      const targetCaptainId =
        input.team_captain_id !== undefined
          ? input.team_captain_id
            ? String(input.team_captain_id)
            : null
          : currentCaptainId;

      volunteerIds = this.normalizeVolunteerIds(volunteerIds, targetCaptainId ?? null);

      await this.ensureVolunteerStatus(auth.tenant_id, volunteerIds, auth.user_id, trx);
      const volunteers = await this.fetchVolunteers(auth.tenant_id, volunteerIds, trx);
      if (volunteers.length !== volunteerIds.length) {
        throw new BadRequestError('Volunteers must have a volunteer status');
      }

      if (targetCaptainId) {
        const captain = volunteers.find((v) => v.id === String(targetCaptainId));
        if (!captain) throw new BadRequestError('Team captain must have a volunteer status');
      }

      if (input.volunteer_ids !== undefined || input.team_captain_id !== undefined) {
        await this.mapRepo.replaceVolunteers(
          {
            tenant_id: auth.tenant_id,
            team_id: id,
            person_ids: volunteers.map((person) => person.id),
            user_id: auth.user_id,
          },
          trx,
        );
      }

      if (input.list_ids !== undefined) {
        await this.mapListsRepo.replaceLists(
          {
            tenant_id: auth.tenant_id,
            team_id: id,
            list_ids: input.list_ids,
            user_id: auth.user_id,
          },
          trx,
        );
      }

      const captainName = this.resolveCaptainName(result, volunteers, targetCaptainId);
      const targetLeadUserId =
        input.team_lead_user_id !== undefined
          ? input.team_lead_user_id
            ? String(input.team_lead_user_id)
            : null
          : result?.team_lead_user_id
            ? String(result.team_lead_user_id)
            : null;
      const leadUserName = await this.resolveLeadUserName(auth.tenant_id, targetLeadUserId, trx);

      const finalListIds =
        input.list_ids !== undefined
          ? input.list_ids
          : await this.mapListsRepo.getListIds({ tenant_id: auth.tenant_id, team_id: id }, trx);

      let lists: Array<{
        id: string;
        name: string;
        description: string | null;
        object: string | null;
        is_dynamic: boolean | null;
      }> = [];
      if (finalListIds.length > 0) {
        const rawLists = await trx
          .selectFrom('lists')
          .select(['id', 'name', 'description', 'object', 'is_dynamic'])
          .where('tenant_id', '=', auth.tenant_id)
          .where('id', 'in', finalListIds)
          .execute();
        lists = rawLists.map((l) => ({
          id: String(l.id),
          name: l.name,
          description: l.description,
          object: l.object,
          is_dynamic: l.is_dynamic,
        }));
      }

      const resultWithUsers = await this.resolveCreatorAndUpdater(auth.tenant_id, result, trx);
      return {
        ...this.sanitizeTeam(resultWithUsers, captainName ?? undefined, leadUserName ?? undefined),
        volunteers: volunteers.map((person) => ({
          id: person.id,
          first_name: person.first_name,
          last_name: person.last_name,
          email: person.email,
        })),
        list_ids: finalListIds,
        lists,
      };
    });
  }

  private async fetchVolunteers(tenant_id: string, ids: string[], trx?: Transaction<Models>) {
    if (!ids?.length) return [];
    return this.personsRepo.getByIds({ tenant_id, ids, requireVolunteer: true }, trx);
  }

  private normalizeVolunteerIds(ids?: Iterable<string | null | undefined>, captainId?: string | null) {
    const set = new Set<string>();
    if (ids) {
      for (const id of ids) {
        if (id) set.add(String(id));
      }
    }
    if (captainId) set.add(String(captainId));
    return Array.from(set);
  }

  /**
   * Promote team members to an active volunteer standing (§15) — the
   * structured-status replacement for the old auto-attach of the `volunteer`
   * tag. Only fills a NULL status, so an explicit inactive/former/prospective
   * classification is preserved.
   */
  private async ensureVolunteerStatus(
    tenant_id: string,
    personIds: string[],
    user_id: string,
    trx?: Transaction<Models>,
  ) {
    const ids = Array.from(new Set(personIds.filter(Boolean)));
    if (!ids.length) return;
    await this.personsRepo.promoteToActiveVolunteer({ tenant_id, ids, user_id }, trx);
  }

  private async resolveLeadUserName(tenantId: string, leadUserId: string | null, trx?: Transaction<Models>) {
    if (!leadUserId) return null;
    const db = trx || this.getRepo().db;
    const user = await db
      .selectFrom('authusers')
      .select(['first_name', 'last_name'])
      .where('id', '=', leadUserId)
      .where('tenant_id', '=', tenantId)
      .executeTakeFirst();
    if (!user) return null;
    return `${user.first_name ?? ''} ${user.last_name ?? ''}`.trim() || null;
  }

  private resolveCaptainName(
    record: { team_captain_id?: string | number | null },
    volunteers: Array<{ id: string; first_name: string; last_name: string }>,
    fallbackId?: string | null,
  ) {
    const captainId =
      fallbackId !== undefined
        ? fallbackId
          ? String(fallbackId)
          : null
        : record?.team_captain_id != null
          ? String(record.team_captain_id)
          : null;
    if (!captainId) return null;
    const captain = volunteers.find((v) => v.id === captainId);
    if (!captain) return null;
    const full = `${captain.first_name ?? ''} ${captain.last_name ?? ''}`.trim();
    return full || null;
  }

  private sanitizeTeam(record: Record<string, unknown>, captainName?: string | null, leadUserName?: string | null) {
    return {
      id: record['id'] != null ? String(record['id']) : '',
      name: (record['name'] as string | null | undefined) ?? '',
      description: (record['description'] as string | null | undefined) ?? null,
      team_captain_id: record['team_captain_id'] != null ? String(record['team_captain_id']) : null,
      team_lead_user_id: record['team_lead_user_id'] != null ? String(record['team_lead_user_id']) : null,
      created_at: (record['created_at'] as Date | string | null | undefined) ?? null,
      updated_at: (record['updated_at'] as Date | string | null | undefined) ?? null,
      team_captain_name: captainName ?? null,
      team_lead_user_name: leadUserName ?? null,
      created_by_name: (record['created_by_name'] as string | null | undefined) ?? null,
      updated_by_name: (record['updated_by_name'] as string | null | undefined) ?? null,
    };
  }
}
