import type { Selectable, Transaction } from 'kysely';

import { CheckinOpResultObj, type CheckinOpResultType } from '../../../../../../../libs/common/src';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import { BaseRepository } from '../../../lib/base.repo';

type EventRow = Selectable<Models['events']>;
type RegistrationRow = Selectable<Models['event_registrations']>;

/** One guest as the door volunteer's phone gets them: a name, a ticket type, arrived or not. */
export interface CheckinGuestRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  ticket_type_id: string | null;
  status: RegistrationRow['status'];
  checked_in_at: Date | null;
  checked_in_by_name: string | null;
  checked_in_by_volunteer_id: string | null;
}

/**
 * What event check-in in the volunteer companion reads and writes: the event, its guest list, the
 * record of which changes a phone has already sent, and the person behind a walk-in.
 */
export class EventCheckinRepo extends BaseRepository<'event_registrations'> {
  constructor() {
    super('event_registrations');
  }

  public findEvent(
    input: { tenant_id: string; event_id: string },
    trx?: Transaction<Models>,
  ): Promise<
    | Pick<EventRow, 'id' | 'name' | 'start_time' | 'end_time' | 'location_address' | 'capacity' | 'campaign_id'>
    | undefined
  > {
    return (trx ?? this.db)
      .selectFrom('events')
      .select(['id', 'name', 'start_time', 'end_time', 'location_address', 'capacity', 'campaign_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.event_id)
      .executeTakeFirst();
  }

  public findTicketTypes(input: {
    tenant_id: string;
    event_id: string;
  }): Promise<Pick<Selectable<Models['event_ticket_types']>, 'id' | 'name' | 'capacity'>[]> {
    return this.db
      .selectFrom('event_ticket_types')
      .select(['id', 'name', 'capacity'])
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .orderBy('sort_order', 'asc')
      .orderBy('id', 'asc')
      .execute();
  }

  /**
   * The guest list. These columns are everything a door volunteer's phone is sent about a guest: no
   * email address, phone number, address or note is selected, so none can reach the phone.
   */
  public async findGuests(input: { tenant_id: string; event_id: string }): Promise<CheckinGuestRow[]> {
    const rows = await this.db
      .selectFrom('event_registrations')
      .innerJoin('persons', (join) =>
        join
          .onRef('persons.id', '=', 'event_registrations.person_id')
          .onRef('persons.tenant_id', '=', 'event_registrations.tenant_id'),
      )
      .select([
        'event_registrations.id',
        'event_registrations.ticket_type_id',
        'event_registrations.status',
        'event_registrations.checked_in_at',
        'event_registrations.checked_in_by_name',
        'event_registrations.checked_in_by_volunteer_id',
        'persons.first_name',
        'persons.last_name',
      ])
      .where('event_registrations.tenant_id', '=', input.tenant_id)
      .where('event_registrations.event_id', '=', input.event_id)
      .orderBy('persons.last_name', 'asc')
      .orderBy('persons.first_name', 'asc')
      .orderBy('event_registrations.id', 'asc')
      .execute();
    return rows.map((r) => ({
      id: String(r.id),
      first_name: r.first_name,
      last_name: r.last_name,
      ticket_type_id: r.ticket_type_id == null ? null : String(r.ticket_type_id),
      status: r.status,
      checked_in_at: r.checked_in_at == null ? null : new Date(r.checked_in_at),
      checked_in_by_name: r.checked_in_by_name,
      checked_in_by_volunteer_id: r.checked_in_by_volunteer_id == null ? null : String(r.checked_in_by_volunteer_id),
    }));
  }

  /** One registration as a check-in needs it. The caller compares `event_id` with the link's event. */
  public findRegistration(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string },
  ): Promise<
    | Pick<
        RegistrationRow,
        | 'id'
        | 'event_id'
        | 'person_id'
        | 'status'
        | 'checked_in_at'
        | 'checked_in_by_name'
        | 'checked_in_by_volunteer_id'
      >
    | undefined
  > {
    return trx
      .selectFrom('event_registrations')
      .select([
        'id',
        'event_id',
        'person_id',
        'status',
        'checked_in_at',
        'checked_in_by_name',
        'checked_in_by_volunteer_id',
      ])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /** The registration of one person for one event, whatever its status. */
  public findRegistrationOfPerson(
    trx: Transaction<Models>,
    input: { tenant_id: string; event_id: string; person_id: string },
  ): Promise<Pick<RegistrationRow, 'id' | 'status'> | undefined> {
    return trx
      .selectFrom('event_registrations')
      .select(['id', 'status'])
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .where('person_id', '=', input.person_id)
      .executeTakeFirst();
  }

  /**
   * Record that this change is being applied. False when it was recorded before: the same change,
   * sent again. The row is written in the change's own transaction, so a change that fails leaves
   * no record and can be sent again.
   */
  public async claimOp(trx: Transaction<Models>, input: { tenant_id: string; op_id: string }): Promise<boolean> {
    const claimed = await trx
      .insertInto('companion_ops')
      .values({ tenant_id: input.tenant_id, op_id: input.op_id, scope: 'checkin' })
      .onConflict((oc) => oc.columns(['tenant_id', 'op_id']).doNothing())
      .returning('op_id')
      .executeTakeFirst();
    return claimed !== undefined;
  }

  /** What a change answered the first time. Empty when it answered nothing, or cannot be read. */
  public async findOpResult(
    trx: Transaction<Models>,
    input: { tenant_id: string; op_id: string },
  ): Promise<CheckinOpResultType> {
    const prior = await trx
      .selectFrom('companion_ops')
      .select('result')
      .where('tenant_id', '=', input.tenant_id)
      .where('op_id', '=', input.op_id)
      .executeTakeFirst();
    const parsed = CheckinOpResultObj.safeParse(prior?.result);
    return parsed.success ? parsed.data : {};
  }

  public async rememberOpResult(
    trx: Transaction<Models>,
    input: { tenant_id: string; op_id: string; result: CheckinOpResultType },
  ): Promise<void> {
    if (Object.keys(input.result).length === 0) return;
    await trx
      .updateTable('companion_ops')
      .set({ result: JSON.stringify(input.result) })
      .where('tenant_id', '=', input.tenant_id)
      .where('op_id', '=', input.op_id)
      .execute();
  }

  /**
   * One person with this contact. With `email`, the person whose email equals it; it must be lower
   * case. Without it, the person whose mobile number equals `sms` or `raw`.
   */
  public findPersonIdByContact(
    trx: Transaction<Models>,
    input: { tenant_id: string; email: string | null; sms: string | null; raw: string | null },
  ): Promise<Pick<Selectable<Models['persons']>, 'id'> | undefined> {
    const { email, sms, raw } = input;
    const numbers = [sms, raw].filter((n): n is string => n !== null && n !== '');
    let match = trx.selectFrom('persons').select('id').where('tenant_id', '=', input.tenant_id).orderBy('id').limit(1);
    match = email ? match.where('email', '=', email) : match.where('mobile', 'in', numbers);
    return match.executeTakeFirst();
  }
}
