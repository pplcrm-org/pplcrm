import type { Transaction } from 'kysely';

import type {
  IAuthKeyPayload,
  SetDeliveryRequestStatusType,
  TurfDeliveryPurpose,
} from '../../../../../../../libs/common/src';

import { logger } from '../../../logger';
import { emitDomainEvent } from '../../../lib/domain-events';
import { UserActivityRepo } from '../../../lib/user-activity.repo';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
// Repos only, never CanvassingController: the canvassing module calls THIS service, and the
// repos import nothing above the base layer, so this direction stays cycle-free.
import { TurfAssignmentsRepo } from '../../canvassing/repositories/turf-assignments.repo';
import { DeliveryRelatedRecordsRepo } from '../repositories/delivery-related-records.repo';
import { DeliveryRequestsRepo, type DeliveredRequest, type Handover } from '../repositories/delivery-requests.repo';

/** A volunteer's undo of a delivery at one door. */
export interface DeliveryUndo {
  household_id: string;
  /** The volunteer who undoes it. Null when the link names nobody, who then has nothing to undo. */
  volunteer_person_id: string | null;
  via: string;
  undone_at: Date;
}

/**
 * What an undo did. Only 'undone' changed anything. 'not_theirs': staff or a colleague made the
 * delivery. 'requested_again': the household has an open request of the same kind.
 */
export type DeliveryUndoOutcome = 'undone' | 'nothing_to_undo' | 'not_theirs' | 'requested_again';

/**
 * The repositories the service works through. `DeliveriesController` passes the instances it
 * already holds, so the controller and the service share one of each; a caller in another module
 * passes nothing and the service builds its own.
 */
export interface DeliveryRequestsServiceDeps {
  readonly requestsRepo?: DeliveryRequestsRepo;
  readonly relatedRepo?: DeliveryRelatedRecordsRepo;
  readonly turfAssignments?: TurfAssignmentsRepo;
  readonly userActivity?: UserActivityRepo;
}

/**
 * The delivery-request operations other modules need: the delivery-turf pool and the door taps the
 * canvassing module calls, and the archive sweep the campaigns module calls. `DeliveriesController`
 * delegates its methods of the same names here.
 */
export class DeliveryRequestsService {
  private readonly requestsRepo: DeliveryRequestsRepo;
  private readonly relatedRepo: DeliveryRelatedRecordsRepo;
  private readonly turfAssignments: TurfAssignmentsRepo;
  private readonly userActivity: UserActivityRepo;

  constructor(deps: DeliveryRequestsServiceDeps = {}) {
    this.requestsRepo = deps.requestsRepo ?? new DeliveryRequestsRepo();
    this.relatedRepo = deps.relatedRepo ?? new DeliveryRelatedRecordsRepo();
    this.turfAssignments = deps.turfAssignments ?? new TurfAssignmentsRepo();
    this.userActivity = deps.userActivity ?? new UserActivityRepo();
  }

  // ---- The delivery-turf pool (pointer-column design, 2026-09-06) ---------

  /** Households with an approved, matching-purpose request nothing is carrying yet. */
  public getPoolHouseholdIds(
    input: { tenant_id: string; campaign_id: string; purpose: TurfDeliveryPurpose },
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    return this.requestsRepo.getPoolHouseholdIds(input, trx);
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
  ): Promise<Set<string>> {
    return this.requestsRepo.claimForTurf(trx, input);
  }

  /** The households an outing still has something to deliver to. */
  public findHouseholdsWithOpenCarried(
    trx: Transaction<Models>,
    input: { tenant_id: string; turf_id: string },
  ): Promise<Set<string>> {
    return this.requestsRepo.findHouseholdsWithOpenCarried(trx, input);
  }

  /** Retiring a delivery turf: its undelivered requests fall back into the pool. */
  public releaseTurfPointers(
    input: { tenant_id: string; turf_id: string; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    return this.requestsRepo.releaseTurfPointers(input, trx);
  }

  /**
   * Per-door delivery state for one outing's payload: what this turf carries at each
   * household. 'pending' wins over 'undeliverable' (a clean open request means the door
   * is still worth a stop), and 'delivered' only when nothing is open. A declined request
   * is owed to nobody and gives no state.
   */
  public async turfDeliveryStates(
    tenant_id: string,
    turf_id: string,
  ): Promise<Map<string, 'pending' | 'delivered' | 'undeliverable'>> {
    const rows = await this.requestsRepo.findStatesCarriedByTurf(tenant_id, turf_id);
    const out = new Map<string, 'pending' | 'delivered' | 'undeliverable'>();
    for (const r of rows) {
      if (r.status === 'declined') continue;
      const hid = String(r.household_id);
      const open = r.status === 'new' || r.status === 'approved';
      const state: 'pending' | 'delivered' | 'undeliverable' = open
        ? r.skip_reason != null
          ? 'undeliverable'
          : 'pending'
        : 'delivered';
      const prior = out.get(hid);
      if (prior === 'pending') continue;
      if (state === 'pending' || prior == null || prior === 'delivered') out.set(hid, state);
    }
    return out;
  }

  /**
   * The delivery outing's door tap: flip every open request THIS turf carries at the
   * household to delivered, in the op's transaction. Resolution by the pointer, not by
   * purpose — a 'both' outing leaves the sign and the flyer in one visit.
   *
   * 'already_delivered' (this outing's requests are all delivered) is a retried op or a
   * second volunteer at a done door — the world matches what was asked. 'none' means the
   * turf carries nothing here any more (the office declined it mid-shift) and the caller
   * owes the volunteer a rejection, not a success toast.
   */
  public async deliverTurfCarriedRequests(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: { turf_id: string; household_id: string; via: string; handover: Handover },
  ): Promise<'delivered' | 'already_delivered' | 'none'> {
    const rows = await this.requestsRepo.findCarriedAtHousehold(trx, {
      tenant_id: auth.tenant_id,
      turf_id: input.turf_id,
      household_id: input.household_id,
    });
    const open = rows.filter((r) => r.status === 'new' || r.status === 'approved');
    if (open.length === 0) return rows.some((r) => r.status === 'delivered') ? 'already_delivered' : 'none';

    const ids = open.map((r) => String(r.id));
    await this.requestsRepo.markManyDelivered(trx, {
      tenant_id: auth.tenant_id,
      ids,
      user_id: auth.user_id,
      handover: input.handover,
    });
    // The sign automation is about signs; a flyer drop must not fire it.
    const signIds = open.filter((r) => r.purpose === 'yard_sign').map((r) => String(r.id));
    await this.triggerSignDeliveredWorkflows(trx, auth.tenant_id, signIds);
    await this.logRequestStanding(trx, auth, ids, 'delivered', input.via);
    return 'delivered';
  }

  /** Undo of the tap above: what this volunteer delivered at the door for this outing goes back to owed. */
  public async undoTurfCarriedDelivery(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: DeliveryUndo & { turf_id: string },
  ): Promise<DeliveryUndoOutcome> {
    const delivered = await this.requestsRepo.findDeliveredCarriedAtHousehold(trx, {
      tenant_id: auth.tenant_id,
      turf_id: input.turf_id,
      household_id: input.household_id,
    });
    return this.takeBackDeliveries(trx, auth, delivered, input);
  }

  /** The households at which this volunteer delivered something for this outing. */
  public householdsDeliveredBy(input: { tenant_id: string; turf_id: string; person_id: string }): Promise<Set<string>> {
    return this.requestsRepo.findHouseholdsDeliveredBy(input);
  }

  /**
   * Set back to approved the requests that this volunteer delivered. Three deliveries stay:
   *
   * - one that staff or a colleague recorded. A delivery without a recorded person counts as theirs;
   * - one made after `undone_at`: the undo was recorded without signal and is about an earlier tap;
   * - one whose household has an open request of the same kind. It can have only one, and that one
   *   already says that the item is owed.
   */
  private async takeBackDeliveries(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    delivered: DeliveredRequest[],
    input: DeliveryUndo,
  ): Promise<DeliveryUndoOutcome> {
    const mine = delivered.filter(
      (r) => r.delivered_by_person_id != null && String(r.delivered_by_person_id) === input.volunteer_person_id,
    );
    const before = mine.filter((r) => r.delivered_at <= input.undone_at);
    if (before.length === 0) return delivered.length > mine.length ? 'not_theirs' : 'nothing_to_undo';

    const taken = await this.requestsRepo.findOpenPurposes(trx, {
      tenant_id: auth.tenant_id,
      household_id: input.household_id,
    });
    const ids: string[] = [];
    for (const request of before) {
      const purpose = String(request.purpose);
      if (taken.has(purpose)) continue;
      taken.add(purpose);
      ids.push(String(request.id));
    }
    if (ids.length === 0) return 'requested_again';

    await this.requestsRepo.markManyApproved(trx, { tenant_id: auth.tenant_id, ids, user_id: auth.user_id });
    await this.logRequestStanding(trx, auth, ids, 'undelivered', input.via);
    return 'undone';
  }

  /**
   * "Couldn't deliver": the reason lands on this outing's open requests at the door.
   * Status stays approved and the pointer stays — the door is still this outing's job
   * and returns to the pool only when the outing retires.
   */
  public async markTurfCarriedUndeliverable(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: { turf_id: string; household_id: string; reason: string },
  ): Promise<boolean> {
    const updated = await this.requestsRepo.setSkipReasonOnOpenCarried(trx, {
      tenant_id: auth.tenant_id,
      turf_id: input.turf_id,
      household_id: input.household_id,
      reason: input.reason,
      user_id: auth.user_id,
    });
    return updated > 0;
  }

  // ---- Called from the Canvass Companion, inside its op transaction -------

  /**
   * A canvasser handed the sign over at the door.
   *
   * Runs inside the caller's transaction so it either happens with the knock or not at all.
   * Two things it must get right:
   *
   * - **It creates the request when there is none**, because a canvasser carrying signs can
   *   hand one to somebody who has never asked. The tenant-wide open-per-household index is
   *   the real guard against a duplicate; a conflict means another campaign is holding this
   *   household's request, and the honest answer there is to do nothing rather than write
   *   into a context this volunteer is not walking.
   * - **It is idempotent.** An already-delivered request returns 'already_delivered' and writes
   *   nothing, so a retried offline op cannot double-log.
   *
   * The two nothing-happened outcomes are distinct on purpose: 'already_delivered' means the
   * world already matches what was asked, but 'other_campaign' means the handover was recorded
   * NOWHERE — the caller owes the volunteer an honest rejection, not a success toast (REVIEW6
   * T2-15). (The old driving-route stop transition is gone with the routes themselves —
   * turfs-absorb-deliveries Phase 4; a delivery-turf pointer, when one carries this request,
   * is untouched here: the turf shows the door as served either way.)
   */
  public async deliverHouseholdSign(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: { household_id: string; campaign_id: string; person_id: string | null; via: string; handover: Handover },
  ): Promise<'delivered' | 'already_delivered' | 'other_campaign'> {
    const resolution = await this.resolveSignRequestForDelivery(trx, auth, input);
    if (resolution.outcome !== 'ok') return resolution.outcome;
    const requestId = resolution.requestId;

    await this.requestsRepo.markOneDelivered(trx, {
      tenant_id: auth.tenant_id,
      id: requestId,
      user_id: auth.user_id,
      handover: input.handover,
    });
    // resolveSignRequestForDelivery already returned 'already_delivered' for a re-delivery,
    // so reaching here is a genuine transition.
    await this.triggerSignDeliveredWorkflows(trx, auth.tenant_id, [requestId]);
    await this.logRequestStanding(trx, auth, [requestId], 'delivered', input.via);
    return 'delivered';
  }

  /** Whether this household got a yard sign of this campaign after `since`. */
  public hasSignDeliveredAfter(
    trx: Transaction<Models>,
    input: { tenant_id: string; household_id: string; campaign_id: string; since: Date },
  ): Promise<boolean> {
    return this.requestsRepo.hasSignDeliveredAfter(trx, input);
  }

  /**
   * The canvasser undid it — they hadn't handed the sign over after all. Only the delivery made last
   * counts, and only if it is theirs (see `takeBackDeliveries`).
   *
   * The request returns to the pool as `approved` (somebody did ask for a sign, so it is
   * still owed). It stays with its delivery turf while that turf is in use and still has the
   * door; otherwise the pointer is cleared and the request is ready to be cut again.
   */
  public async undoHouseholdSignDelivery(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: DeliveryUndo & { campaign_id: string },
  ): Promise<DeliveryUndoOutcome> {
    const request = await this.requestsRepo.findLatestDeliveredSignRequest(trx, {
      tenant_id: auth.tenant_id,
      household_id: input.household_id,
      campaign_id: input.campaign_id,
    });
    return this.takeBackDeliveries(trx, auth, request ? [request] : [], input);
  }

  /** The request a doorstep delivery should be written against, creating one if needed. */
  private async resolveSignRequestForDelivery(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    input: { household_id: string; campaign_id: string; person_id: string | null },
  ): Promise<{ outcome: 'ok'; requestId: string } | { outcome: 'already_delivered' } | { outcome: 'other_campaign' }> {
    const existing = await this.requestsRepo.findLatestSignRequestForDelivery(trx, {
      tenant_id: auth.tenant_id,
      household_id: input.household_id,
      campaign_id: input.campaign_id,
    });
    // Already delivered — a retried op, or a second canvasser at the same door.
    if (existing && String(existing.status) === 'delivered') return { outcome: 'already_delivered' };
    if (existing) return { outcome: 'ok', requestId: String(existing.id) };

    // A conflict means another campaign holds this household's open request: nothing is inserted.
    const created = await this.requestsRepo.insertCanvassSignRequest(trx, {
      tenant_id: auth.tenant_id,
      campaign_id: input.campaign_id,
      household_id: input.household_id,
      person_id: input.person_id,
      user_id: auth.user_id,
    });
    return created?.id != null ? { outcome: 'ok', requestId: String(created.id) } : { outcome: 'other_campaign' };
  }

  /**
   * Campaign archive sweep (§15): an archived campaign is read-only, so its open requests would
   * otherwise hold the one-open-request-per-household slot forever. Retire its delivery turfs,
   * then decline its open requests — all on the caller's (archive) transaction. (The route-cancel
   * half retired with the routes themselves — turfs-absorb-deliveries Phase 4.)
   */
  public async closeCampaignDeliveries(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    campaignId: string,
  ): Promise<{ declined: number; turfsRetired: number }> {
    // An archived (read-only) campaign must not keep volunteers out delivering for it.
    // Retire its delivery turfs, revoke their links, and drop their undelivered requests
    // back into the pool — where the blanket decline below then closes them like every
    // other open request of the campaign.
    const deliveryTurfs = await this.relatedRepo.findUnretiredDeliveryTurfs(trx, auth.tenant_id, campaignId);
    for (const turf of deliveryTurfs) {
      const turfId = String(turf.id);
      await this.turfAssignments.revokeForTurf(
        { tenant_id: auth.tenant_id, turf_id: turfId, user_id: auth.user_id },
        trx,
      );
      await this.requestsRepo.releaseTurfPointers(
        { tenant_id: auth.tenant_id, turf_id: turfId, user_id: auth.user_id },
        trx,
      );
      await this.relatedRepo.markTurfRetired(trx, {
        tenant_id: auth.tenant_id,
        turf_id: turfId,
        user_id: auth.user_id,
      });
    }

    const openRequestIds = (await this.requestsRepo.findOpenForCampaign(trx, auth.tenant_id, campaignId)).map((r) =>
      String(r.id),
    );
    if (openRequestIds.length === 0) {
      return { declined: 0, turfsRetired: deliveryTurfs.length };
    }

    await this.requestsRepo.declineAndClearTurf(trx, {
      tenant_id: auth.tenant_id,
      ids: openRequestIds,
      user_id: auth.user_id,
    });
    await this.logRequestStanding(trx, auth, openRequestIds, 'declined');
    return { declined: openRequestIds.length, turfsRetired: deliveryTurfs.length };
  }

  /**
   * Fire the `sign_delivered` automation trigger for requests that just reached 'delivered'. The
   * automation is about signs, so a flyer among them fires nothing.
   * Enrollment is person-based, so a request without a requester (`person_id` null — e.g. a
   * canvasser planting a sign nobody asked for) enrolls nobody. Runs on the caller's
   * transaction; a workflow failure is logged and never rolls the delivery back.
   */
  public async triggerSignDeliveredWorkflows(
    trx: Transaction<Models>,
    tenantId: string,
    requestIds: string[],
  ): Promise<void> {
    if (requestIds.length === 0) return;
    try {
      const rows = await this.requestsRepo.findSignRequesters(trx, tenantId, requestIds);
      for (const row of rows) {
        if (row.person_id == null) continue;
        await emitDomainEvent({ type: 'sign.delivered', tenantId, personId: String(row.person_id) }, trx);
      }
    } catch (err) {
      logger.error({ err }, 'Failed to trigger sign_delivered workflows');
    }
  }

  /**
   * Request standing changes surface on the household's (and requester's) activity feed —
   * the sign lives at the door, so that's where its history belongs (honest attribution, §22.7).
   * Route-level history is logged separately by applyStopTransition/logRouteActivity.
   */
  public async logRequestStanding(
    trx: Transaction<Models> | undefined,
    auth: IAuthKeyPayload,
    requestIds: string[],
    status: 'recorded' | 'undelivered' | SetDeliveryRequestStatusType['status'],
    /** Who did it, when it wasn't staff in the CRM — e.g. "via Canvass Companion (Mai N.)". */
    via = 'staff',
  ): Promise<void> {
    const changes: Record<typeof status, string> = {
      recorded: 'request recorded',
      new: 'request reopened',
      approved: 'request approved',
      declined: 'request declined',
      delivered: 'marked delivered',
      // The request lands back on 'approved', but "approved" would describe an office
      // decision rather than what happened, which was somebody taking a delivery back.
      undelivered: 'delivery undone',
    };
    try {
      const rows = await this.requestsRepo.findActivityTargets(auth.tenant_id, requestIds, trx);
      for (const r of rows) {
        // One call can hold both kinds.
        const message = `${r.purpose === 'flyer' ? 'Flyer' : 'Yard sign'} ${changes[status]}`;
        const targets: Array<{ entity: string; entity_id: string }> = [
          { entity: 'households', entity_id: String(r.household_id) },
        ];
        if (r.person_id != null) targets.push({ entity: 'persons', entity_id: String(r.person_id) });
        for (const target of targets) {
          await this.userActivity.log(
            {
              tenant_id: auth.tenant_id,
              user_id: auth.user_id,
              activity: status === 'recorded' ? 'create' : 'update',
              entity: target.entity,
              entity_id: target.entity_id,
              quantity: 1,
              metadata: {
                // The name predates flyers; `purpose` says which kind this is.
                action: 'yard_sign_status',
                purpose: r.purpose,
                message,
                entity_label: message,
                request_id: String(r.id),
                via,
              },
            },
            trx,
          );
        }
      }
    } catch (err) {
      logger.error({ err }, 'Failed to log yard sign standing activity');
    }
  }
}
