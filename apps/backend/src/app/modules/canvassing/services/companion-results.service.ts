import type {
  CompanionLocationPingType,
  CompanionOpAck,
  CompanionOpResultType,
  CompanionOpType,
  TurfMode,
} from '../../../../../../../libs/common/src';
import { CompanionOpResultObj } from '../../../../../../../libs/common/src';
import { BadRequestError } from '../../../errors/app-errors';
import { publicMessageOf } from '../../../lib/public-route-errors';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { Transaction } from 'kysely';
import type { CompanionContext } from '../types';
import { type CanvassingDeps, CanvassingService } from './canvassing-service.base';
import type { TurfLookupsService } from './turf-lookups.service';
import type { CompanionSideEffectsService } from './companion-side-effects.service';

const COMPANION_SOURCE = 'companion';

/** What the volunteer phone app writes: door results, location pings and the end of a shift. */
export class CompanionResultsService extends CanvassingService {
  constructor(
    deps: CanvassingDeps,
    private readonly lookups: TurfLookupsService,
    private readonly sideEffects: CompanionSideEffectsService,
  ) {
    super(deps);
  }

  /**
   * Apply a batch of Companion ops (spec §5). Each op is idempotent via the
   * companion_ops ledger — a retried op acks `duplicate` and re-applies
   * nothing — and each op commits in its own transaction so one bad op never
   * blocks the rest of an offline queue from draining.
   */
  public async postCompanionResults(
    token: string,
    sessionToken: string | null,
    ops: CompanionOpType[],
  ): Promise<{ acks: CompanionOpAck[] }> {
    const assignment = await this.lookups.resolveActiveAssignment(token);
    await this.companionAccess.requireSession(sessionToken, {
      tenant_id: assignment.tenant_id,
      volunteer_person_id: assignment.volunteer_person_id,
    });
    return this.applyCompanionOps(assignment, ops);
  }

  /** Sync results for a turf reached by session + turf id (see `getCompanionTurfBySession`). */
  public async postCompanionResultsBySession(
    sessionToken: string | null,
    turfId: string,
    ops: CompanionOpType[],
  ): Promise<{ acks: CompanionOpAck[] }> {
    return this.applyCompanionOps(await this.lookups.assignmentForSession(sessionToken, turfId), ops);
  }

  /**
   * One location broadcast from a walking Companion — POST /turf/:turfId/location.
   *
   * Also the shift's front door: the first ping of the day opens it. `{denied:true}`
   * opens the shift too (a volunteer with location off is still out walking) and only
   * flips its location_state, so the roster can say "Location off" instead of nothing.
   * No idempotency ledger — a duplicated ping is one more dot on a trail that is purged
   * at midnight.
   */
  public async postLocationPing(
    sessionToken: string | null,
    turfId: string,
    input: CompanionLocationPingType,
  ): Promise<{ ok: true }> {
    const assignment = await this.lookups.assignmentForSession(sessionToken, turfId);
    const tenant_id = assignment.tenant_id;
    const volunteerId = String(assignment.volunteer_person_id);
    const [canvasserName, campaignId] = await Promise.all([
      this.lookups.personFirstLast(tenant_id, volunteerId),
      this.lookups.resolveKnockCampaignId(tenant_id, turfId),
    ]);
    const shift = await this.shifts.ensureOpenShift({
      tenant_id,
      turf_id: turfId,
      campaign_id: campaignId,
      volunteer_person_id: volunteerId,
      canvasser_name: canvasserName,
    });
    if ('denied' in input) {
      await this.shifts.markLocationOff({ tenant_id, shift_id: shift.id });
      return { ok: true };
    }
    await this.shifts.recordPing({
      tenant_id,
      shift,
      lat: input.lat,
      lng: input.lng,
      accuracy_m: input.accuracy_m ?? null,
      recorded_at: input.recorded_at ? this.clampRecordedAt(input.recorded_at) : null,
    });
    return { ok: true };
  }

  /**
   * The volunteer tapped Finish — POST /shift/end. Closes their open shift with an honest
   * end time before the device session is revoked. Session-only: there is nothing to name,
   * so there is nothing to guess.
   */
  public async finishCompanionShift(sessionToken: string | null): Promise<{ ok: true }> {
    const session = await this.companionAccess.resolveSession(sessionToken);
    await this.shifts.finishForVolunteer({
      tenant_id: session.tenant_id,
      volunteer_person_id: session.person_id,
    });
    return { ok: true };
  }

  private async applyCompanionOps(
    assignment: CompanionContext,
    ops: CompanionOpType[],
  ): Promise<{ acks: CompanionOpAck[] }> {
    // The public route validates each op on its own and passes on only the ones that passed, so
    // a batch can arrive here empty. Both callers have already checked the link/session and the
    // turf assignment; with nothing to apply there is nothing to load and no shift to open.
    if (ops.length === 0) return { acks: [] };

    const tenant_id = assignment.tenant_id;
    const turf_id = assignment.turf_id;

    const doorIds = new Set(await this.turfHouseholds.getHouseholdIds({ tenant_id, turf_id }));
    const canvasserName = await this.lookups.personFirstLast(tenant_id, String(assignment.volunteer_person_id));
    // The turf's mode decides how the door taps apply (a delivery outing's 'yard_sign'
    // op resolves by the turf pointer and writes a knock). Resolved once per batch.
    const turfMode = (await this.turfsRepo().getTurfCore({ tenant_id, id: turf_id }))?.mode ?? 'canvass';

    // A knock batch is shift activity: it opens the shift when there is none (a volunteer
    // with location off still gets a live-board row). Ensured BEFORE the ops are applied
    // so the batch's knock timestamps land inside the shift's window — created after,
    // the first knock of the day would predate started_at by milliseconds and be credited
    // to no shift. Results recorded without signal are older still, so their times go along
    // and the shift starts at the first of them. Best-effort: a shift stamp must never fail the results.
    let shiftId: string | null = null;
    if (assignment.volunteer_person_id != null) {
      try {
        const shift = await this.shifts.ensureOpenShift({
          tenant_id,
          turf_id,
          campaign_id: await this.lookups.resolveKnockCampaignId(tenant_id, turf_id),
          volunteer_person_id: String(assignment.volunteer_person_id),
          canvasser_name: canvasserName,
          recorded_at: ops.map((op) => this.clampRecordedAt(op.recorded_at)),
        });
        shiftId = shift.id;
      } catch {
        // The op acks are the contract; the live board self-heals on the next ping.
      }
    }

    const acks: CompanionOpAck[] = [];
    for (const op of ops) {
      try {
        const ack = await this.knocks.transaction().execute(async (trx) => {
          // Idempotency ledger: a conflict means this op already applied.
          const claimed = await trx
            .insertInto('companion_ops')
            .values({ tenant_id, op_id: op.op_id, scope: 'canvass' })
            .onConflict((oc) => oc.columns(['tenant_id', 'op_id']).doNothing())
            .returning('op_id')
            .executeTakeFirst();
          if (!claimed) return this.duplicateAck(trx, tenant_id, op.op_id);

          if (!doorIds.has(String(op.payload.household_id))) {
            throw new BadRequestError('That household is not part of this turf.');
          }
          const ack = await this.applyCompanionOp(trx, {
            op,
            tenant_id,
            turf_id,
            turf_mode: turfMode,
            actor: assignment.created_by,
            canvasser_name: canvasserName,
          });
          await this.rememberOpResult(trx, tenant_id, op.op_id, ack);
          return ack;
        });
        acks.push(ack);
      } catch (err: unknown) {
        // Acks go back to an unauthenticated companion device — only the app's own
        // error family carries client-safe messages (same rule as the public routes).
        acks.push({
          op_id: op.op_id,
          status: 'rejected',
          error: publicMessageOf(err, 'Could not record this result.'),
        });
      }
    }

    // Refresh the 30-minute activity clock once real work landed.
    if (shiftId != null && acks.some((a) => a.status === 'applied')) {
      try {
        await this.shifts.touchActivity({ tenant_id, shift_id: shiftId });
      } catch {
        // Same best-effort rule as above.
      }
    }
    return { acks };
  }

  /**
   * Answer a retry of an op that already succeeded — with whatever it returned the
   * first time.
   *
   * The claim above is `ON CONFLICT DO NOTHING ... RETURNING op_id`, which returns
   * nothing at all on a conflict, so the stored result cannot come back from that same
   * statement and needs this second, tenant-scoped read. Answering a `duplicate` with no
   * payload is what used to wedge a device: the phone's `person_create` HAD been applied,
   * but the reply was lost, and the re-send told it nothing about the person it created.
   */
  private async duplicateAck(trx: Transaction<Models>, tenant_id: string, op_id: string): Promise<CompanionOpAck> {
    const prior = await trx
      .selectFrom('companion_ops')
      .select('result')
      .where('tenant_id', '=', tenant_id)
      .where('op_id', '=', op_id)
      .executeTakeFirst();
    // A row written before this column existed, or by a build that stored a different
    // shape, parses to "returned nothing" rather than throwing — the device has its own
    // recovery for that case and a 500 here would help nobody.
    const parsed = CompanionOpResultObj.safeParse(prior?.result);
    return { op_id, status: 'duplicate', ...(parsed.success ? parsed.data : {}) };
  }

  /** Persist what this op returned, in the op's own transaction, for a future retry. */
  private async rememberOpResult(
    trx: Transaction<Models>,
    tenant_id: string,
    op_id: string,
    ack: CompanionOpAck,
  ): Promise<void> {
    const result: CompanionOpResultType = {};
    if (ack.person_id != null) result.person_id = ack.person_id;
    // Kept so a lost-response retry repeats the warning instead of upgrading to clean success.
    if (ack.warning != null) result.warning = ack.warning;
    if (Object.keys(result).length === 0) return;
    await trx
      .updateTable('companion_ops')
      .set({ result: JSON.stringify(result) })
      .where('tenant_id', '=', tenant_id)
      .where('op_id', '=', op_id)
      .execute();
  }

  /** Apply one Companion op inside its transaction; returns the ack. */
  private async applyCompanionOp(
    trx: Transaction<Models>,
    input: {
      op: CompanionOpType;
      tenant_id: string;
      turf_id: string;
      turf_mode: TurfMode;
      actor: string;
      canvasser_name: string;
    },
  ): Promise<CompanionOpAck> {
    const { op, tenant_id, turf_id, turf_mode, actor, canvasser_name } = input;
    const householdId = String(op.payload.household_id);
    const knockedAt = this.clampRecordedAt(op.recorded_at);
    const via = `via Canvass Companion (${canvasser_name})`;

    const insertKnock = async (fields: {
      person_id: string | null;
      outcome: string;
      response?: string | null;
      notes?: string | null;
      issues?: string[];
      wants_volunteer?: boolean;
      wants_yard_sign?: boolean;
      set_dnc?: boolean;
      contact_phone?: string | null;
      contact_email?: string | null;
      subscribe?: boolean;
    }): Promise<void> => {
      const row = {
        tenant_id,
        turf_id,
        household_id: householdId,
        person_id: fields.person_id,
        outcome: fields.outcome,
        response: fields.response ?? null,
        notes: fields.notes ?? null,
        source: COMPANION_SOURCE,
        canvasser_name,
        client_knock_id: op.op_id,
        knocked_at: knockedAt,
        issues: fields.issues ?? [],
        wants_volunteer: fields.wants_volunteer ?? false,
        wants_yard_sign: fields.wants_yard_sign ?? false,
        set_dnc: fields.set_dnc ?? false,
        contact_phone: fields.contact_phone ?? null,
        contact_email: fields.contact_email ?? null,
        subscribe: fields.subscribe ?? false,
        createdby_id: actor,
        updatedby_id: actor,
      } as OperationDataType<'turf_knocks', 'insert'>;
      await this.knocks.insertIdempotent(row, trx);
    };

    const logActivity = async (entity: 'household' | 'person', entity_id: string, extra: Record<string, unknown>) => {
      await this.userActivity.log(
        {
          tenant_id,
          user_id: actor,
          activity: 'update',
          entity,
          entity_id,
          metadata: { source: COMPANION_SOURCE, via, turf_id, ...extra },
          performed_by: actor,
        },
        trx,
      );
    };

    switch (op.type) {
      case 'survey': {
        const p = op.payload;
        const personId = p.person_id != null ? String(p.person_id) : null;
        if (personId) await this.assertPersonInHousehold(trx, tenant_id, personId, householdId);
        await insertKnock({
          person_id: personId,
          outcome: 'conversation',
          response: p.support ?? null,
          notes: p.notes ?? null,
          issues: p.issues,
          wants_volunteer: p.wants_volunteer,
          wants_yard_sign: p.wants_yard_sign,
          set_dnc: p.set_dnc,
          contact_phone: p.contact_phone ?? null,
          contact_email: p.contact_email ?? null,
          subscribe: p.subscribe,
        });
        const warning = await this.sideEffects.applySurveySideEffects(trx, {
          tenant_id,
          turf_id,
          household_id: householdId,
          actor,
          via,
          survey: p,
          op_id: op.op_id,
          recorded_at: knockedAt,
        });
        await logActivity('household', householdId, { outcome: 'conversation', response: p.support ?? null });
        if (personId) await logActivity('person', personId, { outcome: 'conversation', response: p.support ?? null });
        return { op_id: op.op_id, status: 'applied', ...(warning ? { warning } : {}) };
      }
      case 'person_result': {
        const personId = String(op.payload.person_id);
        await this.assertPersonInHousehold(trx, tenant_id, personId, householdId);
        await insertKnock({ person_id: personId, outcome: op.payload.result, notes: op.payload.note ?? null });
        await this.sideEffects.applyPersonResultSideEffects(trx, {
          tenant_id,
          turf_id,
          person_id: personId,
          actor,
          result: op.payload.result,
          note: op.payload.note ?? null,
        });
        await logActivity('person', personId, { outcome: op.payload.result });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'door_outcome': {
        await insertKnock({ person_id: null, outcome: op.payload.outcome });
        await logActivity('household', householdId, { outcome: op.payload.outcome });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'clear_outcome': {
        await insertKnock({ person_id: null, outcome: 'cleared' });
        await logActivity('household', householdId, { outcome: 'cleared' });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'yard_sign': {
        // On a DELIVERY outing the tap is the visit itself: resolve what this turf
        // carries at the door by the pointer (purpose-blind — a 'both' outing hands
        // over the sign and the flyer in one stop) and write a knock row, because the
        // turf's progress derives from knocks and would read 0% forever without one.
        if (turf_mode === 'delivery') {
          const auth = this.lookups.companionAuth(tenant_id, actor);
          if (op.payload.delivered) {
            const result = await this.deliveries.deliverTurfCarriedRequests(trx, auth, {
              turf_id,
              household_id: householdId,
              via,
            });
            if (result === 'none') {
              throw new BadRequestError(
                'This door is no longer on your outing — the office may have cancelled its request. Nothing was recorded; check with your organizer.',
              );
            }
            if (result === 'delivered') {
              await insertKnock({ person_id: null, outcome: 'delivered' });
              await logActivity('household', householdId, { outcome: 'delivered' });
            }
          } else {
            const changed = await this.deliveries.undoTurfCarriedDelivery(trx, auth, {
              turf_id,
              household_id: householdId,
              via,
            });
            if (changed) {
              // The append-only un-count: the delivered knock stays, the cleared marker
              // says the outcome was undone — same convention as clear_outcome.
              await insertKnock({ person_id: null, outcome: 'cleared' });
              await logActivity('household', householdId, { outcome: 'cleared', yard_sign_delivered: false });
            }
          }
          return { op_id: op.op_id, status: 'applied' };
        }
        // CANVASS/GOTV: no knock row — handing over a sign is not a report of a visit,
        // and counting it as one would inflate the turf's door numbers.
        const campaignId = await this.lookups.resolveKnockCampaignId(tenant_id, turf_id, trx);
        if (!campaignId) throw new BadRequestError('This turf has no campaign to record a sign against.');
        const auth = this.lookups.companionAuth(tenant_id, actor);
        let changed: boolean;
        if (op.payload.delivered) {
          const result = await this.deliveries.deliverHouseholdSign(trx, auth, {
            household_id: householdId,
            campaign_id: campaignId,
            person_id: null,
            via,
          });
          // Another campaign holds this household's open request, so the handover was recorded
          // NOWHERE. An 'applied' ack here painted "delivered" on the volunteer's phone all
          // shift while a driver stayed routed to the house (REVIEW6 T2-15) — reject instead,
          // which the device routes to its held-results list with this message.
          if (result === 'other_campaign') {
            throw new BadRequestError(
              "Another campaign is handling this household's sign request, so this handover was not recorded. Tell your organizer.",
            );
          }
          changed = result === 'delivered';
        } else {
          changed = await this.deliveries.undoHouseholdSignDelivery(trx, auth, {
            household_id: householdId,
            campaign_id: campaignId,
            via,
          });
        }
        // Nothing changed means it was already in that state — a retried op, or a second
        // canvasser at the same door. Still 'applied': the world matches what was asked.
        if (changed) await logActivity('household', householdId, { yard_sign_delivered: op.payload.delivered });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'delivery_result': {
        // "Couldn't deliver" — only a delivery outing's door has this button, and only
        // there does the tap mean anything: elsewhere there is no carried request to
        // annotate, and accepting it would record a visit vocabulary the mode never shows.
        if (turf_mode !== 'delivery') {
          throw new BadRequestError('This result belongs to a delivery outing.');
        }
        const auth = this.lookups.companionAuth(tenant_id, actor);
        await this.deliveries.markTurfCarriedUndeliverable(trx, auth, {
          turf_id,
          household_id: householdId,
          reason: op.payload.reason,
        });
        // The knock is written even when the request vanished mid-shift (declined at the
        // office): the volunteer DID try this door, and the attempt is true either way.
        await insertKnock({ person_id: null, outcome: 'undeliverable', notes: op.payload.reason });
        await logActivity('household', householdId, { outcome: 'undeliverable', reason: op.payload.reason });
        return { op_id: op.op_id, status: 'applied' };
      }
      case 'person_create': {
        const name = op.payload.name.trim();
        const lastSpace = name.lastIndexOf(' ');
        const first = lastSpace > 0 ? name.slice(0, lastSpace) : name;
        const last = lastSpace > 0 ? name.slice(lastSpace + 1) : null;
        const created = await trx
          .insertInto('persons')
          .values({
            tenant_id,
            household_id: householdId,
            first_name: first,
            last_name: last,
            createdby_id: actor,
            updatedby_id: actor,
          } as OperationDataType<'persons', 'insert'>)
          .returning('id')
          .executeTakeFirst();
        const personId = String(created?.id ?? '');
        if (!personId) throw new BadRequestError('Could not add this person.');
        await this.attachTagInTrx(trx, tenant_id, personId, 'Added at door', actor);
        await logActivity('person', personId, { created_at_door: true });
        return { op_id: op.op_id, status: 'applied', person_id: personId };
      }
      default: {
        const _exhaustive: never = op;
        return _exhaustive;
      }
    }
  }

  /** A person op must target a resident of that door — a token can't reach further. */
  private async assertPersonInHousehold(
    trx: Transaction<Models>,
    tenant_id: string,
    person_id: string,
    household_id: string,
  ): Promise<void> {
    const person = await trx
      .selectFrom('persons')
      .select(['id'])
      .where('tenant_id', '=', tenant_id)
      .where('id', '=', person_id)
      .where('household_id', '=', household_id)
      .executeTakeFirst();
    if (!person) throw new BadRequestError('That person is not at this door.');
  }

  /**
   * Attach a tag by name inside the op's transaction (find-or-create + map).
   * PersonsService.attachTag exists but manages its own connections/workflow
   * triggers outside a transaction — this is the minimal transactional core.
   */
  private async attachTagInTrx(
    trx: Transaction<Models>,
    tenant_id: string,
    person_id: string,
    name: string,
    actor: string,
  ): Promise<void> {
    await trx
      .insertInto('tags')
      .values({
        tenant_id,
        name,
        color: '#818789',
        type: 'tag',
        createdby_id: actor,
        updatedby_id: actor,
      } as OperationDataType<'tags', 'insert'>)
      .onConflict((oc) => oc.doNothing())
      .execute();
    const tag = await trx
      .selectFrom('tags')
      .select(['id'])
      .where('tenant_id', '=', tenant_id)
      .where('name', '=', name)
      .executeTakeFirst();
    if (!tag) return;
    await trx
      .insertInto('map_peoples_tags')
      .values({
        tenant_id,
        person_id,
        tag_id: String(tag.id),
        createdby_id: actor,
        updatedby_id: actor,
      } as OperationDataType<'map_peoples_tags', 'insert'>)
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  /** On-device timestamps keep their true door time, but never land in the future. */
  private clampRecordedAt(recordedAt: string | null | undefined): Date {
    const now = new Date();
    if (!recordedAt) return now;
    const parsed = new Date(recordedAt);
    if (Number.isNaN(parsed.getTime()) || parsed > now) return now;
    return parsed;
  }
}
