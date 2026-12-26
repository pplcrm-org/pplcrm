import type { Transaction } from 'kysely';

import { ADD_FROM_LIST_CAP, DELIVERY_PURPOSE_NOUNS } from '../../../../../../libs/common/src';
import type {
  AddDeliveryRequestType,
  AddDeliveryRequestsFromListType,
  DeliveryPurpose,
  GetSignStatusType,
  IAuthKeyPayload,
  SetDeliveryRequestStatusType,
  TurfDeliveryPurpose,
  UpdateDeliveryRequestType,
  getAllOptionsType,
} from '../../../../../../libs/common/src';

import { BadRequestError, ConflictError, NotFoundError } from '../../errors/app-errors';
import { chunk } from '../../lib/chunk';
import { UserActivityRepo } from '../../lib/user-activity.repo';
import type { Models, OperationDataType } from '../../../../../../libs/common/src/lib/kysely.models';
import { CampaignsRepo } from '../campaigns/repositories/campaigns.repo';
// Repos only, never CanvassingController — the canvassing controller imports THIS one,
// and the repos import nothing above the base layer, so this direction stays cycle-free.
import { TurfAssignmentsRepo } from '../canvassing/repositories/turf-assignments.repo';
import { TurfHouseholdsRepo } from '../canvassing/repositories/turf-households.repo';
// Cycle-safe like the repos above: the lists controller reaches only campaigns, households
// and persons — never this module or canvassing.
import { ListsService } from '../lists/services/lists.service';
import { DeliveryRelatedRecordsRepo } from './repositories/delivery-related-records.repo';
import { DeliveryRequestsRepo, type Handover } from './repositories/delivery-requests.repo';
import {
  DeliveryRequestsService,
  type DeliveryUndo,
  type DeliveryUndoOutcome,
} from './services/delivery-requests.service';

/**
 * The partial unique index enforcing "one open delivery request per household PER PURPOSE"
 "one open delivery request per household PER PURPOSE"
 * (§14; scoped per purpose by the 2026-09-06 turf-modes migration — an open yard-sign request
 * and an open flyer request may coexist on one household, two of the same kind may not).
 */
const OPEN_HOUSEHOLD_UNIQUE_INDEX = 'uq_delivery_requests_open_per_household_purpose';

/** Narrow a DB purpose value; unknown stored values read as the default purpose. */
function asPurpose(value: unknown): DeliveryPurpose {
  return value === 'flyer' ? 'flyer' : 'yard_sign';
}

/**
 * True for the Postgres unique-violation (23505) raised by the open-per-household partial index —
 * the concurrency guard behind the check-then-insert. Constraint-scoped so an unrelated unique
 * violation is never silently swallowed; tolerates a missing constraint name (bare 23505).
 */
function isOpenHouseholdConflict(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; constraint?: unknown };
  if (e.code !== '23505') return false;
  return e.constraint == null || e.constraint === OPEN_HOUSEHOLD_UNIQUE_INDEX;
}

export class DeliveriesController {
  private readonly lists = new ListsService();
  private readonly requestsRepo = new DeliveryRequestsRepo();
  private readonly relatedRepo = new DeliveryRelatedRecordsRepo();
  private readonly turfAssignments = new TurfAssignmentsRepo();
  private readonly turfHouseholds = new TurfHouseholdsRepo();
  private readonly campaignsRepo = new CampaignsRepo();
  private readonly userActivity = new UserActivityRepo();

  // The operations other modules call live in the service; it shares this controller's repositories.
  private readonly requestsService = new DeliveryRequestsService({
    requestsRepo: this.requestsRepo,
    relatedRepo: this.relatedRepo,
    turfAssignments: this.turfAssignments,
    userActivity: this.userActivity,
  });

  // ---- Requests -----------------------------------------------------------
  public getAllRequests(tenant: string, options?: getAllOptionsType) {
    return this.requestsRepo.getAllWithCounts({ tenant_id: tenant, options: options as never });
  }

  public getRequestCounts(tenant: string, options?: { campaignId?: string }) {
    return this.requestsRepo.getStatusCounts(tenant, options);
  }

  public getReadyCount(tenant: string, options?: { campaignId?: string }) {
    return this.requestsRepo.getReadyCount(tenant, options);
  }

  // ---- The delivery-turf pool (pointer-column design, 2026-09-06) ---------
  // Called by the canvassing module. The code is in `services/delivery-requests.service.ts`.

  /** Households with an approved, matching-purpose request nothing is carrying yet. */
  public getPoolHouseholdIds(
    input: { tenant_id: string; campaign_id: string; purpose: TurfDeliveryPurpose },
    trx?: Transaction<Models>,
  ) {
    return this.requestsService.getPoolHouseholdIds(input, trx);
  }

  /** Claim the pool requests behind a cut's doors; returns the households actually won. */
  public claimRequestsForTurf(
    trx: Transaction<Models>,
    input: {
      tenant_id: string;
      campaign_id: string;
      turf_id: string;
      household_ids: string[];
      purpose: TurfDeliveryPurpose;
      user_id: string;
    },
  ) {
    return this.requestsService.claimRequestsForTurf(trx, input);
  }

  /** Retiring a delivery turf: its undelivered requests fall back into the pool. */
  public releaseTurfPointers(
    input: { tenant_id: string; turf_id: string; user_id: string },
    trx?: Transaction<Models>,
  ) {
    return this.requestsService.releaseTurfPointers(input, trx);
  }

  /** Per-door delivery state for one outing's payload: what this turf carries at each household. */
  public async turfDeliveryStates(
    tenant_id: string,
    turf_id: string,
  ): Promise<Map<string, 'pending' | 'delivered' | 'undeliverable'>> {
    return this.requestsService.turfDeliveryStates(tenant_id, turf_id);
  }

  /** The delivery outing's door tap: every open request this turf carries at the household becomes delivered. */
  public async deliverTurfCarriedRequests(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: { turf_id: string; household_id: string; via: string; handover: Handover },
  ): Promise<'delivered' | 'already_delivered' | 'none'> {
    return this.requestsService.deliverTurfCarriedRequests(trx, auth, input);
  }

  /** Undo of the tap above: what this volunteer delivered at the door for this outing goes back to owed. */
  public async undoTurfCarriedDelivery(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: DeliveryUndo & { turf_id: string },
  ): Promise<DeliveryUndoOutcome> {
    return this.requestsService.undoTurfCarriedDelivery(trx, auth, input);
  }

  /** The households at which this volunteer delivered something for this outing. */
  public householdsDeliveredBy(input: { tenant_id: string; turf_id: string; person_id: string }): Promise<Set<string>> {
    return this.requestsService.householdsDeliveredBy(input);
  }

  /** "Couldn't deliver": the reason lands on this outing's open requests at the door. */
  public async markTurfCarriedUndeliverable(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: { turf_id: string; household_id: string; reason: string },
  ): Promise<boolean> {
    return this.requestsService.markTurfCarriedUndeliverable(trx, auth, input);
  }

  /** Yard-sign standing for one household in one campaign context (household/person pages). */
  public async getSignStatus(auth: IAuthKeyPayload, input: GetSignStatusType) {
    const request = await this.requestsRepo.getSignStatus(auth.tenant_id, input.household_id, input.campaign_id);
    // The open-request guard is per-household across ALL campaigns, but this read is
    // campaign-scoped — so when another campaign holds the open request, say so instead of
    // leaving the UI to offer a create that can only 409 (disclosure over suppression).
    let open_in_other_campaign: { campaign_id: string | null; campaign_name: string; status: string } | null = null;
    if (!request || request.status === 'declined' || request.status === 'delivered') {
      const open = await this.requestsRepo.getOpenForHousehold(auth.tenant_id, input.household_id, 'yard_sign');
      if (open && open.campaign_id !== String(input.campaign_id)) {
        open_in_other_campaign = {
          campaign_id: open.campaign_id,
          campaign_name: open.campaign_name,
          status: open.status,
        };
      }
    }
    return { request, open_in_other_campaign };
  }

  /** The 409 for "one open request per household per kind", naming purpose + holding campaign. */
  private openHouseholdConflictError(purpose: DeliveryPurpose, open: { campaign_name: string } | null): ConflictError {
    const noun = DELIVERY_PURPOSE_NOUNS[purpose];
    return new ConflictError(
      open
        ? `This household already has an open ${noun} in ${open.campaign_name}.`
        : `This household already has an open ${noun}.`,
    );
  }

  public async addRequest(auth: IAuthKeyPayload, input: AddDeliveryRequestType) {
    const purpose = input.purpose ?? 'yard_sign';
    const barred = await this.relatedRepo.findHouseholdsDoNotContact(auth.tenant_id, [input.household_id]);
    if (barred.length > 0) {
      throw new BadRequestError(
        'This household asked not to be contacted, so nothing can be delivered there. If they changed their mind, remove the "do not contact" mark on the household page first.',
      );
    }
    // Guard: a household with an OPEN request of this kind (new/approved, incl. routed) can't
    // have a second one. A different kind (sign vs flyer) may coexist.
    const open = await this.requestsRepo.getOpenForHousehold(auth.tenant_id, input.household_id, purpose);
    if (open) {
      throw this.openHouseholdConflictError(purpose, open);
    }
    const personId = input.person_id ? String(input.person_id) : null;
    const row = {
      tenant_id: auth.tenant_id,
      // The context this request belongs to (§15).
      campaign_id: await this.campaignsRepo.resolveForWrite({
        tenant_id: auth.tenant_id,
        campaign_id: input.campaign_id,
      }),
      household_id: input.household_id,
      person_id: personId,
      web_form_id: null,
      source: 'manual',
      status: 'new',
      purpose,
      notes: input.notes ?? null,
      createdby_id: auth.user_id,
      updatedby_id: auth.user_id,
    } as OperationDataType<'delivery_requests', 'insert'>;
    let created: { id: string | number };
    try {
      created = await this.requestsRepo.add({ row });
    } catch (err) {
      // The pre-check above is only a fast path: a concurrent create can pass it too and then hit
      // the partial unique index uq_delivery_requests_open_per_household_purpose (23505). Treat
      // the race as exactly what it is — an open request already exists — a 409, never a 500.
      if (isOpenHouseholdConflict(err)) {
        const winner = await this.requestsRepo.getOpenForHousehold(auth.tenant_id, input.household_id, purpose);
        throw this.openHouseholdConflictError(purpose, winner);
      }
      throw err;
    }
    await this.requestsService.logRequestStanding(undefined, auth, [String(created.id)], 'recorded');
    return { id: String(created.id) };
  }

  /**
   * Bulk targeting intake (§ turfs-absorb-deliveries Phase 2): one APPROVED request per
   * eligible household in a list — the staff-driven path for "flyer this neighbourhood",
   * feeding the delivery-turf pool directly (approved, so cuttable without a second pass).
   *
   * Eligibility, in order:
   *  - a people list contributes each member's household; DNC and deceased members never
   *    become requesters, and a household whose every listed member is barred contributes
   *    nothing. The requester is the lowest-id eligible member (deterministic re-runs).
   *  - a household list contributes its households with no requester; a household whose
   *    every living resident is DNC is skipped (they asked not to hear from us — a
   *    doorstep drop is a message like any other). Empty households pass.
   *  - a household marked do-not-contact is skipped, whoever lives there.
   *  - the tenant's placeholder household never gets a request (no real door).
   *  - households already holding an OPEN request of this purpose are skipped, and the
   *    per-purpose partial index catches any race the pre-check misses (DO NOTHING).
   *  - the batch stops at ADD_FROM_LIST_CAP, reported back as `capped`.
   *
   * Activity: ONE workspace log entry with the counts — deliberately not the per-household
   * standing log, which writes rows one at a time and would turn a 5,000-door intake into
   * 10,000 awaited inserts. The requests themselves carry source 'manual' + created_by.
   */
  public async addRequestsFromList(
    auth: IAuthKeyPayload,
    input: AddDeliveryRequestsFromListType,
  ): Promise<{ created: number; skipped_open: number; skipped_barred: number; capped: boolean }> {
    const campaignId = await this.campaignsRepo.resolveForWrite({
      tenant_id: auth.tenant_id,
      campaign_id: input.campaign_id,
    });
    const members = await this.lists.getCurrentMembers(auth, String(input.list_id));

    const placeholderRow = await this.relatedRepo.findPlaceholderHousehold(auth.tenant_id);
    const placeholderId =
      placeholderRow?.placeholder_household_id != null ? String(placeholderRow.placeholder_household_id) : null;

    // household id → requester person id (or null). skippedBarred counts households the
    // DNC/deceased rules removed entirely.
    const requesterByHousehold = new Map<string, string | null>();
    let skippedBarred = 0;

    if (members.object === 'people') {
      const eligibleByHousehold = new Map<string, string>();
      const barredHouseholds = new Set<string>();
      for (const ids of chunk(members.ids)) {
        const rows = await this.relatedRepo.findPersonsContactState(auth.tenant_id, ids);
        for (const r of rows) {
          if (r.household_id == null) continue;
          const hid = String(r.household_id);
          if (placeholderId != null && hid === placeholderId) continue;
          if (r.do_not_contact || r.deceased_at != null) {
            barredHouseholds.add(hid);
            continue;
          }
          const pid = String(r.id);
          const prior = eligibleByHousehold.get(hid);
          if (prior == null || Number(pid) < Number(prior)) eligibleByHousehold.set(hid, pid);
        }
      }
      for (const [hid, pid] of eligibleByHousehold) requesterByHousehold.set(hid, pid);
      for (const hid of barredHouseholds) if (!eligibleByHousehold.has(hid)) skippedBarred++;
    } else {
      const candidates = members.ids.map(String).filter((hid) => placeholderId == null || hid !== placeholderId);
      // A household where somebody living is NOT DNC stays; only unanimous DNC skips it.
      // Empty households (nobody living on file) pass — there is still a door.
      const hasLiving = new Set<string>();
      const hasContactable = new Set<string>();
      for (const ids of chunk(candidates)) {
        const rows = await this.relatedRepo.findResidentsContactState(auth.tenant_id, ids);
        for (const r of rows) {
          if (r.household_id == null || r.deceased_at != null) continue;
          const hid = String(r.household_id);
          hasLiving.add(hid);
          if (!r.do_not_contact) hasContactable.add(hid);
        }
      }
      for (const hid of candidates) {
        if (hasLiving.has(hid) && !hasContactable.has(hid)) {
          skippedBarred++;
          continue;
        }
        requesterByHousehold.set(hid, null);
      }
    }

    for (const ids of chunk([...requesterByHousehold.keys()])) {
      for (const hid of await this.relatedRepo.findHouseholdsDoNotContact(auth.tenant_id, ids)) {
        if (requesterByHousehold.delete(hid)) skippedBarred++;
      }
    }

    // Skip households already holding an open request of this kind (tenant-wide, like the
    // index). The pre-check keeps the counts honest; the DO NOTHING below wins any race.
    let skippedOpen = 0;
    const householdIds = [...requesterByHousehold.keys()];
    for (const ids of chunk(householdIds)) {
      const rows = await this.requestsRepo.findHouseholdsWithOpenRequest(auth.tenant_id, ids, input.purpose);
      for (const r of rows) {
        if (requesterByHousehold.delete(String(r.household_id))) skippedOpen++;
      }
    }

    // Deterministic order, then the cap.
    const eligible = [...requesterByHousehold.keys()].sort((a, b) => Number(a) - Number(b));
    const capped = eligible.length > ADD_FROM_LIST_CAP;
    const batch = capped ? eligible.slice(0, ADD_FROM_LIST_CAP) : eligible;

    let created = 0;
    for (const ids of chunk(batch, 1000)) {
      const values = ids.map(
        (hid) =>
          ({
            tenant_id: auth.tenant_id,
            campaign_id: campaignId,
            household_id: hid,
            person_id: requesterByHousehold.get(hid) ?? null,
            web_form_id: null,
            source: 'manual',
            status: 'approved',
            purpose: input.purpose,
            notes: null,
            createdby_id: auth.user_id,
            updatedby_id: auth.user_id,
          }) as OperationDataType<'delivery_requests', 'insert'>,
      );
      const inserted = await this.requestsRepo.insertSkippingConflicts(values);
      created += inserted.length;
      skippedOpen += ids.length - inserted.length;
    }

    await this.userActivity.log({
      tenant_id: auth.tenant_id,
      user_id: auth.user_id,
      activity: 'create',
      entity: 'delivery_request',
      entity_id: String(input.list_id),
      quantity: created,
      metadata: {
        action: 'add_requests_from_list',
        list_id: String(input.list_id),
        purpose: input.purpose,
        created,
        skipped_open: skippedOpen,
        skipped_barred: skippedBarred,
        capped,
      },
    });

    return { created, skipped_open: skippedOpen, skipped_barred: skippedBarred, capped };
  }

  public async updateRequestNotes(auth: IAuthKeyPayload, id: string, input: UpdateDeliveryRequestType) {
    await this.assertCampaignsWritable(auth.tenant_id, [id]);
    const updated = await this.requestsRepo.update({
      tenant_id: auth.tenant_id,
      id,
      row: { notes: input.notes ?? null, updatedby_id: auth.user_id, updated_at: new Date() } as OperationDataType<
        'delivery_requests',
        'update'
      >,
    });
    if (!updated) throw new NotFoundError('We couldn’t find that request. It may have been deleted.');
    return { id };
  }

  /** An archived campaign is read-only (§15), and with it the requests that belong to it. */
  private async assertCampaignsWritable(tenant_id: string, ids: string[], trx?: Transaction<Models>): Promise<void> {
    for (const campaign_id of await this.requestsRepo.findCampaignIds(tenant_id, ids, trx)) {
      await this.campaignsRepo.assertWritable({ tenant_id, campaign_id }, trx);
    }
  }

  public async setRequestStatus(auth: IAuthKeyPayload, input: SetDeliveryRequestStatusType) {
    try {
      return await this.doSetRequestStatus(auth, input);
    } catch (err) {
      // Reopening a declined/delivered request (→ new/approved) can collide with the
      // open-per-household index when another campaign already holds the open request.
      if (isOpenHouseholdConflict(err)) {
        const blocked =
          input.ids.length === 1 ? await this.openRequestBlockingReopen(auth.tenant_id, input.ids[0] ?? '') : null;
        throw this.openHouseholdConflictError(blocked?.purpose ?? 'yard_sign', blocked?.open ?? null);
      }
      throw err;
    }
  }

  /** The open same-purpose request on the same household as `requestId` — what a reopen collided with. */
  private async openRequestBlockingReopen(tenantId: string, requestId: string) {
    const row = await this.requestsRepo.findHouseholdAndPurpose(tenantId, requestId);
    if (!row) return null;
    const purpose = asPurpose(row.purpose);
    const open = await this.requestsRepo.getOpenForHousehold(tenantId, String(row.household_id), purpose);
    return { purpose, open };
  }

  private async doSetRequestStatus(auth: IAuthKeyPayload, input: SetDeliveryRequestStatusType) {
    return this.requestsRepo.transaction().execute(async (trx) => {
      const directIds = input.ids;
      if (directIds.length > 0) {
        // One request of another campaign refuses the whole batch (§15): the statements below match
        // by id alone and would otherwise change it, or report it as updated.
        await this.requestsRepo.assertWithinPin({ tenant_id: auth.tenant_id, ids: directIds }, trx);
        // Declining stays possible: an open request keeps the household's only place of its kind.
        if (input.status !== 'declined') await this.assertCampaignsWritable(auth.tenant_id, directIds, trx);
        // The sign_delivered trigger fires only on a genuine transition, so capture which of
        // these rows were not already delivered before the blanket update below.
        let newlyDelivered: string[] = [];
        if (input.status === 'delivered') {
          const notYet = await this.requestsRepo.findNotYetDelivered(trx, auth.tenant_id, directIds);
          newlyDelivered = notYet.map((r) => String(r.id));
        }
        // Declining (or reopening to 'new') a request a delivery turf is carrying: clear
        // the pointer — one of its two clear sites — and take the door off the volunteer's
        // list, so nobody drives to deliver a task the office just cancelled. A door where the
        // turf carries another request (a sign beside a flyer) stays: read the doors before the
        // update clears the pointers, and look for what is left after it. Knock history
        // is kept; removeDoors only unlinks the household from the turf. A manual staff
        // 'delivered' deliberately does neither: the pointer stays as provenance and the
        // door stays on the turf, where the companion shows it as already served.
        const doorsByTurf = new Map<string, string[]>();
        if (input.status === 'declined' || input.status === 'new') {
          // Before any read: two people declining the sign and the flyer of one door at the same moment
          // would each still see the other's request on the turf, and both would keep the door.
          await this.turfHouseholds.lockDoorAssignment(trx, auth.tenant_id);
          const carried = await this.requestsRepo.findCarriedDoors(trx, auth.tenant_id, directIds);
          for (const r of carried) {
            const turfId = String(r.turf_id);
            doorsByTurf.set(turfId, [...(doorsByTurf.get(turfId) ?? []), String(r.household_id)]);
          }
        }
        await this.requestsRepo.setStatusForIds(trx, {
          tenant_id: auth.tenant_id,
          ids: directIds,
          status: input.status,
          user_id: auth.user_id,
        });
        for (const [turf_id, doors] of doorsByTurf) {
          const door = { tenant_id: auth.tenant_id, turf_id };
          const still = await this.requestsRepo.findHouseholdsCarriedByTurf(trx, { ...door, household_ids: doors });
          const household_ids = doors.filter((h) => !still.has(h));
          await this.turfHouseholds.removeDoors({ ...door, household_ids }, trx);
        }
        await this.requestsService.triggerSignDeliveredWorkflows(trx, auth.tenant_id, newlyDelivered);
      }
      await this.requestsService.logRequestStanding(trx, auth, input.ids, input.status);
      return { updated: input.ids.length };
    });
  }

  // ---- Called from the Canvass Companion, inside its op transaction -------
  // The code is in `services/delivery-requests.service.ts`.

  /** A canvasser handed the sign over at the door. */
  public async deliverHouseholdSign(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: { household_id: string; campaign_id: string; person_id: string | null; via: string; handover: Handover },
  ): Promise<'delivered' | 'already_delivered' | 'other_campaign'> {
    return this.requestsService.deliverHouseholdSign(trx, auth, input);
  }

  /** The canvasser undid it: they hadn't handed the sign over after all. */
  public async undoHouseholdSignDelivery(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: DeliveryUndo & { campaign_id: string },
  ): Promise<DeliveryUndoOutcome> {
    return this.requestsService.undoHouseholdSignDelivery(trx, auth, input);
  }

  /** Campaign archive sweep (§15): retire the campaign's delivery turfs, then decline its open requests. */
  public async closeCampaignDeliveries(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    campaignId: string,
  ): Promise<{ declined: number; turfsRetired: number }> {
    return this.requestsService.closeCampaignDeliveries(trx, auth, campaignId);
  }
}
