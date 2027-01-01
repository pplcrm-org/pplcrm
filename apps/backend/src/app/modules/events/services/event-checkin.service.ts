import type { Transaction } from 'kysely';

import {
  checkinLateSyncEndsAt,
  checkinLinkEndsAt,
  normalizeE164,
  type CheckinGuestStatus,
  type CheckinOpAck,
  type CheckinOpResultType,
  type CheckinOpType,
  type CheckinPayload,
  type CheckinRefusal,
  type CheckinWalkInType,
} from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { isAppErrorLike } from '../../../errors/to-trpc-errors';
import { emitDomainEvent, type DomainEvent } from '../../../lib/domain-events';
import { insertPersonWithPublicId } from '../../../lib/person-public-id';
import { httpStatusOf, publicMessageOf } from '../../../lib/public-route-errors';
import { inSavepoint } from '../../../lib/savepoint';
import { logger } from '../../../logger';
import { EventsController } from '../controller';
import { EventCheckinRepo } from '../repositories/event-checkin.repo';
import { EVENT_FULL_MESSAGE, EventsRepo, TICKET_SOLD_OUT_MESSAGE } from '../repositories/events.repo';
import { PublicRsvpRepo } from '../repositories/public-rsvp.repo';

/**
 * Who is asking, and for which event. The volunteer access layer answers this from the link's code
 * and the device session; this module holds no rule about sessions or approval.
 */
export interface CheckinAccess {
  tenant_id: string;
  event_id: string;
  /** The staff member who created the link. Their account is the actor of what the volunteer does. */
  actor_user_id: string;
  volunteer_id: string;
  volunteer_person_id: string;
  volunteer_name: string;
}

/** Throws a 404 for a link that is unknown or turned off, 401 without a session, 403 before approval. */
export type ResolveCheckinAccess = (code: string, sessionToken: string | null) => Promise<CheckinAccess>;

const FIRST_SERVER_ERROR_STATUS = 500;
const ANNOUNCE_SAVEPOINT = 'checkin_walk_in_announced';

const LINK_ENDED = 'This check-in link has ended. It closes 12 hours after the event.';
const EVENT_GONE = 'We couldn’t find that event. It may have been deleted.';
const GUEST_NOT_ON_LIST = 'That guest is not on this event’s list. Refresh the guest list.';
const RECORDED_AFTER_END = 'This was recorded after the check-in link ended, so it was not saved.';

type Event = NonNullable<Awaited<ReturnType<EventCheckinRepo['findEvent']>>>;

interface OpContext {
  access: CheckinAccess;
  event: Event;
  /** When the volunteer tapped, never later than now. */
  at: Date;
  /** How the activity log names the volunteer behind the staff account. */
  via: string;
}

/** On-device times are kept, but never land in the future. */
function clampRecordedAt(recordedAt: string | null | undefined): Date {
  const now = new Date();
  if (!recordedAt) return now;
  const parsed = new Date(recordedAt);
  return Number.isNaN(parsed.getTime()) || parsed > now ? now : parsed;
}

function refusalOf(err: unknown): CheckinRefusal | undefined {
  if (!isAppErrorLike(err)) return undefined;
  if (err.message === EVENT_FULL_MESSAGE) return 'event_full';
  if (err.message === TICKET_SOLD_OUT_MESSAGE) return 'ticket_sold_out';
  return undefined;
}

/**
 * Event check-in for the volunteer companion: the guest list of one event, and the check-ins, undos
 * and walk-ins a door volunteer's phone sends.
 *
 * A check-in goes through `EventsController.changeRegistrationIn`, the code behind the staff
 * check-in, so it follows the same seat rule, handles the reminder the same way and writes the same
 * activity entry. The entry is recorded under the staff account that created the link, with the
 * volunteer's name in `via`.
 *
 * Every change carries an `op_id` made on the phone. It is recorded in the same transaction as the
 * change, so a request that is sent again changes nothing and gets the first answer back.
 */
export class EventCheckinService {
  private readonly repo = new EventCheckinRepo();
  private readonly eventsRepo = new EventsRepo();
  private readonly rsvpRepo = new PublicRsvpRepo();

  constructor(
    private readonly resolveAccess: ResolveCheckinAccess,
    private readonly events: EventsController = new EventsController(),
  ) {}

  /** GET /api/checkin/:code. Refused once the link has ended. */
  public async getGuestList(code: string, sessionToken: string | null): Promise<CheckinPayload> {
    const access = await this.resolveAccess(code, sessionToken);
    const scope = { tenant_id: access.tenant_id, event_id: access.event_id };
    const event = await this.repo.findEvent(scope);
    if (!event) throw new NotFoundError(EVENT_GONE);
    const endsAt = checkinLinkEndsAt(event.end_time);
    if (endsAt < new Date()) throw new NotFoundError(LINK_ENDED);

    const [ticketTypes, guests] = await Promise.all([this.repo.findTicketTypes(scope), this.repo.findGuests(scope)]);
    return {
      event: {
        id: String(event.id),
        name: event.name,
        start_time: new Date(event.start_time).toISOString(),
        end_time: new Date(event.end_time).toISOString(),
        location: event.location_address,
        capacity: event.capacity,
      },
      ticket_types: ticketTypes.map((t) => ({ id: String(t.id), name: t.name, capacity: t.capacity })),
      guests: guests.map((g) => ({
        registration_id: g.id,
        first_name: g.first_name ?? '',
        last_name: g.last_name ?? '',
        ticket_type_id: g.ticket_type_id,
        status: g.status satisfies CheckinGuestStatus,
        checked_in_at: g.checked_in_at ? g.checked_in_at.toISOString() : null,
        checked_in_by: g.checked_in_by_name,
        by_you: g.checked_in_by_volunteer_id === access.volunteer_id,
      })),
      volunteer_id: access.volunteer_id,
      volunteer_name: access.volunteer_name,
      ends_at: endsAt.toISOString(),
    };
  }

  /**
   * POST /api/checkin/:code/results.
   *
   * After the link has ended, a change is still taken when the phone recorded it before the end,
   * for a phone that had no signal at the venue. That stops a week later. A link that staff turned
   * off takes nothing: `resolveAccess` refuses it.
   *
   * A change that is refused gets a `rejected` answer. One that failed on our side gets no answer,
   * so the phone keeps it and sends it again.
   */
  public async postResults(
    code: string,
    sessionToken: string | null,
    ops: readonly CheckinOpType[],
  ): Promise<{ acks: CheckinOpAck[] }> {
    const access = await this.resolveAccess(code, sessionToken);
    const event = await this.repo.findEvent({ tenant_id: access.tenant_id, event_id: access.event_id });
    if (!event) throw new NotFoundError(EVENT_GONE);
    if (checkinLateSyncEndsAt(event.end_time) < new Date()) throw new NotFoundError(LINK_ENDED);
    const endsAt = checkinLinkEndsAt(event.end_time);
    const via = `via Check-in Companion (${access.volunteer_name})`;

    const acks: CheckinOpAck[] = [];
    for (const op of ops) {
      try {
        const ack = await this.repo.transaction().execute(async (trx): Promise<CheckinOpAck> => {
          const claim = { tenant_id: access.tenant_id, op_id: op.op_id };
          if (!(await this.repo.claimOp(trx, claim))) {
            return { op_id: op.op_id, status: 'duplicate', ...(await this.repo.findOpResult(trx, claim)) };
          }
          const at = clampRecordedAt(op.recorded_at);
          if (at > endsAt) throw new BadRequestError(RECORDED_AFTER_END);
          const result = await this.applyOp(trx, op, { access, event, at, via });
          await this.repo.rememberOpResult(trx, { ...claim, result });
          return { op_id: op.op_id, status: 'applied', ...result };
        });
        acks.push(ack);
      } catch (err: unknown) {
        const refused = isAppErrorLike(err) && httpStatusOf(err) < FIRST_SERVER_ERROR_STATUS;
        if (!refused) {
          logger.error({ err, tenant_id: access.tenant_id, op_id: op.op_id, op_type: op.type }, 'Check-in not saved');
          continue;
        }
        const refusal = refusalOf(err);
        acks.push({
          op_id: op.op_id,
          status: 'rejected',
          error: publicMessageOf(err, 'We couldn’t save this check-in.'),
          ...(refusal ? { refusal } : {}),
        });
      }
    }
    return { acks };
  }

  private applyOp(trx: Transaction<Models>, op: CheckinOpType, ctx: OpContext): Promise<CheckinOpResultType> {
    switch (op.type) {
      case 'check_in':
        return this.checkIn(trx, ctx, String(op.payload.registration_id), op.payload.over_capacity === true);
      case 'undo_check_in':
        return this.undoCheckIn(trx, ctx, String(op.payload.registration_id));
      case 'walk_in':
        return this.walkIn(trx, ctx, op.payload);
      default: {
        const _exhaustive: never = op;
        return _exhaustive;
      }
    }
  }

  private actorOf(ctx: OpContext): { tenant_id: string; user_id: string } {
    return { tenant_id: ctx.access.tenant_id, user_id: ctx.access.actor_user_id };
  }

  /**
   * The registration, once nobody else can change who is coming. Refuses one that belongs to another
   * event: the link names one event, and an id from anywhere else is not on its list.
   */
  private async lockedRegistration(trx: Transaction<Models>, ctx: OpContext, id: string) {
    const { tenant_id, event_id } = ctx.access;
    await this.eventsRepo.lockEvent(trx, { tenant_id, event_id });
    const registration = await this.repo.findRegistration(trx, { tenant_id, id });
    if (!registration || String(registration.event_id) !== event_id) throw new NotFoundError(GUEST_NOT_ON_LIST);
    return registration;
  }

  private async checkIn(
    trx: Transaction<Models>,
    ctx: OpContext,
    id: string,
    overCapacity: boolean,
  ): Promise<CheckinOpResultType> {
    const registration = await this.lockedRegistration(trx, ctx, id);
    if (registration.status === 'attended') {
      // Somebody got there first. Their time and name stay; this phone is told who it was.
      if (String(registration.checked_in_by_volunteer_id ?? '') === ctx.access.volunteer_id) {
        return { registration_id: id };
      }
      const at = registration.checked_in_at ? new Date(registration.checked_in_at) : ctx.at;
      return { registration_id: id, already: { at: at.toISOString(), by: registration.checked_in_by_name } };
    }

    await this.events.changeRegistrationIn(
      trx,
      id,
      {
        status: 'attended',
        checked_in_at: ctx.at,
        checked_in_by_name: ctx.access.volunteer_name,
        checked_in_by_volunteer_id: ctx.access.volunteer_id,
      },
      this.actorOf(ctx),
      { over_capacity: overCapacity },
    );
    await this.events.logRegistration(
      this.actorOf(ctx),
      'update',
      { id, event_id: ctx.access.event_id, person_id: String(registration.person_id) },
      {
        status: 'attended',
        checked_in_at: ctx.at.toISOString(),
        ...(overCapacity ? { over_capacity: true } : {}),
        via: ctx.via,
      },
      trx,
    );
    return { registration_id: id };
  }

  /** Takes back a check-in this volunteer made. Anybody else's is left as it is. */
  private async undoCheckIn(trx: Transaction<Models>, ctx: OpContext, id: string): Promise<CheckinOpResultType> {
    const registration = await this.lockedRegistration(trx, ctx, id);
    if (registration.status !== 'attended') return { registration_id: id };
    if (String(registration.checked_in_by_volunteer_id ?? '') !== ctx.access.volunteer_id) {
      return {
        registration_id: id,
        warning: 'Someone else checked this guest in, so they are still marked as arrived.',
      };
    }

    await this.events.changeRegistrationIn(trx, id, { status: 'registered' }, this.actorOf(ctx));
    await this.events.logRegistration(
      this.actorOf(ctx),
      'update',
      { id, event_id: ctx.access.event_id, person_id: String(registration.person_id) },
      { status: 'registered', check_in_undone: true, via: ctx.via },
      trx,
    );
    return { registration_id: id };
  }

  /**
   * A guest who is not on the list: find or add the person, give them a seat, and mark them as
   * arrived. A full event or a sold-out ticket type refuses a walk-in, as it refuses staff who add
   * a guest. Somebody who is on the list after all is checked in on their own registration.
   */
  private async walkIn(
    trx: Transaction<Models>,
    ctx: OpContext,
    input: CheckinWalkInType,
  ): Promise<CheckinOpResultType> {
    const { tenant_id, event_id } = ctx.access;
    const actor = this.actorOf(ctx);
    const locked = await this.eventsRepo.lockEvent(trx, { tenant_id, event_id });
    const { personId, created } = await this.findOrCreatePerson(trx, ctx, input);

    const existing = await this.repo.findRegistrationOfPerson(trx, { tenant_id, event_id, person_id: personId });
    if (existing && existing.status !== 'cancelled') {
      const result = await this.checkIn(trx, ctx, String(existing.id), false);
      return { ...result, warning: 'This person was already on the guest list, so they were checked in there.' };
    }

    // The guest is standing at the door: no confirmation email and no reminder.
    const registration = await this.events.register(
      trx,
      { ...locked, send_registration_confirmation: false, send_reminder: false },
      {
        tenant_id,
        person_id: personId,
        ticket_type_id: input.ticket_type_id ? String(input.ticket_type_id) : null,
        status: 'attended',
        notes: null,
        user_id: actor.user_id,
        already_registered_message: 'This person is already on the guest list.',
      },
    );
    const id = String(registration.id);
    await this.eventsRepo.updateRegistration(
      {
        tenant_id,
        id,
        row: {
          checked_in_at: ctx.at,
          checked_in_by_name: ctx.access.volunteer_name,
          checked_in_by_volunteer_id: ctx.access.volunteer_id,
        },
        user_id: actor.user_id,
      },
      trx,
    );

    const target = { id, event_id, person_id: personId };
    await this.events.logRegistration(actor, 'assign', target, { walk_in: true, via: ctx.via }, trx);
    await this.events.logRegistration(
      actor,
      'update',
      target,
      { status: 'attended', checked_in_at: ctx.at.toISOString(), via: ctx.via },
      trx,
    );
    if (created) {
      await this.announce(trx, { type: 'person.created', tenantId: tenant_id, personId, origin: 'event_registration' });
    }
    await this.announce(trx, { type: 'event.registered', tenantId: tenant_id, personId, eventId: event_id });
    await this.events.announceAttendance(trx, tenant_id, 'attended', {
      event_id,
      person_id: personId,
      registration_id: id,
    });
    return { registration_id: id };
  }

  /**
   * The person a walk-in is. An email address or mobile number that somebody in the workspace
   * already has means that person, whose record is left as it is. Anybody else is added in the
   * event's campaign, with only what the volunteer typed.
   */
  private async findOrCreatePerson(
    trx: Transaction<Models>,
    ctx: OpContext,
    input: CheckinWalkInType,
  ): Promise<{ personId: string; created: boolean }> {
    const { tenant_id } = ctx.access;
    const email = input.email?.trim() ? input.email.trim().toLowerCase() : null;
    const raw = input.mobile?.trim() ? input.mobile.trim() : null;
    const sms = raw ? normalizeE164(raw) : null;
    const findExisting = async (): Promise<string | null> => {
      if (!email && !raw) return null;
      const found = await this.repo.findPersonIdByContact(trx, { tenant_id, email, sms, raw });
      return found ? String(found.id) : null;
    };
    const existing = await findExisting();
    if (existing) return { personId: existing, created: false };

    const tenant = await this.rsvpRepo.findTenantSignupDefaults(trx, tenant_id);
    if (tenant?.placeholder_household_id == null) throw new Error('Tenant configuration is incomplete.');
    const lastName = input.last_name?.trim() ? input.last_name.trim() : null;
    const inserted = await insertPersonWithPublicId(input.first_name, lastName, (publicId, slug) =>
      this.rsvpRepo.insertPerson(trx, {
        tenant_id,
        campaign_id: String(ctx.event.campaign_id),
        household_id: String(tenant.placeholder_household_id),
        first_name: input.first_name,
        last_name: lastName,
        email,
        mobile: sms ?? raw,
        public_id: publicId,
        slug,
        createdby_id: ctx.access.actor_user_id,
        updatedby_id: ctx.access.actor_user_id,
      }),
    );
    if (inserted) return { personId: String(inserted.id), created: true };
    // Somebody with this email address was added in the same moment.
    const added = await findExisting();
    if (!added) throw new Error('The walk-in was neither found nor added.');
    return { personId: added, created: false };
  }

  /** A fault in an automation must not refuse the guest at the door. */
  private async announce(trx: Transaction<Models>, event: DomainEvent): Promise<void> {
    try {
      await inSavepoint(trx, ANNOUNCE_SAVEPOINT, () => emitDomainEvent(event, trx));
    } catch (err: unknown) {
      logger.error({ err, type: event.type }, 'Failed to announce a walk-in');
    }
  }
}
