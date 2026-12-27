import type {
  CutTurfsType,
  EnsureUniverseListType,
  IAuthKeyPayload,
  TurfDeliveryPurpose,
  TurfMode,
} from '../../../../../../../libs/common/src';
import {
  DEFAULT_NOT_RECENT_DAYS,
  universeListDescription,
  universeListName,
  universeListRules,
} from '../../../../../../../libs/common/src';
import { TRPCError } from '@trpc/server';
import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { orderStops, type OrderableStop } from '../../../lib/routing/plan-routes';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import { cutTurfs as clusterTurfs, previewCut as previewCutPlan, type DoorPoint } from '../lib/cutting-engine';
import { pinnedCampaignId } from '../../../lib/tenant-context';
import { selectDoorsForRefresh, type RefreshSelection } from '../lib/refresh-bounds';
import { resolveTurfBoundary } from '../lib/turf-boundary';
import type { TurfsRepo } from '../repositories/turfs.repo';
import type { CutPreviewResult, TurfRefreshResult } from '../types';
import { CanvassingService } from './canvassing-service.base';

type TurfCore = NonNullable<Awaited<ReturnType<TurfsRepo['getTurfCore']>>>;

/** Its doors may have been cut into other turfs since, and nobody can be assigned to it any more. */
function refuseRetired(status: string | null): void {
  if (status === 'retired') {
    throw new BadRequestError('A retired turf cannot be refreshed. Cut new turfs for its doors instead.');
  }
}

/** Cutting a universe of doors into turfs, and refreshing a turf from its list or request pool. */
export class TurfCuttingService extends CanvassingService {
  // ---------------------------------------------------------- cut turfs -----

  /**
   * The smart list behind a named universe preset ("All supporters", "Never
   * canvassed", "Not canvassed in X days") — created on first use, reused by
   * exact name after that, so cutting from a preset twice never mints
   * "All supporters (2)". The created list is an ordinary dynamic people list:
   * it shows on the Lists page, opens in the rule builder, and stays editable.
   *
   * Reuse is by name alone, deliberately: if the workspace already has a list
   * called "All supporters" — even a hand-made one with different rules — that
   * list IS what those words mean here, and silently shadowing it with a
   * second list of the same name would be worse. The response says which
   * happened so the wizard can tell the user.
   */
  public async ensureUniverseList(
    auth: IAuthKeyPayload,
    input: EnsureUniverseListType,
  ): Promise<{ list_id: string; name: string; reused: boolean }> {
    const days = input.days ?? DEFAULT_NOT_RECENT_DAYS;
    const name = universeListName(input.preset, days);

    // Someone limited to one campaign, or an Admin who names one, reuses that campaign's list only
    // (§15): a list of the same name in another campaign describes that campaign's own records.
    const campaignId = pinnedCampaignId() ?? input.campaign_id ?? null;
    const findByName = async (): Promise<string | null> => {
      const row = await this.getRepo()
        .db.selectFrom('lists')
        .select('id')
        .where('tenant_id', '=', auth.tenant_id)
        .where('name', '=', name)
        .$if(campaignId !== null, (qb) => qb.where('campaign_id', '=', campaignId))
        .executeTakeFirst();
      return row ? String(row.id) : null;
    };

    const existing = await findByName();
    if (existing) return { list_id: existing, name, reused: true };

    try {
      const created = await this.lists.addList(
        {
          name,
          description: universeListDescription(input.preset, days),
          object: 'people',
          is_dynamic: true,
          definition: { advancedFilterModel: universeListRules(input.preset, days), tags: [] },
          ...(campaignId !== null && { campaign_id: campaignId }),
        },
        auth,
      );
      return { list_id: String(created.id), name, reused: false };
    } catch (err) {
      // Two staff opening the wizard at once: the loser of the unique-name race
      // reuses the winner's list, same as the friendly path above.
      if (err instanceof TRPCError && err.code === 'CONFLICT') {
        const raced = await findByName();
        if (raced) return { list_id: raced, name, reused: true };
      }
      throw err;
    }
  }

  public async previewCut(auth: IAuthKeyPayload, input: CutTurfsType): Promise<CutPreviewResult> {
    // The preview must be cut against the same map the real cut will use, or it can promise a
    // turf count the cut then contradicts. The same goes for the campaign.
    const campaignId = await this.campaignForPreview(auth, input.campaign_id);
    const mode = input.mode ?? 'canvass';
    const boundary = await resolveTurfBoundary(this.turfsRepo().db, {
      tenant_id: auth.tenant_id,
      campaign_id: campaignId,
    });
    const doors =
      mode === 'delivery'
        ? await this.resolveDeliveryPoolDoors(auth, campaignId, input.delivery_purpose ?? 'both', boundary.set_id)
        : await this.resolveUniverseDoors(auth, input.list_id ?? null, boundary.set_id);
    const covered = campaignId
      ? await this.turfHouseholds.getCoveredHouseholdIds({
          tenant_id: auth.tenant_id,
          campaign_id: campaignId,
          mode,
          household_ids: doors.map((d) => d.household_id),
        })
      : new Set<string>();
    const free = doors.filter((d) => !covered.has(d.household_id));
    return {
      ...previewCutPlan(free, input.doors_per_turf),
      // From the doors, not from the map: a map none of these doors has an area on keeps nothing apart.
      bounded: free.some((d) => d.lat != null && d.lng != null && d.boundaryName != null),
      already_in_turf: covered.size,
    };
  }

  /**
   * The campaign the cut will be made for, resolved the same way as in `cutTurfs`. Null when none was
   * named and the workspace has no office context: there is nothing to cut for, so the preview uses no
   * map and finds no turf that already covers a door.
   */
  private async campaignForPreview(auth: IAuthKeyPayload, named: string | undefined): Promise<string | null> {
    try {
      return await this.campaignsRepo.resolveForWrite({ tenant_id: auth.tenant_id, campaign_id: named });
    } catch (err) {
      if (!named && err instanceof NotFoundError) return null;
      throw err;
    }
  }

  /**
   * The delivery universe: households with an approved, matching-purpose request nothing
   * is carrying (turf pointer NULL, no pending route stop), in the campaign this cut is
   * for. A list never applies — the request pool IS the universe of mode 'delivery'.
   */
  private async resolveDeliveryPoolDoors(
    auth: IAuthKeyPayload,
    campaignId: string | null,
    purpose: TurfDeliveryPurpose,
    boundarySetId: string | null,
  ): Promise<DoorPoint[]> {
    if (campaignId === null) return [];
    const householdIds = await this.deliveries.getPoolHouseholdIds({
      tenant_id: auth.tenant_id,
      campaign_id: campaignId,
      purpose,
    });
    return this.turfsRepo().getHouseholdsGeo({
      tenant_id: auth.tenant_id,
      household_ids: householdIds,
      boundary_set_id: boundarySetId,
    });
  }

  /**
   * Cut the chosen universe into turfs, leaving out every door that a turf of the same campaign and
   * mode already covers. So cutting the same list twice makes turfs only for the doors that were not
   * covered the first time, and two people cutting at once share the doors instead of doubling them.
   */
  public async cutTurfs(
    auth: IAuthKeyPayload,
    input: CutTurfsType,
  ): Promise<{ created: number; unplaced: number; already_in_turf: number }> {
    // Turfs are cut FOR a campaign (§15): the one the request names, else the caller's own when they
    // are limited to one, else the office context.
    const campaignId = await this.campaignsRepo.resolveForWrite({
      tenant_id: auth.tenant_id,
      campaign_id: input.campaign_id,
    });
    const boundary = await resolveTurfBoundary(this.turfsRepo().db, {
      tenant_id: auth.tenant_id,
      campaign_id: campaignId,
    });

    const mode = input.mode ?? 'canvass';
    const deliveryPurpose = input.delivery_purpose ?? 'both';
    const doors =
      mode === 'delivery'
        ? await this.resolveDeliveryPoolDoors(auth, campaignId, deliveryPurpose, boundary.set_id)
        : await this.resolveUniverseDoors(auth, input.list_id ?? null, boundary.set_id);
    if (!doors.some((d) => d.lat != null && d.lng != null)) {
      throw new BadRequestError(this.nothingToCutMessage(mode, input.list_id != null));
    }

    const repo = this.turfsRepo();
    const travel = input.travel ?? 'walk';
    // Drive turfs store a driving sequence, so the ordering below needs each door's
    // position. Walk turfs keep the engine's street sweep untouched.
    const geoById = new Map(doors.map((d) => [d.household_id, { lat: d.lat, lng: d.lng }]));

    return repo.transaction().execute(async (trx) => {
      await this.turfHouseholds.lockDoorAssignment(trx, auth.tenant_id);
      // Read under the lock, so doors (and requests) another cut has just taken are seen as taken.
      const waiting =
        mode === 'delivery'
          ? new Set(
              await this.deliveries.getPoolHouseholdIds(
                { tenant_id: auth.tenant_id, campaign_id: campaignId, purpose: deliveryPurpose },
                trx,
              ),
            )
          : null;
      const universe = waiting ? doors.filter((d) => waiting.has(d.household_id)) : doors;
      const covered = await this.turfHouseholds.getCoveredHouseholdIds(
        {
          tenant_id: auth.tenant_id,
          campaign_id: campaignId,
          mode,
          household_ids: universe.map((d) => d.household_id),
        },
        trx,
      );
      const plan = clusterTurfs(
        universe.filter((d) => !covered.has(d.household_id)),
        input.doors_per_turf,
      );
      if (plan.turfs.length === 0) {
        throw new BadRequestError(
          covered.size > 0
            ? this.allCoveredMessage(mode, covered.size, input.list_id != null)
            : this.nothingToCutMessage(mode, input.list_id != null),
        );
      }

      // Continue turf numbering from the workspace-wide count, so two campaigns' new turfs do not
      // share a name even when the caller can see only one campaign's. Counted under the lock, so
      // two cuts at once do not hand out the same numbers either.
      let n = await repo.countInWorkspace(auth.tenant_id, trx);
      for (const cluster of plan.turfs) {
        n += 1;
        const row = {
          tenant_id: auth.tenant_id,
          campaign_id: campaignId,
          name: `Turf ${n}`,
          status: 'draft',
          mode,
          travel,
          delivery_purpose: mode === 'delivery' ? deliveryPurpose : null,
          // The pool is the universe of a delivery cut; a list never applies there.
          list_id: mode === 'delivery' ? null : (input.list_id ?? null),
          target_doors: input.doors_per_turf,
          centroid_lat: cluster.centroid_lat,
          centroid_lng: cluster.centroid_lng,
          // The map is recorded even when the doors matched no area of it. Three stored states:
          //   set + name   the turf sits inside that named area of that map.
          //   set, no name the turf was cut against that map but its doors fell outside every
          //                area of it. Distinct from having no map, and the refresh matcher
          //                depends on the distinction: doors are re-resolved against THIS map,
          //                so only doors still outside every area of it may join.
          //   neither      no map applied at all; refresh takes unassigned doors near the turf's
          //                own doors (see selectDoorsForRefresh).
          // (A name with no set also exists in old data: the map was deleted, or the turf
          // predates maps. refreshFromList handles that state explicitly.)
          boundary_set_id: boundary.set_id,
          boundary_name: cluster.boundaryName,
          notes: null,
          createdby_id: auth.user_id,
          updatedby_id: auth.user_id,
        } as OperationDataType<'turfs', 'insert'>;
        const created = await repo.add({ row }, trx);
        const turfId = created?.id != null ? String(created.id) : '';
        if (!turfId) throw new NotFoundError('We couldn’t create the turf. Try again.');
        // addDoors stores walk_order from the order it is handed: the walker's street
        // sweep as the engine produced it, or a driving sequence for a drive turf.
        let householdIds = travel === 'drive' ? this.orderClusterForDrive(cluster, geoById) : cluster.households;
        if (mode === 'delivery') {
          // Claim the pool requests behind these doors. The `WHERE turf_id IS NULL`
          // guard inside the claim is the double-booking protection — a door whose
          // requests a concurrent cut already took comes back unclaimed and is
          // dropped here rather than sent out twice.
          const claimed = await this.deliveries.claimRequestsForTurf(trx, {
            tenant_id: auth.tenant_id,
            campaign_id: campaignId,
            turf_id: turfId,
            household_ids: cluster.households,
            purpose: deliveryPurpose,
            user_id: auth.user_id,
          });
          householdIds = householdIds.filter((h) => claimed.has(h));
        }
        await this.turfHouseholds.addDoors(
          { tenant_id: auth.tenant_id, turf_id: turfId, household_ids: householdIds, user_id: auth.user_id },
          trx,
        );
      }
      return { created: plan.turfs.length, unplaced: plan.unplaced.length, already_in_turf: covered.size };
    });
  }

  private nothingToCutMessage(mode: TurfMode, fromList: boolean): string {
    if (mode === 'delivery') {
      return 'No approved requests with a located address are waiting. Approve some on the requests list first. Households marked do not contact are left out.';
    }
    return fromList
      ? 'No geocoded doors in that list yet. Turfs are cut from located households that are not marked do not contact.'
      : 'No geocoded households in the workspace yet. Turfs are cut from located households that are not marked do not contact.';
  }

  private allCoveredMessage(mode: TurfMode, count: number, fromList: boolean): string {
    const doors = count === 1 ? 'The only located door' : `All ${count.toLocaleString('en-CA')} located doors`;
    const where = mode === 'delivery' ? 'with a waiting request' : fromList ? 'in that list' : 'in the workspace';
    const verb = count === 1 ? 'is' : 'are';
    return `${doors} ${where} ${verb} already in a turf for this campaign and outing type, so there is nothing new to cut. Retire a turf to cut its doors again.`;
  }

  /**
   * A drive turf's visit order: nearest-neighbour chain from the cluster's centroid,
   * 2-opt-refined (`orderStops`). The walker's boustrophedon sweep orders doors up one
   * side of a street and back down the other — exactly wrong for a car. Doors with no
   * position keep their engine order at the end; a cluster with no centroid (nothing
   * located) is left as the engine ordered it.
   */
  private orderClusterForDrive(
    cluster: { centroid_lat: number | null; centroid_lng: number | null; households: string[] },
    geoById: Map<string, { lat: number | null; lng: number | null }>,
  ): string[] {
    if (cluster.centroid_lat == null || cluster.centroid_lng == null) return cluster.households;
    const start = { lat: cluster.centroid_lat, lng: cluster.centroid_lng };
    const located: OrderableStop[] = [];
    const unlocated: string[] = [];
    for (const id of cluster.households) {
      const geo = geoById.get(id);
      if (geo?.lat != null && geo.lng != null) located.push({ id, lat: geo.lat, lng: geo.lng });
      else unlocated.push(id);
    }
    return [...orderStops(start, located), ...unlocated];
  }

  /**
   * Re-sync a turf's doors with its smart list WITHOUT losing knock history.
   *
   * `boundary_map_missing` is true for a turf that names an area but no longer names the map it
   * came from — the map was deleted (the FK is ON DELETE SET NULL) or the turf predates boundary
   * maps. The area name can then be resolved against nothing, so adding doors would either invent
   * a placement or quietly re-scope the turf. Refresh stays useful one way: doors that left the
   * list still come off, no doors are added, and the flag lets the client say exactly that
   * instead of claiming the turf already matches the list.
   *
   * A refresh keeps an outing current; it does not cut the universe again. How many doors it may add,
   * and how far away for a turf with no area of its own, is limited by `selectDoorsForRefresh`, and
   * `left_out` says how many matching doors the limits kept out.
   */
  public async refreshFromList(auth: IAuthKeyPayload, turfId: string): Promise<TurfRefreshResult> {
    const turf = await this.turfsRepo().getTurfCore({ tenant_id: auth.tenant_id, id: turfId });
    if (!turf) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');
    refuseRetired(turf.status);
    // A delivery turf's universe is the request pool, never a list. Without this branch a
    // null list_id would read as the "Everyone" universe below and pour every located
    // household in the workspace onto a delivery outing.
    if (turf.mode === 'delivery') return this.refreshFromPool(auth, turf);
    // A null list is the "Everyone" universe — refresh re-resolves it the same
    // way the cut did (every located household), so newly geocoded doors join.
    const members = new Set(await this.resolveUniverseHouseholdIds(auth, turf.list_id));
    const current = await this.turfHouseholds.getHouseholdIds({ tenant_id: auth.tenant_id, turf_id: turfId });
    const currentSet = new Set(current);

    // Drop doors no longer in the list; their knock rows persist (history kept).
    const removed = current.filter((h) => !members.has(h));
    // Add new list members that fall in this turf's own area and that no other turf covers.
    const boundaryMapMissing = turf.boundary_name != null && turf.boundary_set_id == null;
    const inArea = boundaryMapMissing
      ? []
      : (await this.locatedDoorsInTurfArea(auth, turf, members)).filter((d) => !currentSet.has(d.household_id));

    const { added, left_out } = await this.turfsRepo()
      .transaction()
      .execute(async (trx) => {
        await this.turfHouseholds.lockDoorAssignment(trx, auth.tenant_id);
        // Again, now that a retire has to wait: one may have finished since the check above.
        refuseRetired(await this.turfsRepo().lockStatus(trx, { tenant_id: auth.tenant_id, id: turfId }));
        await this.turfHouseholds.removeDoors(
          { tenant_id: auth.tenant_id, turf_id: turfId, household_ids: removed },
          trx,
        );
        const selection = await this.doorsToAdd(trx, auth, turf, inArea);
        await this.turfHouseholds.addDoors(
          {
            tenant_id: auth.tenant_id,
            turf_id: turfId,
            household_ids: selection.household_ids,
            user_id: auth.user_id,
          },
          trx,
        );
        return { added: selection.household_ids.length, left_out: selection.leftOut };
      });

    return { added, removed: removed.length, boundary_map_missing: boundaryMapMissing, left_out };
  }

  /**
   * Which of the matching doors a refresh adds: the ones a new cut would also count as free (no turf
   * in use, of this campaign and mode, covers them), within the turf's limits.
   * Runs inside the refresh's transaction, after the lock and after the departing doors are gone.
   */
  private async doorsToAdd(
    trx: Transaction<Models>,
    auth: IAuthKeyPayload,
    turf: TurfCore,
    candidates: readonly DoorPoint[],
  ): Promise<RefreshSelection> {
    if (candidates.length === 0) return { household_ids: [], leftOut: 0 };
    const household_ids = candidates.map((d) => d.household_id);
    const assigned =
      turf.campaign_id == null
        ? await this.turfHouseholds.getAssignedHouseholdIds({ tenant_id: auth.tenant_id, household_ids }, trx)
        : await this.turfHouseholds.getCoveredHouseholdIds(
            { tenant_id: auth.tenant_id, campaign_id: turf.campaign_id, mode: turf.mode, household_ids },
            trx,
          );
    const staying = await this.turfHouseholds.getDoors({ tenant_id: auth.tenant_id, turf_id: turf.id }, trx);
    return selectDoorsForRefresh({
      candidates: candidates.filter((d) => !assigned.has(d.household_id)),
      turfDoors: staying.flatMap((d) => (d.lat != null && d.lng != null ? [{ lat: d.lat, lng: d.lng }] : [])),
      remainingCount: staying.length,
      storedCentre:
        turf.centroid_lat != null && turf.centroid_lng != null
          ? { lat: turf.centroid_lat, lng: turf.centroid_lng }
          : null,
      targetDoors: turf.target_doors,
      travel: turf.travel,
      hasArea: turf.boundary_name != null,
    });
  }

  /**
   * Re-sync a delivery turf with the request pool — the delivery sibling of `refreshFromList`,
   * reached through the same endpoint (the mode dispatch above).
   *
   * Adds: pool requests (approved, matching purpose, carried by nothing) whose located door
   * falls in this turf's own area and that no other outing is delivering to — claimed inside the transaction with
   * the same `WHERE turf_id IS NULL` guard the cut uses, so a concurrent cut and a refresh
   * cannot both take one house. Removes: doors this turf no longer carries any request for
   * (the office declined the request mid-outing and the pointer was cleared). Doors whose
   * request was DELIVERED stay — the pointer is kept on terminal rows, and the companion
   * shows the door as served rather than resurrecting it as work.
   *
   * A door the outing is still going to also takes the other request waiting there (a flyer beside its
   * sign), because a new cut leaves such a door out. A door whose request was delivered takes nothing:
   * a later request there goes out with a new cut.
   */
  private async refreshFromPool(auth: IAuthKeyPayload, turf: TurfCore): Promise<TurfRefreshResult> {
    if (turf.campaign_id == null) {
      throw new BadRequestError('This delivery turf has no campaign, so there is no request pool to read.');
    }
    const campaignId = turf.campaign_id;
    const purpose = turf.delivery_purpose ?? 'both';

    const pool = new Set(
      await this.deliveries.getPoolHouseholdIds({ tenant_id: auth.tenant_id, campaign_id: campaignId, purpose }),
    );
    const current = await this.turfHouseholds.getHouseholdIds({ tenant_id: auth.tenant_id, turf_id: turf.id });
    const currentSet = new Set(current);
    // Households this turf still carries a request for, in any status (delivered included).
    const carried = await this.deliveries.turfDeliveryStates(auth.tenant_id, turf.id);
    const removed = current.filter((h) => !carried.has(h));
    const removedSet = new Set(removed);

    // Same map rule as the list refresh: a turf whose named area's map is gone can lose
    // doors but cannot take new ones — there is no way to tell which addresses belong here.
    const boundaryMapMissing = turf.boundary_name != null && turf.boundary_set_id == null;
    const candidates = boundaryMapMissing
      ? []
      : (await this.locatedDoorsInTurfArea(auth, turf, pool)).filter((d) => !currentSet.has(d.household_id));

    // Positions for the drive ordering below, fetched before the transaction (coordinates
    // don't move): the appended doors' own geo, and the chain start — the last surviving
    // located door in the stored driving sequence, so the new stops continue the route
    // instead of restarting it from the centroid.
    const geoById = new Map(candidates.map((d) => [d.household_id, { lat: d.lat, lng: d.lng }]));
    let chainStart: { lat: number; lng: number } | null = null;
    if (turf.travel === 'drive' && candidates.length > 0) {
      const doors = await this.turfHouseholds.getDoors({ tenant_id: auth.tenant_id, turf_id: turf.id });
      for (const d of doors.toReversed()) {
        if (!removedSet.has(d.household_id) && d.lat != null && d.lng != null) {
          chainStart = { lat: d.lat, lng: d.lng };
          break;
        }
      }
    }

    let added: string[] = [];
    let leftOut = 0;
    let requestsJoined = 0;
    await this.turfsRepo()
      .transaction()
      .execute(async (trx) => {
        await this.turfHouseholds.lockDoorAssignment(trx, auth.tenant_id);
        // Again, now that a retire has to wait: one may have finished since `refreshFromList` checked.
        refuseRetired(await this.turfsRepo().lockStatus(trx, { tenant_id: auth.tenant_id, id: turf.id }));
        await this.turfHouseholds.removeDoors(
          { tenant_id: auth.tenant_id, turf_id: turf.id, household_ids: removed },
          trx,
        );
        // Read here, not taken from `carried`: a request can have been declined or delivered since.
        const stillGoing = await this.deliveries.findHouseholdsWithOpenCarried(trx, {
          tenant_id: auth.tenant_id,
          turf_id: turf.id,
        });
        // There are two kinds of request and one open request of each per house, so one joins per door.
        const joined = await this.deliveries.claimRequestsForTurf(trx, {
          tenant_id: auth.tenant_id,
          campaign_id: campaignId,
          turf_id: turf.id,
          household_ids: current.filter((h) => !removedSet.has(h) && stillGoing.has(h)),
          purpose,
          user_id: auth.user_id,
        });
        requestsJoined = joined.size;
        const selection = await this.doorsToAdd(trx, auth, turf, candidates);
        leftOut = selection.leftOut;
        const joinable = selection.household_ids;
        if (joinable.length === 0) return;
        const claimed = await this.deliveries.claimRequestsForTurf(trx, {
          tenant_id: auth.tenant_id,
          campaign_id: campaignId,
          turf_id: turf.id,
          household_ids: joinable,
          purpose,
          user_id: auth.user_id,
        });
        added = joinable.filter((h) => claimed.has(h));
        const ordered = turf.travel === 'drive' ? this.orderAppendedForDrive(added, geoById, chainStart) : added;
        await this.turfHouseholds.addDoors(
          { tenant_id: auth.tenant_id, turf_id: turf.id, household_ids: ordered, user_id: auth.user_id },
          trx,
        );
      });

    return {
      added: added.length,
      removed: removed.length,
      boundary_map_missing: boundaryMapMissing,
      left_out: leftOut,
      requests_joined: requestsJoined,
    };
  }

  /**
   * Order doors appended to a drive turf: a nearest-neighbour chain (2-opt-refined) from the
   * route's current last located stop, so `addDoors`' appended walk_order numbers continue the
   * drive. No start (first doors on the turf, or nothing located): from the appended doors'
   * own mean position. Unlocated doors keep their incoming order at the end.
   */
  private orderAppendedForDrive(
    added: string[],
    geoById: Map<string, { lat: number | null; lng: number | null }>,
    chainStart: { lat: number; lng: number } | null,
  ): string[] {
    if (added.length < 2) return added;
    const located: OrderableStop[] = [];
    const unlocated: string[] = [];
    for (const id of added) {
      const geo = geoById.get(id);
      if (geo?.lat != null && geo.lng != null) located.push({ id, lat: geo.lat, lng: geo.lng });
      else unlocated.push(id);
    }
    if (located.length < 2) return added;
    const start = chainStart ?? {
      lat: located.reduce((s, d) => s + d.lat, 0) / located.length,
      lng: located.reduce((s, d) => s + d.lng, 0) / located.length,
    };
    return [...orderStops(start, located), ...unlocated];
  }

  private async resolveUniverseDoors(
    auth: IAuthKeyPayload,
    listId: string | null,
    boundarySetId: string | null,
  ): Promise<DoorPoint[]> {
    const householdIds = await this.resolveUniverseHouseholdIds(auth, listId);
    return this.turfsRepo().getHouseholdsGeo({
      tenant_id: auth.tenant_id,
      household_ids: householdIds,
      boundary_set_id: boundarySetId,
    });
  }

  /**
   * Reuse Lists' getCurrentMembers (Wave 1C) — never re-derive membership.
   * A null list is the "Everyone" universe: every located household in the
   * workspace, no list row at all.
   */
  private async resolveUniverseHouseholdIds(auth: IAuthKeyPayload, listId: string | null): Promise<string[]> {
    if (listId == null) return this.turfsRepo().getLocatedHouseholdIds(auth.tenant_id);
    const members = await this.lists.getCurrentMembers(auth, listId);
    if (members.object === 'households') return members.ids;
    // A people list → map to their distinct households.
    return this.turfsRepo().getHouseholdIdsForPersons({ tenant_id: auth.tenant_id, person_ids: members.ids });
  }

  /**
   * List members that have a position and fall in the same area as this turf. Whether another turf
   * already holds them, and how many of them this turf may take, is decided by `doorsToAdd`.
   *
   * The comparison is made against the turf's OWN boundary map, not the campaign's current one.
   * A turf cut last month against the outgoing riding map must keep growing along that map's
   * lines; re-deriving the map here would silently start adding doors from a different set of
   * areas to a turf a volunteer is already walking.
   *
   * One comparison of the area serves every stored state, because the doors are resolved against the
   * turf's own map first:
   *
   * - set + name: a door matches when it resolves to the same named area of that map.
   * - set, no name: doors are resolved against that map, so a null area name means the door is
   *   genuinely outside every area of it — exactly the doors this turf was cut from. Without the
   *   stored set, these doors would be resolved against nothing, every candidate would read as
   *   null, and this turf would swallow doors that belong inside named areas.
   * - neither: no map applies, every door resolves to null, and any household matches. The
   *   distance limit in `selectDoorsForRefresh` is what keeps such a turf to its own streets.
   *
   * (The fourth state, a name with no set, never reaches here: `refreshFromList` skips the
   * add phase for it, because the name can no longer be resolved against anything.)
   */
  private async locatedDoorsInTurfArea(
    auth: IAuthKeyPayload,
    turf: { id: string; boundary_set_id: string | null; boundary_name: string | null },
    members: Set<string>,
  ): Promise<DoorPoint[]> {
    if (members.size === 0) return [];
    const geo = await this.turfsRepo().getHouseholdsGeo({
      tenant_id: auth.tenant_id,
      household_ids: [...members],
      boundary_set_id: turf.boundary_set_id,
    });
    // Only located doors join a turf — the same rule the cutter applies. Without this, a door
    // with no coordinates reads as boundaryName null and would slip into a no-map or
    // outside-every-area turf, putting a pinless door on a canvasser's walk map. It joins on a
    // later refresh once geocoding places it.
    const inArea = geo.filter((d) => d.lat != null && d.lng != null && d.boundaryName === turf.boundary_name);

    // Two areas of one map can share a name, and then only their codes tell them apart. A turf stores
    // the name, so its code is read from the doors it already has. With no such door left, the name decides.
    // `members` need not hold those doors: a delivery refresh is given only the requests still waiting.
    if (turf.boundary_name === null || inArea.length === 0) return inArea;
    const ownDoors = await this.turfsRepo().getHouseholdsGeo({
      tenant_id: auth.tenant_id,
      household_ids: await this.turfHouseholds.getHouseholdIds({ tenant_id: auth.tenant_id, turf_id: turf.id }),
      boundary_set_id: turf.boundary_set_id,
    });
    const ownCodes = new Set(ownDoors.filter((d) => d.boundaryName === turf.boundary_name).map((d) => d.boundaryCode));
    return ownCodes.size === 0 ? inArea : inArea.filter((d) => ownCodes.has(d.boundaryCode));
  }
}
