import type { Transaction } from 'kysely';

import type {
  AddCampaignType,
  CampaignAreaInputType,
  CampaignAreaRowType,
  CarryOverCampaignType,
  IAuthKeyPayload,
  SeatAreaSuggestionType,
  SeatAreaSuggestionsType,
  SetCampaignSubscriptionType,
  UpdateCampaignType,
  UpsertCampaignPersonFactType,
} from '../../../../../../libs/common/src';
import {
  JURISDICTIONS,
  UpdateCampaignObj,
  censusStateCode,
  isJurisdictionId,
  isPrivilegedRole,
} from '../../../../../../libs/common/src';

import { BadRequestError, NotFoundError, PreconditionFailedError } from '../../errors/app-errors';
import { BaseController } from '../../lib/base.controller';
import { enqueueBoundaryMatch } from '../../lib/gis/boundary-jobs';
import { findBoundarySets, listAreaNames } from '../../lib/gis/boundary-areas';
import { logger } from '../../logger';
import { emitDomainEvent } from '../../lib/domain-events';
import { parseProfilePreferences } from '../../lib/profile-preferences';
import { inSavepoint } from '../../lib/savepoint';
import { findScheduledNewsletterNames, returnScheduledNewslettersToDraft } from '../../lib/scheduled-newsletters';
import { LONG_STATEMENT_TIMEOUT_MS, extendStatementTimeout } from '../../lib/statement-timeout';
import { pinnedCampaignId } from '../../lib/tenant-context';
import { DeliveryRequestsService } from '../deliveries/services/delivery-requests.service';
import { UserProfiles } from '../userprofiles/repositories/userprofiles.repo';
import { CampaignAreasRepo } from './repositories/campaign-areas.repo';
import { CampaignPersonFactsRepo } from './repositories/campaign-person-facts.repo';
import { personActivityLabel } from '../../lib/person-activity-label';
import { CampaignSubscriptionsRepo } from './repositories/campaign-subscriptions.repo';
import { CampaignsRepo } from './repositories/campaigns.repo';
import { EmailOptOutsRepo } from '../../lib/email-opt-outs.repo';
import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';

/**
 * The nine columns describing which office a campaign is contesting. Listed once so the insert,
 * the update check and the context payload cannot fall out of step with each other.
 */
const OFFICE_FIELDS = [
  'jurisdiction',
  'office_region',
  'office_locality',
  'chamber',
  'seat_type',
  'seat_name',
  'seat_position',
  'seat_label_override',
  'office_title',
] as const;

/**
 * The office columns that decide which boundary layers the workspace's households must be matched
 * against (`requiredSetIdsForTenant` reads exactly these three). A save that changes one of them
 * queues a boundary re-match instead of leaving the gap to the nightly sweep.
 */
const BOUNDARY_MATCH_FIELDS = ['jurisdiction', 'office_region', 'chamber'] as const;

/** The automations started by a subscription change run inside this savepoint of the change's transaction. */
const SUBSCRIPTION_SAVEPOINT = 'staff_subscription_change';

/**
 * The office columns for an insert. `AddCampaignObj` defaults `jurisdiction` and `seat_type`, so
 * those two always arrive; the rest are normalized from absent to NULL so the row states plainly
 * that there is no answer rather than leaving the column to a default.
 */
function officeColumnsFrom(input: AddCampaignType) {
  return {
    jurisdiction: input.jurisdiction,
    office_region: input.office_region ?? null,
    office_locality: input.office_locality ?? null,
    chamber: input.chamber ?? null,
    seat_type: input.seat_type,
    seat_name: input.seat_name ?? null,
    seat_position: input.seat_position ?? null,
    seat_label_override: input.seat_label_override ?? null,
    office_title: input.office_title ?? null,
  };
}

/**
 * Campaigns §15 — contexts. A tenant always has exactly one permanent 'office'
 * context (created at signup); election campaigns come and go around it. Campaigns
 * are never hard-deleted: their id is referenced as provenance and (in later phases)
 * by campaign-scoped facts, so retiring one is always `archive`.
 */
export class CampaignsController extends BaseController<'campaigns', CampaignsRepo> {
  private readonly profilesRepo = new UserProfiles();
  private readonly factsRepo = new CampaignPersonFactsRepo();
  private readonly subsRepo = new CampaignSubscriptionsRepo();
  private readonly optOuts = new EmailOptOutsRepo();
  private readonly areasRepo = new CampaignAreasRepo();

  constructor() {
    super(new CampaignsRepo());
  }

  /**
   * One round-trip for the context payload.
   *
   * Admins/owners: every campaign plus the id of the context they are working
   * in. Their stored preference wins when it still points at an existing
   * campaign; otherwise fall back to the office context (which always exists).
   * Archived campaigns remain selectable — they are viewable read-only history.
   *
   * Editors/Viewers: exactly their admin-assigned campaign (§15 — they belong to
   * one campaign and cannot switch). Unassigned, archived, or dangling
   * assignments resolve to the office context.
   */
  public async getContext(auth: IAuthKeyPayload) {
    const campaigns = await this.getRepo().getSwitcherList({ tenant_id: auth.tenant_id });
    const isAdmin = auth.role === 'admin' || auth.role === 'owner';

    if (!isAdmin) {
      const me = await this.getRepo().findUserCampaignAssignment({ tenant_id: auth.tenant_id, user_id: auth.user_id });
      const assignedId = me?.campaign_id != null ? String(me.campaign_id) : null;
      const assigned =
        (assignedId ? campaigns.find((c) => String(c.id) === assignedId && c.status === 'active') : undefined) ??
        campaigns.find((c) => c.kind === 'office') ??
        campaigns[0];
      const areas = await this.areasByCampaign(auth.tenant_id);
      return {
        campaigns: assigned ? [this.toContextItem(assigned, areas)] : [],
        active_campaign_id: assigned ? String(assigned.id) : null,
      };
    }

    const profile = await this.profilesRepo.getOneByAuthId(auth.user_id);
    const preferred = parseProfilePreferences(profile?.preferences)?.active_campaign_id;
    const active =
      (preferred ? campaigns.find((c) => String(c.id) === preferred) : undefined) ??
      campaigns.find((c) => c.kind === 'office') ??
      campaigns[0];
    const areas = await this.areasByCampaign(auth.tenant_id);
    return {
      campaigns: campaigns.map((c) => this.toContextItem(c, areas)),
      active_campaign_id: active ? String(active.id) : null,
    };
  }

  public async setActiveCampaign(id: string, auth: IAuthKeyPayload) {
    await this.getCampaignOrThrow(auth.tenant_id, id);
    await this.profilesRepo.changePreferences(
      { tenant_id: auth.tenant_id, auth_id: auth.user_id, updatedby_id: auth.user_id },
      (current) => ({ ...current, active_campaign_id: String(id) }),
    );
    return { active_campaign_id: String(id) };
  }

  public async addCampaign(input: AddCampaignType, auth: IAuthKeyPayload) {
    if (input.kind === 'office') {
      const office = await this.findOffice(auth.tenant_id);
      if (office) throw new BadRequestError('There is already an office context for this organization.');
    }
    const row = {
      tenant_id: auth.tenant_id,
      admin_id: auth.user_id,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
      name: input.name,
      description: input.description ?? null,
      notes: input.notes ?? null,
      kind: input.kind,
      status: 'active',
      startdate: input.startdate ?? null,
      enddate: input.enddate ?? null,
      ...officeColumnsFrom(input),
    } as OperationDataType<'campaigns', 'insert'>;
    // One transaction: areas that are refused must not leave a campaign behind, because the form
    // then reports a failure and the next attempt would create a second campaign.
    const created = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const campaign = await this.add(row, trx);
        await this.replaceCampaignAreas(trx, auth, String(campaign.id), input.seat_areas);
        return campaign;
      });
    // A new campaign's office can require boundary layers the workspace's households were never
    // matched against, so queue a catch-up pass for the unmatched ones now rather than waiting up
    // to a day for the nightly sweep. It runs after the write above is committed;
    // `enqueueBoundaryMatch` coalesces duplicates. Best-effort — a lost enqueue is
    // exactly what the nightly sweep exists to cover.
    try {
      await enqueueBoundaryMatch(this.getRepo().db, auth.tenant_id, null, 'unmatched');
    } catch (e) {
      logger.error({ err: e }, 'Failed to enqueue boundary match after campaign create');
    }
    return created;
  }

  /**
   * Edit a campaign, including which office it is contesting.
   *
   * The office block is validated against the row as it will be AFTER the edit, not against the
   * fields the caller happened to send. `UpdateCampaignObj` skips its cross-field rules whenever
   * `jurisdiction` is absent, which is what lets someone rename a campaign without restating its
   * whole office — but it also means a partial edit could otherwise leave a contradiction behind,
   * such as switching a Toronto ward campaign to an at-large mayoral race while its ward name
   * stays on the row. Merging first and re-parsing catches that.
   */
  public async updateCampaign(id: string, input: UpdateCampaignType, auth: IAuthKeyPayload) {
    const existing = await this.getCampaignOrThrow(auth.tenant_id, id);
    const touchesOffice = OFFICE_FIELDS.some((field) => input[field] !== undefined);

    if (touchesOffice) {
      const merged: Record<string, unknown> = {};
      for (const field of OFFICE_FIELDS) {
        merged[field] = input[field] !== undefined ? input[field] : existing[field];
      }
      // Force the rules to run: with `jurisdiction` present, UpdateCampaignObj checks the whole
      // block. Without it, it checks nothing.
      merged['jurisdiction'] = isJurisdictionId(merged['jurisdiction']) ? merged['jurisdiction'] : 'other';

      const check = UpdateCampaignObj.safeParse(merged);
      if (!check.success) {
        const first = check.error.issues[0];
        throw new BadRequestError(first?.message ?? 'This office does not describe a valid seat.');
      }
    }

    // `seat_areas` is rows in another table, not a column here — passing it through would send an
    // unknown column to the UPDATE. Pulled out before the write and applied separately below.
    const { seat_areas: seatAreas, ...columns } = input;

    // One transaction: areas that are refused must not leave the other fields changed.
    const updated = await this.getRepo()
      .transaction()
      .execute(async (trx) => {
        const campaign = await this.update(
          {
            tenant_id: auth.tenant_id,
            id,
            row: { ...columns, updatedby_id: auth.user_id } as OperationDataType<'campaigns', 'update'>,
          },
          {},
          trx,
        );
        await this.replaceCampaignAreas(trx, auth, id, seatAreas);
        // `update` answers 0 for an empty row; this one always names who changed it.
        return campaign || undefined;
      });

    // A change to the layer-deciding columns (see BOUNDARY_MATCH_FIELDS) can leave households
    // unmatched against a newly required boundary set. Same enqueue as addCampaign: right after
    // the committed write, coalesced, best-effort.
    const officeMoved = BOUNDARY_MATCH_FIELDS.some(
      (field) => input[field] !== undefined && (input[field] ?? null) !== (existing[field] ?? null),
    );
    if (officeMoved) {
      try {
        await enqueueBoundaryMatch(this.getRepo().db, auth.tenant_id, null, 'unmatched');
      } catch (e) {
        logger.error({ err: e }, 'Failed to enqueue boundary match after campaign office change');
      }
    }
    return updated;
  }

  /**
   * The areas this campaign represents, for the campaign form and anything showing its territory.
   *
   * Ordered by name so a seat made of several wards reads "Ward 3, Ward 4" in the same order every
   * time rather than in insertion order, which nobody can predict.
   */
  public async getCampaignAreas(auth: IAuthKeyPayload, campaignId: string): Promise<CampaignAreaRowType[]> {
    await this.getCampaignOrThrow(auth.tenant_id, campaignId);
    const rows = await this.areasRepo.findAreasForCampaign({ tenant_id: auth.tenant_id, campaign_id: campaignId });
    return rows.map((row) => ({
      id: String(row.id),
      name: row.name,
      code: row.code,
      set_id: row.set_id == null ? null : String(row.set_id),
    }));
  }

  /**
   * Area names to offer in the campaign form, gathered from the maps that cover this office.
   *
   * Every seat-area map matching the jurisdiction is read, published or not. That breadth is the
   * point: most municipalities publish no ward map, so for a council candidate the only source is a
   * ward map the workspace drew or uploaded itself. A workspace with no matching map gets an empty
   * list and the form falls back to plain typing, which is a supported answer rather than a failure.
   *
   * A name two maps share is offered once, from the map that decides whether an address is in the
   * campaign's territory. Two areas of one map that share a name are both offered when their codes
   * differ, because the code is then what tells them apart.
   *
   * The published United States maps cover the whole country and repeat their names in every state, so
   * only the areas of the campaign's own state are offered from them.
   */
  public async getAreaSuggestions(
    auth: IAuthKeyPayload,
    input: SeatAreaSuggestionsType,
  ): Promise<SeatAreaSuggestionType[]> {
    const db = this.getRepo().db;
    const sets = await this.areasRepo.findSeatAreaSets({
      tenant_id: auth.tenant_id,
      jurisdiction: input.jurisdiction,
      region: input.office_region?.trim(),
      chamber: input.chamber,
    });
    if (sets.length === 0) return [];

    const setById = new Map(sets.map((set, index) => [String(set.id), { ...set, index }]));
    // Reads stored rows and published files alike, so a drawn ward map and a published riding map
    // both answer here without the caller knowing which is which.
    const loaded = await findBoundarySets(
      db,
      auth.tenant_id,
      sets.map((set) => String(set.id)),
    );

    loaded.sort((a, b) => (setById.get(a.id)?.index ?? 0) - (setById.get(b.id)?.index ?? 0));

    const stateCode =
      JURISDICTIONS[input.jurisdiction].country === 'US' ? censusStateCode(input.office_region?.trim()) : null;
    const offered = new Map<string, { set_id: string; codes: Set<string | null> }>();
    const suggestions: SeatAreaSuggestionType[] = [];
    for (const set of loaded) {
      const nationwide = set.source === 'bundled' && setById.get(set.id)?.region == null;
      for (const feature of (await listAreaNames(db, auth.tenant_id, set)) ?? []) {
        const name = feature.name.trim();
        const code = feature.code;
        if (name.length === 0) continue;
        if (nationwide && stateCode !== null && !code?.startsWith(stateCode)) continue;

        const key = name.toLowerCase();
        const earlier = offered.get(key) ?? { set_id: set.id, codes: new Set() };
        if (earlier.set_id !== set.id || earlier.codes.has(code)) continue;
        earlier.codes.add(code);
        offered.set(key, earlier);
        suggestions.push({ name, code, set_id: set.id, set_label: setById.get(set.id)?.label ?? '' });
      }
    }
    suggestions.sort((a, b) => a.name.localeCompare(b.name) || (a.code ?? '').localeCompare(b.code ?? ''));
    return suggestions;
  }

  /**
   * Replace a campaign's areas with exactly the list given. Undefined means "leave them alone".
   *
   * Replace rather than merge because the form always sends the whole list: a councillor who loses
   * a ward in a boundary review edits the list down, and a merge would keep the ward they removed.
   *
   * Deduped case-insensitively before writing, matching the unique index. Two spellings of one ward
   * are one ward, and letting both through would make a campaign claim two areas that are the same
   * place. Runs in the caller's transaction, so a failure here also undoes the campaign's own change.
   */
  private async replaceCampaignAreas(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    campaignId: string,
    areas: readonly CampaignAreaInputType[] | undefined,
  ): Promise<void> {
    if (areas === undefined) return;

    const seen = new Set<string>();
    const rows: { name: string; set_id: string | null; code: string | null }[] = [];
    for (const area of areas) {
      const name = area.name.trim();
      const key = name.toLowerCase();
      if (name.length === 0 || seen.has(key)) continue;
      seen.add(key);
      const set_id = area.set_id ?? null;
      // A code says nothing without the map it belongs to.
      rows.push({ name, set_id, code: set_id === null ? null : (area.code ?? null) });
    }

    const setIds = [...new Set(rows.map((row) => row.set_id).filter((id) => id !== null))];

    await this.assertBoundarySetsBelongToTenant(trx, auth.tenant_id, setIds);
    await this.areasRepo.deleteAreasForCampaign({ tenant_id: auth.tenant_id, campaign_id: campaignId }, trx);
    if (rows.length === 0) return;
    await this.areasRepo.insertAreasForCampaign(
      { tenant_id: auth.tenant_id, campaign_id: campaignId, user_id: auth.user_id, areas: rows },
      trx,
    );
  }

  /**
   * Refuse a save that points an area at a boundary set the workspace does not own.
   *
   * `set_id` arrives from the client and the column's foreign key only proves the set exists
   * somewhere in the table — it says nothing about whose it is. Left unchecked, one workspace could
   * attach another's map to its own campaign, and every screen that resolves an area through its
   * set (household matching, the coverage map, turf cutting) would then read across the tenant
   * boundary. Rejecting is the fail-closed answer: the only way a legitimate save carries a set id
   * is by picking a suggestion, and suggestions are already tenant-filtered.
   *
   * Ids are digits because the column is a bigint. An id that is not is rejected here rather than
   * handed to Postgres, which would answer with a type error instead of a plain message.
   */
  private async assertBoundarySetsBelongToTenant(
    trx: Transaction<Models>,
    tenantId: string,
    setIds: readonly string[],
  ): Promise<void> {
    if (setIds.length === 0) return;

    const wellFormed = setIds.filter((id) => /^\d+$/.test(id));
    const found = wellFormed.length
      ? await this.areasRepo.findOwnedBoundarySetIds({ tenant_id: tenantId, ids: wellFormed }, trx)
      : [];

    const owned = new Set(found.map((row) => String(row.id)));
    if (setIds.some((id) => !owned.has(id))) {
      throw new BadRequestError('One of these areas came from a map this workspace does not have.');
    }
  }

  /** What the page tells the user before they archive a campaign: the scheduled newsletters that will not be sent. */
  public async getArchivePreview(id: string, auth: IAuthKeyPayload): Promise<{ scheduled_newsletters: string[] }> {
    await this.getCampaignOrThrow(auth.tenant_id, id);
    return {
      scheduled_newsletters: await findScheduledNewsletterNames(this.getRepo().db, {
        tenant_id: auth.tenant_id,
        campaign_id: id,
      }),
    };
  }

  /**
   * Archiving also stops what the campaign would still send or receive: its scheduled newsletters return
   * to draft, and its public forms, donation pages and event registration answer that they are closed
   * (they read the campaign's status). A newsletter that is already being sent is finished.
   */
  public async archive(id: string, auth: IAuthKeyPayload) {
    const campaign = await this.getCampaignOrThrow(auth.tenant_id, id);
    if (campaign.kind === 'office') {
      throw new BadRequestError('The office context cannot be archived. It is the permanent workspace.');
    }
    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        // First, so that a send, a schedule or a public submission is either finished before this or refused.
        await this.getRepo().lockForArchiving({ tenant_id: auth.tenant_id, campaign_id: id }, trx);
        // Members assigned to this campaign fall back to the office context —
        // an archived campaign is read-only history nobody can work in (§15).
        await this.getRepo().unassignUsersFromCampaign(
          { tenant_id: auth.tenant_id, campaign_id: id, user_id: auth.user_id },
          trx,
        );
        // Open yard-sign requests would otherwise hold the one-open-request-per-household
        // slot forever (archived = read-only, so they can never reach a terminal status).
        await new DeliveryRequestsService().closeCampaignDeliveries(trx, auth, id);
        const unscheduled = await this.unscheduleNewsletters(trx, auth, id);
        const archived = await this.getRepo().update(
          {
            tenant_id: auth.tenant_id,
            id,
            row: { status: 'archived', updatedby_id: auth.user_id } as OperationDataType<'campaigns', 'update'>,
          },
          trx,
        );
        return { ...archived, newsletters_returned_to_draft: unscheduled };
      });
  }

  /** Returns the campaign's scheduled newsletters to draft, notes why in their activity, and says how many there were. */
  private async unscheduleNewsletters(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    campaignId: string,
  ): Promise<number> {
    const returned = await returnScheduledNewslettersToDraft(trx, {
      tenant_id: auth.tenant_id,
      campaign_id: campaignId,
      user_id: auth.user_id,
    });
    for (const newsletter of returned) {
      await this.userActivity.log(
        {
          tenant_id: auth.tenant_id,
          user_id: auth.user_id,
          activity: 'update',
          entity: 'newsletters',
          entity_id: String(newsletter.id),
          metadata: { action: 'cancel_schedule', reason: 'campaign_archived', name: newsletter.name },
        },
        trx,
      );
    }
    return returned.length;
  }

  public async unarchive(id: string, auth: IAuthKeyPayload) {
    await this.getCampaignOrThrow(auth.tenant_id, id);
    const restored = await this.update({
      tenant_id: auth.tenant_id,
      id,
      row: { status: 'active', updatedby_id: auth.user_id } as OperationDataType<'campaigns', 'update'>,
    });
    // Its subscribers count towards the plan again.
    await emitDomainEvent({ type: 'people.subscribed', tenantId: auth.tenant_id });
    return restored;
  }

  public async getSwitcherList(auth: IAuthKeyPayload) {
    return this.getRepo().getSwitcherList({ tenant_id: auth.tenant_id });
  }

  /**
   * Set/clear a person's support level and/or voting status in one campaign
   * (§15). Manual edits only — canvassing and forms write through their own
   * paths with their own `source`. The fact change is logged against the person
   * so it shows in that record's activity feed.
   */
  public async upsertPersonFact(input: UpsertCampaignPersonFactType, auth: IAuthKeyPayload) {
    await this.getRepo().assertWritable({ tenant_id: auth.tenant_id, campaign_id: input.campaign_id });
    const result = await this.factsRepo.upsertFact({
      tenant_id: auth.tenant_id,
      campaign_id: input.campaign_id,
      person_id: input.person_id,
      user_id: auth.user_id,
      support_level: input.support_level,
      voting_status: input.voting_status,
      source: 'manual',
    });
    try {
      const person = await this.subsRepo.findPersonEmail({ tenant_id: auth.tenant_id, person_id: input.person_id });
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'update',
        entity: 'persons',
        entity_id: input.person_id,
        quantity: 1,
        metadata: {
          campaign_id: input.campaign_id,
          ...personActivityLabel(person),
          ...(input.support_level !== undefined ? { support_level: input.support_level } : {}),
          ...(input.voting_status !== undefined ? { voting_status: input.voting_status } : {}),
        },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log person-fact activity');
    }
    return result;
  }

  /**
   * Campaigns §15 — drop rows belonging to any campaign other than the caller's pinned one.
   *
   * The pin is the server's own answer (the auth middleware binds it to the async context via
   * `runWithTenant`), never client input. Admins and owners are unpinned and keep the full
   * cross-campaign view; everyone else belongs to exactly one campaign, and these two panels read
   * tables that carry a campaign_id but are fetched by person id alone, so without this filter a
   * pinned Editor would read every campaign's rows for the person.
   */
  private scopeRowsToPinnedCampaign<T extends { campaign_id: string }>(rows: T[], auth: IAuthKeyPayload): T[] {
    if (isPrivilegedRole(auth.role)) return rows;
    const pinned = pinnedCampaignId();
    if (pinned === null) return rows;
    return rows.filter((row) => String(row.campaign_id) === pinned);
  }

  /**
   * One person's facts across every campaign the caller may see — the cross-campaign history
   * panel for admins/owners, the pinned campaign's row only for everyone else. A support level is
   * a political-opinion assessment, which is exactly what the campaign boundary exists to contain.
   */
  public async getPersonFacts(personId: string, auth: IAuthKeyPayload) {
    const facts = await this.factsRepo.getForPerson({ tenant_id: auth.tenant_id, person_id: personId });
    return this.scopeRowsToPinnedCampaign(facts, auth);
  }

  /**
   * Staff subscribe/unsubscribe for one campaign (§15). Manual consent — forms
   * and unsubscribe links write through their own paths. Fires the same
   * new_subscriber / new_unsubscriber automations the legacy tags used to.
   *
   * Changes this one campaign only. A person who unsubscribed from all email of the
   * organization cannot be subscribed here: only they can undo that themselves.
   */
  public async setSubscription(input: SetCampaignSubscriptionType, auth: IAuthKeyPayload) {
    await this.getRepo().assertWritable({ tenant_id: auth.tenant_id, campaign_id: input.campaign_id });

    const person = await this.subsRepo.findPersonEmail({ tenant_id: auth.tenant_id, person_id: input.person_id });
    if (!person) throw new NotFoundError('We couldn’t find that person. They may have been deleted or merged.');
    if (!person.email) {
      throw new BadRequestError('This person has no email address, so there is nothing to subscribe.');
    }

    const subscription = {
      tenant_id: auth.tenant_id,
      campaign_id: input.campaign_id,
      person_id: input.person_id,
      email: person.email,
      status: input.status,
      consent_source: 'manual',
      user_id: auth.user_id,
    } as const;
    const result = await this.subsRepo.transaction().execute(async (trx) => {
      if (input.status !== 'unsubscribed' && (await this.optOuts.findActive(subscription, trx))) {
        throw new PreconditionFailedError(
          'This person unsubscribed from all your emails, so you cannot subscribe them. They can subscribe again themselves: ask them to fill in one of your signup forms and open the link in the email they get.',
        );
      }
      const changed = await this.subsRepo.setStatus({ ...subscription, only_if_changed: true }, trx);
      // The person had this status already: the row records that staff confirmed it, and nothing starts.
      if (!changed) return this.subsRepo.setStatus(subscription, trx);
      await this.announceSubscriptionChange(trx, subscription);
      return changed;
    });

    try {
      await this.userActivity.log({
        tenant_id: auth.tenant_id,
        user_id: auth.user_id,
        activity: 'update',
        entity: 'persons',
        entity_id: input.person_id,
        quantity: 1,
        metadata: { campaign_id: input.campaign_id, subscription: input.status, ...personActivityLabel(person) },
      });
    } catch (e) {
      logger.error({ err: e }, 'Failed to log subscription activity');
    }
    return result;
  }

  /** Tell the automations. A fault in one must not lose the change, so only its own writes are undone. */
  private async announceSubscriptionChange(
    trx: Transaction<Models>,
    change: { tenant_id: string; person_id: string; status: 'subscribed' | 'unsubscribed' },
  ): Promise<void> {
    try {
      await inSavepoint(trx, SUBSCRIPTION_SAVEPOINT, () =>
        emitDomainEvent(
          {
            type: 'person.subscription_changed',
            tenantId: change.tenant_id,
            personId: change.person_id,
            status: change.status,
          },
          trx,
        ),
      );
    } catch (err: unknown) {
      logger.error({ err }, 'Failed to trigger subscription_changed workflows');
    }
  }

  /**
   * The person page's consent panel: per-campaign subscription rows plus the
   * global layers (unsubscribed from everything, address suppressions, DNC) needed to derive sendability.
   */
  public async getPersonSubscriptions(personId: string, auth: IAuthKeyPayload) {
    const person = await this.subsRepo.findPersonContactFlags({ tenant_id: auth.tenant_id, person_id: personId });
    if (!person) throw new NotFoundError('We couldn’t find that person. They may have been deleted or merged.');

    const subscriptions = this.scopeRowsToPinnedCampaign(
      await this.subsRepo.getForPerson({ tenant_id: auth.tenant_id, person_id: personId }),
      auth,
    );
    const suppressions = person.email
      ? await this.subsRepo.getSuppressions({ tenant_id: auth.tenant_id, email: person.email })
      : [];
    const optOut = await this.optOuts.findActive({
      tenant_id: auth.tenant_id,
      person_id: personId,
      email: person.email,
    });
    return {
      email: person.email,
      /** When the person unsubscribed from all email of the organization; null when they did not. */
      opted_out_at: optOut?.opted_out_at ?? null,
      do_not_contact: person.do_not_contact,
      do_not_contact_channels: person.do_not_contact_channels,
      subscriptions,
      suppressions,
    };
  }

  /**
   * Carry-over (§15): seed the target campaign from a prior one, atomically.
   *  - Support levels copy as a starting assumption (source='carryover');
   *    rows the target already has are never clobbered.
   *  - Voting status NEVER copies — it is election-specific by definition.
   *  - Subscriptions copy only behind the caller's explicit compliance
   *    confirmation (consent_source='copied', original consent_at preserved) —
   *    consent given to one entity is the caller's judgment to reuse.
   */
  public async carryOver(input: CarryOverCampaignType, auth: IAuthKeyPayload) {
    if (input.source_campaign_id === input.target_campaign_id) {
      throw new BadRequestError('Pick a different campaign to carry over from.');
    }
    await this.getRepo().assertWritable({ tenant_id: auth.tenant_id, campaign_id: input.target_campaign_id });
    await this.getCampaignOrThrow(auth.tenant_id, input.source_campaign_id);

    return this.getRepo()
      .transaction()
      .execute(async (trx) => {
        await extendStatementTimeout(trx, LONG_STATEMENT_TIMEOUT_MS);
        let supportCopied = 0;
        let subscriptionsCopied = 0;

        if (input.copy_support) {
          supportCopied = await this.factsRepo.copySupportLevels(
            {
              tenant_id: auth.tenant_id,
              source_campaign_id: input.source_campaign_id,
              target_campaign_id: input.target_campaign_id,
              user_id: auth.user_id,
            },
            trx,
          );
        }

        if (input.copy_subscriptions) {
          subscriptionsCopied = await this.subsRepo.copySubscribed(
            {
              tenant_id: auth.tenant_id,
              source_campaign_id: input.source_campaign_id,
              target_campaign_id: input.target_campaign_id,
              user_id: auth.user_id,
            },
            trx,
          );
          // Subscribers of an archived campaign are not counted until another campaign has them.
          if (subscriptionsCopied > 0) {
            await emitDomainEvent({ type: 'people.subscribed', tenantId: auth.tenant_id }, trx);
          }
        }

        try {
          await this.userActivity.log(
            {
              tenant_id: auth.tenant_id,
              user_id: auth.user_id,
              activity: 'update',
              entity: 'campaigns',
              entity_id: input.target_campaign_id,
              quantity: 1,
              metadata: {
                carry_over_from: input.source_campaign_id,
                support_copied: supportCopied,
                subscriptions_copied: subscriptionsCopied,
              },
            },
            trx,
          );
        } catch (e) {
          logger.error({ err: e }, 'Failed to log carry-over activity');
        }

        return { support_copied: supportCopied, subscriptions_copied: subscriptionsCopied };
      });
  }

  public override async delete(): Promise<never> {
    throw new BadRequestError('Campaigns cannot be deleted. Archive them instead.');
  }

  public override async deleteMany(): Promise<never> {
    throw new BadRequestError('Campaigns cannot be deleted. Archive them instead.');
  }

  /**
   * One campaign as the frontend's context payload carries it.
   *
   * The office columns travel with it because the frontend resolves every geography word it shows
   * from them — the households grid header, the canvassing coverage tab, the turf-cutting copy —
   * through `seatLabelFor` / `subdivisionLabelFor`. Those resolvers need the jurisdiction, the
   * region and the campaign's own override, so all three have to be here or nothing can be
   * labelled without another round trip.
   */
  private toContextItem(
    c: Awaited<ReturnType<CampaignsRepo['getSwitcherList']>>[number],
    areasByCampaign?: Map<string, string[]>,
  ) {
    return {
      id: String(c.id),
      name: c.name,
      kind: c.kind,
      status: c.status,
      startdate: c.startdate,
      enddate: c.enddate,
      jurisdiction: c.jurisdiction,
      office_region: c.office_region,
      office_locality: c.office_locality,
      chamber: c.chamber,
      seat_type: c.seat_type,
      seat_name: c.seat_name,
      seat_position: c.seat_position,
      seat_label_override: c.seat_label_override,
      office_title: c.office_title,
      /**
       * The areas this campaign represents. Carried on the context so the app can word a heading
       * with the right number ("in your ward" against "in your wards") without a second request.
       */
      seat_area_names: areasByCampaign?.get(String(c.id)) ?? [],
    };
  }

  /** Every campaign's areas in one read, keyed by campaign, so the context costs one query not N. */
  private async areasByCampaign(tenantId: string): Promise<Map<string, string[]>> {
    const rows = await this.areasRepo.findAreaNamesForTenant(tenantId);
    const byCampaign = new Map<string, string[]>();
    for (const row of rows) {
      const key = String(row.campaign_id);
      const list = byCampaign.get(key);
      if (list) list.push(row.name);
      else byCampaign.set(key, [row.name]);
    }
    return byCampaign;
  }

  private async getCampaignOrThrow(tenant_id: string, id: string) {
    const rows = await this.getRepo().getSwitcherList({ tenant_id });
    const campaign = rows.find((c) => String(c.id) === String(id));
    if (!campaign) throw new NotFoundError('We couldn’t find that campaign.');
    return campaign;
  }

  private async findOffice(tenant_id: string) {
    const rows = await this.getRepo().getSwitcherList({ tenant_id });
    return rows.find((c) => c.kind === 'office');
  }
}
