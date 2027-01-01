import { sql } from 'kysely';

import type {
  CompanionClaimSegmentType,
  CompanionDoorOutcome,
  CompanionHousehold,
  CompanionPerson,
  CompanionPersonResult,
  CompanionSegmentClaim,
  CompanionSurveyPrefill,
  CompanionTurfChoice,
  CompanionTurfChoices,
  CompanionTurfPayload,
  CompanionYardSign,
  SupportLevel,
  TurfMode,
  VotingStatus,
} from '../../../../../../../libs/common/src';
import {
  RECENT_KNOCK_WINDOW_DAYS,
  SUPPORT_LEVELS,
  VOTING_STATUSES,
  isKnockResponse,
} from '../../../../../../../libs/common/src';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../../errors/app-errors';
import { volunteerMayRoam } from '../../../lib/canvass-roam-policy';
import { volunteerAppIsOn } from '../../../lib/plan-gate';
import { chunk } from '../../../lib/chunk';
import { endedCampaignIds } from '../../../lib/volunteer-link-policy';
import { resolveTurfBoundary } from '../lib/turf-boundary';
import { assignmentExpired, generateTurfToken } from '../repositories/turf-assignments.repo';
import type { LastDoorKnock } from '../repositories/turf-knocks.repo';
import type { TurfRow } from '../repositories/turfs.repo';
import type { CompanionContext } from '../types';
import { type CanvassingDeps, CanvassingService } from './canvassing-service.base';
import type { TurfLookupsService } from './turf-lookups.service';

/**
 * `support_level` / `voting_status` are plain text columns, so a row written before a
 * vocabulary changed (or by an import) can hold a value the union no longer names. Narrow
 * rather than cast: an unrecognized value reads as "unknown" at the door, which is true.
 */
function isSupportLevel(v: unknown): v is SupportLevel {
  return typeof v === 'string' && (SUPPORT_LEVELS as readonly string[]).includes(v);
}

function isVotingStatus(v: unknown): v is VotingStatus {
  return typeof v === 'string' && (VOTING_STATUSES as readonly string[]).includes(v);
}

/** Door-level outcomes the Companion can render and re-record. */
const COMPANION_DOOR_OUTCOMES: readonly CompanionDoorOutcome[] = ['no_answer', 'inaccessible', 'refused', 'moved'];

/** Person-level no-conversation codes, in the same order the survey screen offers them. */
const COMPANION_PERSON_RESULTS: readonly CompanionPersonResult[] = [
  'not_home',
  'moved',
  'refused',
  'deceased',
  'data_error',
];

function isCompanionDoorOutcome(v: string): v is CompanionDoorOutcome {
  return (COMPANION_DOOR_OUTCOMES as readonly string[]).includes(v);
}

/**
 * True for a result that volunteers record for a resident and never for a door. Stored without a
 * person, it belonged to somebody whose record was deleted since.
 */
function isResidentOnlyResult(v: string): boolean {
  return personResultOf(v) !== null && !isCompanionDoorOutcome(v);
}

/**
 * The stored knock outcome as a person card reads it, or null.
 *
 * Null covers `cleared` and anything a future vocabulary adds: an outcome this build does
 * not understand shows as no result rather than as a wrong one.
 */
function personResultOf(outcome: string): CompanionPersonResult | null {
  return COMPANION_PERSON_RESULTS.find((r) => r === outcome) ?? null;
}

/** Whether `a` was recorded after `b`. Two results can carry the same time; the higher id is later. */
function recordedAfter(a: { knocked_at: Date; id: string }, b: { knocked_at: Date; id: string }): boolean {
  const diff = a.knocked_at.getTime() - b.knocked_at.getTime();
  return diff === 0 ? BigInt(a.id) > BigInt(b.id) : diff > 0;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * How long a street claim stands before it stops being believed.
 *
 * Long enough to cover a canvass shift without a volunteer having to re-claim the street
 * they are visibly standing on; short enough that a phone locked at the end of the
 * afternoon is not still telling Sunday's group that Scott Blvd is taken. Nobody is ever
 * blocked by a stale claim — the cost of getting this wrong is only a misleading label.
 */
const SEGMENT_CLAIM_TTL_MS = 6 * 60 * 60 * 1000;

function refuseRetired(status: string | null): void {
  if (status === 'retired') throw new BadRequestError('That turf has been retired.');
}

/** What the volunteer phone app reads: a turf's doors, street claims, and the turfs a volunteer can take. */
export class CompanionTurfService extends CanvassingService {
  constructor(
    deps: CanvassingDeps,
    private readonly lookups: TurfLookupsService,
  ) {
    super(deps);
  }

  // -------------------------------------------------- Companion (public) ----

  /**
   * Resolve a Companion token + verified device session to the full spec-§3
   * turf payload. Payload minimization is deliberate: names, walk data, and
   * prior door RESULTS only — never emails, phones, donation history, or notes.
   */
  public async getCompanionTurf(token: string, sessionToken: string | null): Promise<CompanionTurfPayload> {
    const assignment = await this.lookups.resolveActiveAssignment(token);
    await this.companionAccess.requireSession(sessionToken, {
      tenant_id: assignment.tenant_id,
      volunteer_person_id: assignment.volunteer_person_id,
    });
    await this.assertAppIsOn(assignment.tenant_id);
    return this.companionTurfPayload(assignment);
  }

  /**
   * The same payload, reached by device session + turf id instead of a capability link.
   *
   * This is what lets a volunteer switch turfs. Turf tokens are hashed, so the ones they
   * already hold can never be listed back to them — handing out links is a one-way door.
   * Session-first sidesteps that: the session proves who they are, and an active
   * assignment on the turf proves they belong on it.
   */
  public async getCompanionTurfBySession(sessionToken: string | null, turfId: string): Promise<CompanionTurfPayload> {
    const assignment = await this.lookups.assignmentForSession(sessionToken, turfId);
    await this.assertAppIsOn(assignment.tenant_id);
    return this.companionTurfPayload(assignment);
  }

  /**
   * Refuses to hand out doors without the Campaign add-on. FORBIDDEN sends the phone back to its gate,
   * which then says that the link no longer works. Uploading results does not check this.
   */
  private async assertAppIsOn(tenant_id: string): Promise<void> {
    if (!(await volunteerAppIsOn(tenant_id)))
      throw new ForbiddenError('This workspace has turned off its volunteer app.');
  }

  private async companionTurfPayload(assignment: CompanionContext): Promise<CompanionTurfPayload> {
    const tenant_id = assignment.tenant_id;
    const turf_id = assignment.turf_id;
    const volunteerPersonId = String(assignment.volunteer_person_id);

    const turf = await this.turfsRepo().getTurfCore({ tenant_id, id: turf_id });
    if (!turf) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');

    const [doorRows, state, campaign, canvasserName, volunteerId, claims] = await Promise.all([
      this.turfHouseholds.getDoors({ tenant_id, turf_id }),
      this.knocks.getCompanionState({ tenant_id, turf_id }),
      this.lookups.companionCampaign(tenant_id, String(turf.campaign_id ?? '')),
      this.lookups.personFirstLast(tenant_id, volunteerPersonId),
      this.companionAccess.volunteerIdOf({ tenant_id, person_id: volunteerPersonId }),
      this.segmentClaims.activeForTurf({ tenant_id, turf_id }),
    ]);

    const campaignId = String(turf.campaign_id ?? '');
    const householdIds = doorRows.map((d) => d.household_id);
    const people = await this.lookups.peopleByHousehold(tenant_id, householdIds);
    const personIds = [...people.values()].flat().map((p) => p.id);
    // Prior ID and open sign requests are what turn a list of addresses into a walk list:
    // they say which door is worth the next ten minutes. Both are read AFTER the residents
    // because both are keyed off them.
    const [priorFacts, yardSigns, lastKnocks, deliveryStates, deliveredByVolunteer] = await Promise.all([
      this.priorFactsByPerson(tenant_id, campaignId, personIds),
      this.yardSignsByHousehold(tenant_id, campaignId, householdIds, volunteerPersonId),
      // "Somebody was already here" is the one thing a walk list cannot tell a volunteer
      // from its own turf alone, and it is what stops a door being knocked twice in a week.
      campaignId === ''
        ? Promise.resolve(new Map<string, LastDoorKnock>())
        : this.knocks.getLastKnockByHousehold({
            tenant_id,
            campaign_id: campaignId,
            household_ids: householdIds,
            since: new Date(Date.now() - RECENT_KNOCK_WINDOW_DAYS * MS_PER_DAY),
          }),
      // What THIS outing carries at each door — the delivery list's row state.
      turf.mode === 'delivery'
        ? this.deliveries.turfDeliveryStates(tenant_id, turf_id)
        : Promise.resolve(new Map<string, 'pending' | 'delivered' | 'undeliverable'>()),
      turf.mode === 'delivery'
        ? this.deliveries.householdsDeliveredBy({ tenant_id, turf_id, person_id: volunteerPersonId })
        : Promise.resolve(new Set<string>()),
    ]);

    // Index the latest knock per (household, person), and the latest survey of each whole household.
    const doorState = new Map<string, (typeof state)[number]>();
    const householdSurvey = new Map<string, (typeof state)[number]>();
    const personState = new Map<string, (typeof state)[number]>();
    for (const s of state) {
      if (s.person_id != null) {
        personState.set(`${s.household_id}:${s.person_id}`, s);
        continue;
      }
      if (s.outcome === 'conversation') householdSurvey.set(s.household_id, s);
      const other = doorState.get(s.household_id);
      if (other == null || recordedAfter(s, other)) doorState.set(s.household_id, s);
    }

    const households: CompanionHousehold[] = doorRows.map((d, i) => {
      const residents = people.get(d.household_id) ?? [];
      const ds = doorState.get(d.household_id);
      // A resident who talked after the door outcome was recorded replaces it, as in the CRM.
      const talkedSince =
        ds != null &&
        residents.some((p) => {
          const ps = personState.get(`${d.household_id}:${p.id}`);
          return ps != null && ps.outcome === 'conversation' && recordedAfter(ps, ds);
        });
      const surveyed = householdSurvey.get(d.household_id);
      let doorOutcome = ds != null && !talkedSince && isCompanionDoorOutcome(ds.outcome) ? ds.outcome : null;
      // Turf progress counts the visit to a resident deleted since. When nothing else is known about the
      // door, the phone shows it as tried too.
      const nothingElseRecorded = !surveyed && residents.every((p) => !personState.has(`${d.household_id}:${p.id}`));
      if (ds != null && isResidentOnlyResult(ds.outcome) && nothingElseRecorded) doorOutcome = 'no_answer';
      // A "do not contact" tick after a later result for the door is applied as a new refusal, so the phone
      // must not send the old one again: staff may have removed the mark. The mark itself is in `dnc`.
      const hhSurvey = surveyed ? { ...this.toPrefill(surveyed), set_dnc: surveyed.set_dnc && surveyed === ds } : null;
      const lastKnock = lastKnocks.get(d.household_id);
      return {
        id: d.household_id,
        walk_order: d.walk_order ?? i + 1,
        address: this.lookups.formatAddress(d),
        // Kept separate so the companion can group doors by street; `address` stays the
        // one thing the UI renders.
        street: d.street1,
        street_num: d.street_num,
        apt: d.apt,
        lat: d.lat,
        lng: d.lng,
        // On a delivery outing the residents' own marks do not count: this door asked for the delivery.
        dnc: d.do_not_contact || (turf.mode !== 'delivery' && residents.length > 0 && residents.every((p) => p.dnc)),
        yard_sign: yardSigns.get(d.household_id) ?? null,
        ...(turf.mode === 'delivery'
          ? {
              delivery_status: deliveryStates.get(d.household_id) ?? null,
              delivered_by_you: deliveredByVolunteer.has(d.household_id),
            }
          : {}),
        door_outcome: doorOutcome,
        hh_survey: hhSurvey,
        door_recorded_at: ds ? ds.knocked_at.toISOString() : null,
        last_knock: lastKnock
          ? {
              canvasser_name: lastKnock.canvasser_name,
              conversation: lastKnock.conversation,
              at: lastKnock.knocked_at.toISOString(),
            }
          : null,
        people: residents.map((p): CompanionPerson => {
          const ps = personState.get(`${d.household_id}:${p.id}`);
          const prior = priorFacts.get(p.id);
          const result = ps == null ? null : ps.outcome === 'conversation' ? 'canvassed' : personResultOf(ps.outcome);
          return {
            id: p.id,
            name: p.name,
            last_name: p.last_name,
            dnc: p.dnc,
            support: prior?.support ?? null,
            voting_status: prior?.voting_status ?? null,
            deceased: p.deceased,
            senior: p.senior,
            has_email: p.has_email,
            result,
            survey: ps && ps.outcome === 'conversation' ? this.toPrefill(ps) : null,
            recorded_at: ps ? ps.knocked_at.toISOString() : null,
          };
        }),
      };
    });

    return {
      campaign_name: campaign.name,
      turf_id,
      turf_name: String(turf.name),
      mode: turf.mode,
      travel: turf.travel,
      canvasser_name: canvasserName,
      ...(volunteerId == null ? {} : { volunteer_id: volunteerId }),
      // The door script follows the turf's mode (GOTV/delivery fall back to the canvass one).
      script: this.scriptForMode(turf.mode, campaign),
      issues: campaign.issues,
      expires_at: assignment.expires_at ? assignment.expires_at.toISOString() : null,
      households,
      segment_claims: claims.map((c): CompanionSegmentClaim => ({
        street_key: c.street_key,
        street: c.street_label,
        canvasser_name: c.canvasser_name,
        claimed_at: c.claimed_at.toISOString(),
        mine: c.assignment_id === assignment.id,
      })),
    };
  }

  /**
   * "I'm taking Scott Blvd" — or, with a null key, "I'm back on the whole turf".
   *
   * Advisory throughout: this writes a note for the rest of the group and changes nothing
   * about what anyone may knock. It cannot fail in a way worth interrupting a volunteer
   * over, which is why the client fires it and forgets it — the worst outcome is that the
   * group's picture of who is where is briefly stale, exactly as it was before any of this
   * existed.
   *
   * A claim outlives neither the shift nor the assignment: `SEGMENT_CLAIM_TTL_MS` is what
   * stops a phone going into a pocket at 4pm from telling tomorrow's group that a street
   * is taken.
   */
  public async claimSegment(
    sessionToken: string | null,
    turfId: string,
    input: CompanionClaimSegmentType,
  ): Promise<{ ok: true }> {
    const assignment = await this.lookups.assignmentForSession(sessionToken, turfId);
    const tenant_id = assignment.tenant_id;
    const key = input.street_key?.trim() ?? null;

    if (!key) {
      await this.segmentClaims.release({ tenant_id, turf_id: turfId, assignment_id: assignment.id });
      return { ok: true };
    }

    await this.segmentClaims.claim({
      tenant_id,
      turf_id: turfId,
      assignment_id: assignment.id,
      volunteer_person_id: String(assignment.volunteer_person_id),
      street_key: key,
      // Falling back to the key keeps the row readable even if a client ever sends only
      // the key; the label is only ever display text.
      street_label: input.street?.trim() || key,
      canvasser_name: await this.lookups.personFirstLast(tenant_id, String(assignment.volunteer_person_id)),
      expires_at: new Date(Date.now() + SEGMENT_CLAIM_TTL_MS),
    });
    return { ok: true };
  }

  /**
   * What this volunteer can walk: the turfs they are on, plus — only when they may
   * roam — the unclaimed rest of their campaign.
   *
   * Occupied turfs are NOT filtered out of `available`. Joining a turf someone is
   * already on is the group-canvassing case, so each carries its canvasser count and
   * the volunteer decides.
   */
  public async getMyTurfs(sessionToken: string | null): Promise<CompanionTurfChoices> {
    const session = await this.companionAccess.resolveSession(sessionToken);
    const tenant_id = session.tenant_id;
    await this.assertAppIsOn(tenant_id);

    const [assigned, placedInArchived, rows, progress, canvassers, mayRoam, campaigns, boundary, ended] =
      await Promise.all([
        this.assignments.activeTurfsForVolunteer({ tenant_id, volunteer_person_id: session.person_id }),
        this.assignments.placedInArchivedCampaign({ tenant_id, volunteer_person_id: session.person_id }),
        this.turfsRepo().getTurfs(tenant_id),
        this.knocks.getProgressByTenant(tenant_id),
        this.assignments.canvassersByTurf({ tenant_id }),
        volunteerMayRoam(this.knocks.db, { tenant_id, can_roam: session.can_roam }),
        this.campaignsRepo.getSwitcherList({ tenant_id }),
        // The picker can span campaigns, so there is no single campaign to read the word from. The
        // workspace's office context supplies it, which is the same default every other unscoped
        // campaign read takes.
        resolveTurfBoundary(this.knocks.db, { tenant_id, campaign_id: null }),
        endedCampaignIds(this.knocks.db, tenant_id),
      ]);

    // An expired assignment opens nothing, so its turf is offered again instead of listed as theirs.
    // It still counts for the campaigns they may reach: leaving it out would open the others to them.
    const mineSet = new Set(assigned.filter((a) => !a.expired).map((a) => a.turf_id));
    const mineIds = assigned.map((a) => a.turf_id);
    const myCampaigns = this.roamableCampaigns({ campaigns, mineIds, placedInArchived, session, turfs: rows });
    const campaignNames = new Map(campaigns.map((c) => [String(c.id), c.name]));

    const toChoice = (r: (typeof rows)[number]): CompanionTurfChoice => {
      const p = progress.get(r.id);
      return {
        turf_id: r.id,
        name: r.name,
        boundary_name: r.boundary_name,
        doors: r.door_count,
        attempted: p?.attempted ?? 0,
        canvassers: (canvassers.get(r.id) ?? []).length,
        centroid_lat: r.centroid_lat,
        centroid_lng: r.centroid_lng,
        campaign_name: campaignNames.get(String(r.campaign_id ?? '')) ?? null,
        mode: r.mode,
      };
    };

    return {
      may_roam: mayRoam,
      volunteer_id: session.volunteer_id,
      mine: rows.filter((r) => mineSet.has(r.id)).map(toChoice),
      available: mayRoam
        ? rows
            .filter((r) => !mineSet.has(r.id) && r.status !== 'retired')
            .filter((r) => myCampaigns.has(String(r.campaign_id ?? '')) && !ended.has(String(r.campaign_id ?? '')))
            .map(toChoice)
        : [],
      boundary_label: boundary.label,
      boundary_label_plural: boundary.label_plural,
    };
  }

  /**
   * Which campaigns a roaming volunteer may reach.
   *
   * Placed volunteers stay inside the campaigns they already work in — roaming widens
   * reach, it does not cross campaigns. A volunteer with no assignment yet is the case
   * roaming exists FOR: approval is the trust decision, so they bootstrap from the
   * campaign their join code named, or from every active campaign in the workspace when
   * they came in some other way. Archived campaigns are read-only history: they are never
   * a bootstrap, and `mineIds` already leaves out the volunteer's turfs in one.
   *
   * Archiving a campaign ends the access of its volunteers (owner's decision, 2026-12-24): those who
   * joined through its link, and those whose only places are on its turfs. The archive must not open the
   * other campaigns to them, so they wait for an organizer to put them on a turf or to give them the join
   * link of an active campaign.
   *
   * Both the picker and self-claim read this, so a listed turf is always claimable.
   */
  private roamableCampaigns(input: {
    campaigns: readonly { id: unknown; status: string }[];
    mineIds: readonly string[];
    placedInArchived: boolean;
    session: { join_campaign_id: string | null; joined_for_event?: boolean; join_link_gone?: boolean };
    turfs: readonly TurfRow[];
  }): Set<string> {
    const mineSet = new Set(input.mineIds);
    const placed = input.turfs.filter((r) => mineSet.has(r.id)).map((r) => String(r.campaign_id ?? ''));
    if (placed.length > 0) return new Set(placed);
    // Signed up at an event's door: approved for that guest list, not for turfs staff never gave them.
    // The same when their link was deleted (with its event): what it allowed can no longer be read.
    if (input.session.joined_for_event || input.session.join_link_gone) return new Set();

    const active = new Set(input.campaigns.filter((c) => c.status !== 'archived').map((c) => String(c.id)));
    const fromJoinCode = input.session.join_campaign_id;
    if (fromJoinCode) return new Set(active.has(fromJoinCode) ? [fromJoinCode] : []);
    return input.placedInArchived ? new Set() : active;
  }

  /**
   * Self-claim a turf. Mints this volunteer's own assignment exactly as an organizer
   * would, so everything downstream is identical to being placed by hand.
   *
   * Refused when the volunteer may not roam — enforced here, not merely hidden in the
   * picker, because the endpoint is reachable directly. Refused too once the campaign's
   * last day is over; an organizer can still assign the turf.
   */
  public async claimTurf(sessionToken: string | null, turfId: string): Promise<{ turf_id: string }> {
    const session = await this.companionAccess.resolveSession(sessionToken);
    const tenant_id = session.tenant_id;
    await this.assertAppIsOn(tenant_id);

    const existing = await this.assignments.findActiveForVolunteer({
      tenant_id,
      turf_id: turfId,
      volunteer_person_id: session.person_id,
    });
    // Already on it — return success rather than an error. Two taps on a slow
    // connection should not read as a failure. An expired assignment opens nothing, so that one
    // goes through every check below like a first claim and is replaced.
    if (existing && !assignmentExpired(existing)) return { turf_id: turfId };

    if (!(await volunteerMayRoam(this.knocks.db, { tenant_id, can_roam: session.can_roam }))) {
      throw new ForbiddenError('Your organizer assigns turfs for this campaign.');
    }

    const turf = await this.turfsRepo().getTurfCore({ tenant_id, id: turfId });
    if (!turf) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');
    refuseRetired(turf.status);

    // Same campaign guard as the picker, so a guessed turf id cannot reach further
    // than the list would have offered.
    const [assigned, placedInArchived, all, campaigns] = await Promise.all([
      this.assignments.activeTurfsForVolunteer({ tenant_id, volunteer_person_id: session.person_id }),
      this.assignments.placedInArchivedCampaign({ tenant_id, volunteer_person_id: session.person_id }),
      this.turfsRepo().getTurfs(tenant_id),
      this.campaignsRepo.getSwitcherList({ tenant_id }),
    ]);
    const mineIds = assigned.map((a) => a.turf_id);
    const myCampaigns = this.roamableCampaigns({ campaigns, mineIds, placedInArchived, session, turfs: all });
    if (!myCampaigns.has(String(turf.campaign_id ?? ''))) {
      throw new ForbiddenError('That turf belongs to another campaign.');
    }
    if ((await endedCampaignIds(this.knocks.db, tenant_id)).has(String(turf.campaign_id ?? ''))) {
      throw new BadRequestError('This campaign has ended. Ask your organizer if there is still work to do.');
    }

    // A volunteer has no CRM account, so the responsible actor is the staff member who
    // cut the turf — the same honest-attribution rule synced knocks follow (§22.7).
    // Metadata records who actually did it and through what.
    const actor = turf.createdby_id;
    const token = generateTurfToken();
    const expiresAt = await this.lookups.assignmentExpiry(tenant_id, String(turf.campaign_id ?? ''));
    await this.assignments.transaction().execute(async (trx) => {
      // It may have been retired since the check above; from here on a retirement waits for this.
      refuseRetired(await this.turfsRepo().lockStatus(trx, { tenant_id, id: turfId }));
      if (existing) {
        await this.assignments.revokeForVolunteer(
          { tenant_id, turf_id: turfId, volunteer_person_id: session.person_id, user_id: actor },
          trx,
        );
      }
      await this.assignments.create(
        {
          tenant_id,
          turf_id: turfId,
          team_id: null,
          token,
          user_id: actor,
          volunteer_person_id: session.person_id,
          expires_at: expiresAt,
        },
        trx,
      );
      await this.turfsRepo().update(
        { tenant_id, id: turfId, row: { status: 'active', updatedby_id: actor, updated_at: new Date() } },
        trx,
      );
    });

    const volunteerName = await this.lookups.personFirstLast(tenant_id, session.person_id);
    await this.userActivity.log({
      tenant_id,
      user_id: actor,
      activity: 'assign',
      entity: 'turf',
      entity_id: turfId,
      metadata: {
        action: 'turf_self_claimed',
        volunteer_person_id: session.person_id,
        message: `${volunteerName} started on this turf`,
        via: 'Canvass Companion',
      },
    });

    return { turf_id: turfId };
  }

  /** The door script for one turf mode; an unset per-mode script falls back to the canvass one. */
  private scriptForMode(
    mode: TurfMode,
    campaign: { script: string; gotv_script: string; delivery_script: string },
  ): string {
    if (mode === 'gotv') return campaign.gotv_script || campaign.script;
    if (mode === 'delivery') return campaign.delivery_script || campaign.script;
    return campaign.script;
  }

  /**
   * Support + turnout as the CRM already knows them, for the people at these doors.
   *
   * Read from `campaign_person_facts` in the TURF's campaign, so a writ-period walk shows
   * the election's read on a voter rather than the office's. Empty map when the turf has
   * no campaign — an unknown context must show "unknown", never another campaign's answer.
   */
  private async priorFactsByPerson(
    tenant_id: string,
    campaign_id: string,
    person_ids: string[],
  ): Promise<Map<string, { support: SupportLevel | null; voting_status: VotingStatus | null }>> {
    const map = new Map<string, { support: SupportLevel | null; voting_status: VotingStatus | null }>();
    if (!campaign_id) return map;
    // Chunked for the same oversized-turf reason as peopleByHousehold.
    for (const ids of chunk(person_ids)) {
      const rows = await this.knocks.db
        .selectFrom('campaign_person_facts')
        .select(['person_id', 'support_level', 'voting_status'])
        .where('tenant_id', '=', tenant_id)
        .where('campaign_id', '=', campaign_id)
        .where('person_id', 'in', ids)
        .execute();
      for (const r of rows) {
        map.set(String(r.person_id), {
          support: isSupportLevel(r.support_level) ? r.support_level : null,
          voting_status: isVotingStatus(r.voting_status) ? r.voting_status : null,
        });
      }
    }
    return map;
  }

  /**
   * Which of these doors already has a yard sign coming.
   *
   * "Open" is the same pair of statuses the Deliveries intake guard uses (`new` |
   * `approved`) — a delivered sign is a sign already in the ground, and the walk list marks
   * that differently from one still owed. Campaign-scoped for the same reason as the facts
   * above: a request raised for the office is not a promise the election campaign made.
   */
  private async yardSignsByHousehold(
    tenant_id: string,
    campaign_id: string,
    household_ids: string[],
    volunteer_person_id: string,
  ): Promise<Map<string, CompanionYardSign>> {
    const signs = new Map<string, CompanionYardSign>();
    if (!campaign_id) return signs;
    // Chunked for the same oversized-turf reason as peopleByHousehold; chunks never share a
    // household. The last row of a household wins the map slot, so its open request is read last:
    // a sign still owed must show even when a delivered request was changed after it. Without an
    // open request it is the one delivered last, which is the one that an undo is about.
    for (const ids of chunk(household_ids)) {
      const rows = await this.knocks.db
        .selectFrom('delivery_requests')
        .select(['household_id', 'status', 'created_at', 'delivered_by_person_id'])
        .where('tenant_id', '=', tenant_id)
        .where('campaign_id', '=', campaign_id)
        // Yard signs only: a flyer request must not render as a sign owed at the door.
        .where('purpose', '=', 'yard_sign')
        .where('household_id', 'in', ids)
        // 'delivered' travels too: a door that already has its sign has to say so, or a
        // canvasser reads an open request off the screen and hands out a second one.
        .where('status', 'in', ['new', 'approved', 'delivered'])
        .orderBy(sql<boolean>`status IN ('new', 'approved')`, 'asc')
        .orderBy(({ fn }) => fn.coalesce('delivered_at', 'updated_at'), 'asc')
        .orderBy('id', 'asc')
        .execute();
      for (const r of rows) {
        const delivered = String(r.status) === 'delivered';
        signs.set(String(r.household_id), {
          status: delivered ? 'delivered' : 'requested',
          requested_at: r.created_at ? new Date(String(r.created_at)).toISOString() : null,
          ...(delivered ? { delivered_by_you: String(r.delivered_by_person_id) === volunteer_person_id } : {}),
        });
      }
    }
    return signs;
  }

  private toPrefill(s: {
    response: string | null;
    issues: string[];
    wants_volunteer: boolean;
    wants_yard_sign: boolean;
    set_dnc: boolean;
    subscribe: boolean;
  }): CompanionSurveyPrefill {
    return {
      support: isKnockResponse(s.response) ? s.response : null,
      issues: s.issues,
      wants_volunteer: s.wants_volunteer,
      wants_yard_sign: s.wants_yard_sign,
      set_dnc: s.set_dnc,
      subscribe: s.subscribe,
    };
  }
}
