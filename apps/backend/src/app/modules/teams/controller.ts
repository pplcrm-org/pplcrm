import type { AddTeamType, UpdateTeamType, getAllOptionsType } from '../../../../../../libs/common/src';
import type { IAuthKeyPayload } from '../../../../../../libs/common/src';

import type { Selectable, Transaction } from 'kysely';

import { BadRequestError, NotFoundError } from '../../errors/app-errors';
import { BaseController } from '../../lib/base.controller';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { assertTeamLeadInTenant } from '../../lib/tenant-members';
import { logger } from '../../logger';
import { ListsRepo } from '../lists/repositories/lists.repo';
import { PersonsRepo } from '../persons/repositories/persons.repo';
import { MapTeamsPersonsRepo } from './repositories/map-teams-persons.repo';
import { MapTeamsListsRepo } from './repositories/map-teams-lists.repo';
import { TeamsRepo } from './repositories/teams.repo';
import type { Models, OperationDataType, TypeTenantId } from '../../../../../../libs/common/src/lib/kysely.models';
import type { QueryParams } from '../../lib/base.repo';

export class TeamsController extends BaseController<'teams', TeamsRepo> {
  private readonly mapRepo = new MapTeamsPersonsRepo();
  private readonly mapListsRepo = new MapTeamsListsRepo();
  private readonly listsRepo = new ListsRepo();
  private readonly personsRepo = new PersonsRepo();

  constructor() {
    super(new TeamsRepo());
  }

  public async addTeam(auth: IAuthKeyPayload, input: AddTeamType) {
    const repo = this.getRepo();
    if (input.team_lead_user_id) await assertTeamLeadInTenant(repo.db, auth.tenant_id, String(input.team_lead_user_id));
    return repo.transaction().execute(async (trx) => {
      const volunteerIds = this.normalizeVolunteerIds(input.volunteer_ids, input.team_captain_id);
      await this.ensureVolunteerStatus(auth.tenant_id, volunteerIds, auth.user_id, trx);
      const volunteers = await this.fetchVolunteers(auth.tenant_id, volunteerIds, trx);
      if (volunteers.length !== volunteerIds.length) {
        throw new BadRequestError('We couldn’t find everyone you chose. Someone may have been deleted or merged.');
      }

      const captainId = input.team_captain_id ? String(input.team_captain_id) : null;
      if (captainId) {
        const captain = volunteers.find((v) => v.id === captainId);
        if (!captain) throw new BadRequestError('The team captain must be a person with a volunteer status.');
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
      if (!created) throw new NotFoundError('We couldn’t create the team. Try again.');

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
        await this.listsRepo.assertWithinPin({ tenant_id: auth.tenant_id, ids: input.list_ids }, trx);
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

      const teamLists = await this.loadTeamLists(auth.tenant_id, String(created.id), trx);

      return {
        ...this.sanitizeTeam(created, captainName ?? undefined, leadUserName ?? undefined),
        volunteers: volunteers.map((person) => ({
          id: person.id,
          first_name: person.first_name,
          last_name: person.last_name,
          email: person.email,
        })),
        ...teamLists,
      };
    });
  }

  /**
   * Members, lists and the team go in one transaction, so a failure in any step leaves the team whole.
   * The activity log is written after the commit, as `BaseController.delete` does.
   */
  public async deleteTeam(auth: IAuthKeyPayload, id: string) {
    const repo = this.getRepo();
    const result = await repo.transaction().execute(async (trx) => {
      await this.mapRepo.deleteByTeam({ tenant_id: auth.tenant_id, team_id: id }, trx);
      await this.mapListsRepo.deleteByTeam({ tenant_id: auth.tenant_id, team_id: id }, trx);
      return repo.delete({ tenant_id: auth.tenant_id as TypeTenantId<'teams'>, id }, trx);
    });
    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'delete',
        entity: 'teams',
        entity_id: id,
        quantity: 1,
        metadata: { id },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log delete activity');
    }
    return result;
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
    const { lists } = await this.loadTeamLists(auth.tenant_id, teamId);
    return lists;
  }

  public async getById(auth: IAuthKeyPayload, id: string) {
    const team = (await this.getRepo().getOneBy('id', { tenant_id: auth.tenant_id, value: id })) as
      Selectable<Models['teams']> | undefined;
    if (!team) throw new NotFoundError('We couldn’t find that team. It may have been deleted.');

    const volunteerIds = await this.mapRepo.getVolunteerIds({ tenant_id: auth.tenant_id, team_id: id });
    const volunteers = await this.fetchVolunteers(auth.tenant_id, volunteerIds);
    const captainName = this.resolveCaptainName(team, volunteers);
    const leadUserName = await this.resolveLeadUserName(
      auth.tenant_id,
      team.team_lead_user_id ? String(team.team_lead_user_id) : null,
    );
    const teamWithUsers = await this.resolveCreatorAndUpdater(auth.tenant_id, team);
    const sanitized = this.sanitizeTeam(teamWithUsers, captainName ?? undefined, leadUserName ?? undefined);

    const teamLists = await this.loadTeamLists(auth.tenant_id, id);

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
      ...teamLists,
    };
  }

  public async updateTeam(auth: IAuthKeyPayload, id: string, input: UpdateTeamType) {
    const existing = (await this.getRepo().getOneBy('id', { tenant_id: auth.tenant_id, value: id })) as
      Selectable<Models['teams']> | undefined;
    if (!existing) throw new NotFoundError('We couldn’t find that team. It may have been deleted.');

    // The form sends the lead with every save. One who was deactivated since may stay, so that the
    // rest of the team can still be edited.
    const leadId = input.team_lead_user_id ? String(input.team_lead_user_id) : null;
    if (leadId && leadId !== String(existing.team_lead_user_id ?? '')) {
      await assertTeamLeadInTenant(this.getRepo().db, auth.tenant_id, leadId);
    }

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
        throw new BadRequestError('We couldn’t find everyone you chose. Someone may have been deleted or merged.');
      }

      if (targetCaptainId) {
        const captain = volunteers.find((v) => v.id === String(targetCaptainId));
        if (!captain) throw new BadRequestError('The team captain must be a person with a volunteer status.');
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
        await this.listsRepo.assertWithinPin({ tenant_id: auth.tenant_id, ids: input.list_ids }, trx);
        // The saved selection replaces the team's lists, and a caller limited to one campaign was
        // never shown the others. Keep those links instead of reading their absence as a removal.
        const { hidden } = await this.splitTeamLists(auth.tenant_id, id, trx);
        await this.mapListsRepo.replaceLists(
          {
            tenant_id: auth.tenant_id,
            team_id: id,
            list_ids: [...input.list_ids, ...hidden.map((list) => String(list.id))],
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

      const teamLists = await this.loadTeamLists(auth.tenant_id, id, trx);

      const resultWithUsers = await this.resolveCreatorAndUpdater(auth.tenant_id, result, trx);
      return {
        ...this.sanitizeTeam(resultWithUsers, captainName ?? undefined, leadUserName ?? undefined),
        volunteers: volunteers.map((person) => ({
          id: person.id,
          first_name: person.first_name,
          last_name: person.last_name,
          email: person.email,
        })),
        ...teamLists,
      };
    });
  }

  /**
   * A team's lists, split by whether the caller may see them. Teams are shared by the whole
   * workspace but each list belongs to one campaign (§15), so a caller limited to one campaign can
   * open a team that is linked to lists they may not see.
   */
  private async splitTeamLists(tenant_id: string, team_id: string, trx?: Transaction<Models>) {
    const ids = await this.mapListsRepo.getListIds({ tenant_id, team_id }, trx);
    const rows = ids.length ? await this.getRepo().findListsByIds({ tenant_id, ids }, trx) : [];
    const pin = pinnedCampaignId();
    const isVisible = (row: (typeof rows)[number]): boolean => pin === null || String(row.campaign_id) === pin;
    return { visible: rows.filter(isVisible), hidden: rows.filter((row) => !isVisible(row)) };
  }

  /** The list part of a team response. Lists of other campaigns are counted, never named. */
  private async loadTeamLists(tenant_id: string, team_id: string, trx?: Transaction<Models>) {
    const { visible, hidden } = await this.splitTeamLists(tenant_id, team_id, trx);
    return {
      list_ids: visible.map((l) => String(l.id)),
      lists: visible.map((l) => ({
        id: String(l.id),
        name: l.name,
        description: l.description,
        object: l.object,
        is_dynamic: l.is_dynamic,
      })),
      other_campaign_list_count: hidden.length,
    };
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
    const user = await this.getRepo().findUserName({ tenant_id: tenantId, user_id: leadUserId }, trx);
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
