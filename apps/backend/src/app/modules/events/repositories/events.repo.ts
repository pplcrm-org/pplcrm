import type { Selectable, Transaction } from 'kysely';
import type { AnyQB } from '../../../lib/base.repo';
import { sql } from 'kysely';
import type { JoinedQueryParams } from '../../../lib/base.repo';
import { personActivityLabel } from '../../../lib/person-activity-label';
import { BaseRepository, OUTSIDE_CAMPAIGN_MESSAGE } from '../../../lib/base.repo';
import { BadRequestError, ConflictError, NotFoundError } from '../../../errors/app-errors';
import { appendNote } from '../../../lib/append-note';
import { resolvePageWindow } from '../../../lib/paging';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { GridFilterModel } from '../../../../../../../libs/common/src';

export type RegistrationStatus = 'registered' | 'attended' | 'no_show' | 'cancelled';

/** What a registration said before a cancelled person was registered again. */
export interface PreviousRegistration {
  status: RegistrationStatus;
  ticket_type_id: string | null;
  checked_in_at: Date | null;
  notes: string | null;
}

export const EVENT_FULL_MESSAGE = 'This event is at full capacity.';
export const TICKET_SOLD_OUT_MESSAGE = 'This ticket type is sold out.';

export class EventsRepo extends BaseRepository<'events'> {
  constructor() {
    super('events');
  }

  public async getAllEventsWithCount(
    input: { tenant_id: string; options?: JoinedQueryParams },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const options: JoinedQueryParams = input.options || {};
    const tenantId = input.tenant_id;
    const searchStr = this.normalizeSearch(options.searchStr);
    const filterModel = (options.filterModel ?? {}) as GridFilterModel;
    const page = resolvePageWindow(options);
    // The Events page asks for the selected campaign; an Admin who names none gets every campaign.
    const campaignId = this.campaignScope(options);
    const includeArchived = (options as { includeArchived?: boolean }).includeArchived === true;

    const applyFilters = <QB extends AnyQB>(qb: QB) => {
      let q = qb.where('events.tenant_id', '=', tenantId).$if(!!searchStr, (qb2) => {
        const text = searchStr;
        return qb2.where(
          sql<boolean>`(
            LOWER(events.name) LIKE ${text} OR
            LOWER(events.description) LIKE ${text} OR
            LOWER(events.location_address) LIKE ${text}
          )`,
        );
      });
      if (campaignId !== null) q = q.where('events.campaign_id', '=', campaignId);

      if (includeArchived) {
        q = q.where('events.end_time', '<', new Date());
      } else {
        q = q.where('events.end_time', '>=', new Date());
      }

      q = this.applyColumnFilter(q, 'events.name', filterModel['name']);
      q = this.applyColumnFilter(q, 'events.location_address', filterModel['location_address']);

      return q;
    };

    const countResult = await applyFilters(this.getSelect(trx))
      .select(({ fn }) => [fn.count('events.id').as('total')])
      .execute();
    const count = Number(countResult[0]?.['total'] || 0);

    const rows = await applyFilters(this.getSelect(trx))
      .select([
        'events.id',
        'events.tenant_id',
        'events.campaign_id',
        'events.name',
        'events.description',
        'events.location_address',
        'events.start_time',
        'events.end_time',
        'events.capacity',
        'events.slug',
        'events.is_published',
        'events.send_reminder',
        'events.send_registration_confirmation',
        'events.created_at',
        'events.updated_at',
      ])
      .select((eb) => [
        eb
          .selectFrom('event_registrations')
          .whereRef('event_registrations.event_id', '=', 'events.id')
          .where('event_registrations.status', '!=', 'cancelled')
          .select(({ fn }) => [fn.count<string>('event_registrations.id').as('registrations_count')])
          .as('registrations_count'),
      ])
      .$if(!!options.sortModel?.length, (qb) =>
        (options.sortModel ?? []).reduce(
          (acc: typeof qb, sort: { colId: string; sort: 'asc' | 'desc' }) => acc.orderBy(sort.colId, sort.sort),
          qb,
        ),
      )
      // Nearest to today first: the next event when listing upcoming ones, the latest when listing past ones.
      .$if(!options.sortModel?.length, (qb) => qb.orderBy('events.start_time', includeArchived ? 'desc' : 'asc'))
      .orderBy('events.id')
      // Always paged. This was a `$if` on both paging fields being present, so a call with no
      // paging emitted no LIMIT clause and read every event in the workspace.
      .offset(page.offset)
      .limit(page.limit)
      .execute();

    return { rows, count };
  }

  /** The event that already uses this slug, leaving out `exclude_id` when one is given. */
  public async findEventIdBySlug(input: {
    tenant_id: string;
    slug: string;
    exclude_id?: string;
  }): Promise<Pick<Selectable<Models['events']>, 'id'> | undefined> {
    let query = this.db
      .selectFrom('events')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('slug', '=', input.slug);
    if (input.exclude_id !== undefined) {
      query = query.where('id', '!=', input.exclude_id);
    }
    return query.executeTakeFirst();
  }

  /** One published event of the workspace by its slug, for the public registration page. */
  public async findPublishedEventBySlug(
    tenantId: string,
    slug: string,
  ): Promise<Selectable<Models['events']> | undefined> {
    return this.db
      .selectFrom('events')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('slug', '=', slug)
      .where('is_published', '=', true)
      .executeTakeFirst();
  }

  /** An event by its address, published or not: for its private preview link. */
  public async findEventBySlug(tenantId: string, slug: string): Promise<Selectable<Models['events']> | undefined> {
    return this.db
      .selectFrom('events')
      .selectAll()
      .where('tenant_id', '=', tenantId)
      .where('slug', '=', slug)
      .executeTakeFirst();
  }

  /** Sets or clears the word of an event's private preview link. */
  public async setPreviewToken(tenantId: string, id: string, userId: string, token: string | null): Promise<boolean> {
    const result = await this.db
      .updateTable('events')
      .set({ preview_token: token, updatedby_id: userId, updated_at: new Date() })
      .where('tenant_id', '=', tenantId)
      .where('id', '=', id)
      .executeTakeFirst();
    return Number(result.numUpdatedRows) > 0;
  }

  /**
   * The published events of the workspace that have not ended, soonest first, for a public listing.
   * Those of an archived campaign are left out: their pages take no registrations.
   */
  public async findUpcomingPublishedEvents(
    tenantId: string,
    limit: number,
  ): Promise<
    Pick<
      Selectable<Models['events']>,
      'slug' | 'name' | 'description' | 'location_address' | 'start_time' | 'end_time'
    >[]
  > {
    return this.db
      .selectFrom('events')
      .innerJoin('campaigns', (join) =>
        join.onRef('campaigns.id', '=', 'events.campaign_id').onRef('campaigns.tenant_id', '=', 'events.tenant_id'),
      )
      .select([
        'events.slug',
        'events.name',
        'events.description',
        'events.location_address',
        'events.start_time',
        'events.end_time',
      ])
      .where('events.tenant_id', '=', tenantId)
      .where('events.is_published', '=', true)
      .where('events.end_time', '>=', new Date())
      .where('campaigns.status', '<>', 'archived')
      .orderBy('events.start_time')
      .orderBy('events.id')
      .limit(limit)
      .execute();
  }

  /** How many registrations of an event are not cancelled. The count comes back as the driver sends it. */
  public async countActiveRegistrations(
    eventId: string,
    tenantId: string,
  ): Promise<{ cnt: string | number | bigint } | undefined> {
    return this.db
      .selectFrom('event_registrations')
      .select(({ fn }) => [fn.count('id').as('cnt')])
      .where('tenant_id', '=', tenantId)
      .where('event_id', '=', eventId)
      .where('status', '!=', 'cancelled')
      .executeTakeFirst();
  }

  /** An event's ticket types in display order, for the public page. */
  public async findTicketTypesByEventId(
    eventId: string,
    tenantId: string,
  ): Promise<Selectable<Models['event_ticket_types']>[]> {
    return this.db
      .selectFrom('event_ticket_types')
      .selectAll()
      .where('event_id', '=', eventId)
      .where('tenant_id', '=', tenantId)
      .orderBy('sort_order', 'asc')
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .execute();
  }

  /** When the event starts and whether its reminders are on. */
  public async findReminderSettings(input: {
    tenant_id: string;
    id: string;
  }): Promise<Pick<Selectable<Models['events']>, 'send_reminder' | 'start_time'> | undefined> {
    return this.db
      .selectFrom('events')
      .select(['send_reminder', 'start_time'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /** The registrations of an event whose people are still due to come. */
  public async findRegisteredRegistrations(
    input: { tenant_id: string; event_id: string },
    trx?: Transaction<Models>,
  ): Promise<Pick<Selectable<Models['event_registrations']>, 'id' | 'person_id'>[]> {
    return (trx ?? this.db)
      .selectFrom('event_registrations')
      .select(['id', 'person_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .where('status', '=', 'registered')
      .execute();
  }

  /** What a registration says before it is changed: its event, person, status and ticket type. */
  public async findRegistrationForChange(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string },
  ): Promise<
    Pick<Selectable<Models['event_registrations']>, 'event_id' | 'person_id' | 'status' | 'ticket_type_id'> | undefined
  > {
    return trx
      .selectFrom('event_registrations')
      .select(['event_id', 'person_id', 'status', 'ticket_type_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /**
   * Refuse a ticket type or registration whose event is in another campaign (§15). Both belong to a
   * campaign only through their event, so nothing else stops a change made by id. Does nothing for
   * callers who are not limited to one campaign.
   */
  public async assertChildWithinPin(
    table: 'event_ticket_types' | 'event_registrations',
    input: { tenant_id: string; id: string },
  ): Promise<void> {
    if (this.campaignPin() === null) return;
    const child = await this.db
      .selectFrom(table)
      .select('event_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
    if (!child) throw new NotFoundError(OUTSIDE_CAMPAIGN_MESSAGE);
    await this.assertWithinPin({ tenant_id: input.tenant_id, ids: [String(child.event_id)] });
  }

  public async getTicketTypesForEvent(input: { tenant_id: string; event_id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;
    return db
      .selectFrom('event_ticket_types')
      .selectAll()
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .orderBy('sort_order', 'asc')
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .execute();
  }

  /** Add a ticket type to an event, after the ones it has unless `sort_order` gives another position. */
  public async addTicketType(
    input: {
      tenant_id: string;
      event_id: string;
      name: string;
      description?: string | null;
      price_cents: number;
      capacity?: number | null;
      sort_order?: number;
      user_id: string;
    },
    trx?: Transaction<Models>,
  ) {
    const db = trx || this.db;
    return db
      .insertInto('event_ticket_types')
      .values({
        tenant_id: input.tenant_id,
        event_id: input.event_id,
        name: input.name,
        description: input.description ?? null,
        price_cents: input.price_cents,
        capacity: input.capacity ?? null,
        sort_order:
          input.sort_order ??
          sql<number>`(SELECT COALESCE(MAX(sort_order) + 1, 0) FROM event_ticket_types
            WHERE tenant_id = ${input.tenant_id} AND event_id = ${input.event_id})`,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .returningAll()
      .executeTakeFirst();
  }

  public async updateTicketType(
    input: {
      tenant_id: string;
      id: string;
      row: {
        name?: string;
        description?: string | null;
        price_cents?: number;
        capacity?: number | null;
        sort_order?: number;
      };
      user_id: string;
    },
    trx?: Transaction<Models>,
  ) {
    const db = trx || this.db;
    return db
      .updateTable('event_ticket_types')
      .set({ ...input.row, updatedby_id: input.user_id, updated_at: sql`now()` })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .returningAll()
      .executeTakeFirst();
  }

  /**
   * Persist a drag-to-reorder of an event's ticket types: write each id's `sort_order` to its index
   * in `ordered_ids`, atomically. Caller has already verified `ordered_ids` is exactly this event's
   * ticket types. There is no unique constraint on (event_id, sort_order), so a plain sequential
   * write is safe — no temp-offset dance needed.
   */
  public async reorderTicketTypes(input: {
    tenant_id: string;
    event_id: string;
    ordered_ids: string[];
    user_id: string;
  }): Promise<void> {
    await this.transaction().execute(async (trx) => {
      for (let i = 0; i < input.ordered_ids.length; i++) {
        await trx
          .updateTable('event_ticket_types')
          .set({ sort_order: i, updatedby_id: input.user_id, updated_at: sql`now()` })
          .where('tenant_id', '=', input.tenant_id)
          .where('event_id', '=', input.event_id)
          .where('id', '=', input.ordered_ids[i] ?? '')
          .execute();
      }
    });
  }

  public async deleteTicketType(input: { tenant_id: string; id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;
    const res = await db
      .deleteFrom('event_ticket_types')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
    return Number(res.numDeletedRows || 0) > 0;
  }

  public async getRegistrationsForEvent(input: { tenant_id: string; event_id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;
    return db
      .selectFrom('event_registrations')
      .innerJoin('persons', 'persons.id', 'event_registrations.person_id')
      .leftJoin('event_ticket_types', 'event_ticket_types.id', 'event_registrations.ticket_type_id')
      .select([
        'event_registrations.id',
        'event_registrations.event_id',
        'event_registrations.person_id',
        'event_registrations.ticket_type_id',
        'event_registrations.status',
        'event_registrations.checked_in_at',
        'event_registrations.notes',
        'event_registrations.created_at',
        'event_registrations.updated_at',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
        'persons.mobile',
        'event_ticket_types.name as ticket_type_name',
        'event_ticket_types.price_cents as ticket_price_cents',
      ])
      .where('event_registrations.tenant_id', '=', input.tenant_id)
      .where('event_registrations.event_id', '=', input.event_id)
      .orderBy('persons.last_name', 'asc')
      .execute();
  }

  /**
   * Lock an event's row until `trx` ends, and read what registering for it depends on.
   *
   * Every path that can take a seat starts here, so two people going for the last one are handled one
   * after the other and the second sees the first. The lock is NO KEY UPDATE: it also waits for an
   * edit of the event's capacity, and does not block unrelated rows that only refer to the event.
   */
  public async lockEvent(trx: Transaction<Models>, input: { tenant_id: string; event_id: string }) {
    const event = await trx
      .selectFrom('events')
      .select(['id', 'capacity', 'send_reminder', 'send_registration_confirmation', 'start_time'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.event_id)
      .forNoKeyUpdate()
      .executeTakeFirst();
    if (!event) throw new NotFoundError('We couldn’t find that event. It may have been deleted.');
    return { ...event, id: String(event.id) };
  }

  /**
   * Refuse, with a CONFLICT the event page recognises, when the event or the chosen ticket type has no seat left. Cancelled registrations do
   * not hold a seat. Only meaningful inside a transaction that called `lockEvent` first.
   */
  public async assertSeatFree(
    trx: Transaction<Models>,
    input: { tenant_id: string; event_id: string; capacity: number | null; ticket_type_id: string | null },
  ): Promise<void> {
    if (input.capacity !== null) {
      const taken = await this.countSeatsTaken(trx, input, null);
      if (taken >= input.capacity) throw new ConflictError(EVENT_FULL_MESSAGE);
    }
    if (input.ticket_type_id !== null) {
      await this.assertTicketFree(trx, { ...input, ticket_type_id: input.ticket_type_id });
    }
  }

  /** Refuse a ticket type that belongs to another event or is sold out. Needs `lockEvent` first. */
  public async assertTicketFree(
    trx: Transaction<Models>,
    input: { tenant_id: string; event_id: string; ticket_type_id: string },
  ): Promise<void> {
    const ticket = await trx
      .selectFrom('event_ticket_types')
      .select('capacity')
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .where('id', '=', input.ticket_type_id)
      .executeTakeFirst();
    if (!ticket) throw new BadRequestError('That ticket type does not belong to this event.');
    if (ticket.capacity === null) return;
    const taken = await this.countSeatsTaken(trx, input, input.ticket_type_id);
    if (taken >= ticket.capacity) throw new ConflictError(TICKET_SOLD_OUT_MESSAGE);
  }

  private async countSeatsTaken(
    trx: Transaction<Models>,
    input: { tenant_id: string; event_id: string },
    ticket_type_id: string | null,
  ): Promise<number> {
    const row = await trx
      .selectFrom('event_registrations')
      .select(({ fn }) => fn.count<string>('id').as('taken'))
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .where('status', '!=', 'cancelled')
      .$if(ticket_type_id !== null, (qb) => qb.where('ticket_type_id', '=', ticket_type_id))
      .executeTakeFirst();
    return Number(row?.taken ?? 0);
  }

  /**
   * Register one person, or register them again if they cancelled. Needs `lockEvent` first.
   *
   * There is one row per person and event, so registering again brings the cancelled row back with
   * the new ticket. Earlier notes are kept with the new ones added, the date they first registered
   * stays, and `previous` hands the caller what is being replaced so it can be logged.
   */
  public async addRegistration(
    input: {
      tenant_id: string;
      event_id: string;
      person_id: string;
      capacity: number | null;
      ticket_type_id: string | null;
      status: RegistrationStatus;
      notes: string | null;
      user_id: string;
      already_registered_message: string;
    },
    trx: Transaction<Models>,
  ) {
    const existing = await trx
      .selectFrom('event_registrations')
      .select(['id', 'status', 'ticket_type_id', 'checked_in_at', 'notes'])
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .where('person_id', '=', input.person_id)
      .executeTakeFirst();
    // Checked before the seats: someone who is already coming should hear that, not "full".
    if (existing && existing.status !== 'cancelled') throw new BadRequestError(input.already_registered_message);
    if (input.status !== 'cancelled') await this.assertSeatFree(trx, input);

    if (existing) {
      const registration = await trx
        .updateTable('event_registrations')
        .set({
          ticket_type_id: input.ticket_type_id,
          status: input.status,
          checked_in_at: null,
          checked_in_by_name: null,
          checked_in_by_volunteer_id: null,
          notes: appendNote(existing.notes, input.notes),
          updatedby_id: input.user_id,
          updated_at: sql`now()`,
        })
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', existing.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      const previous: PreviousRegistration = {
        status: existing.status,
        ticket_type_id: existing.ticket_type_id == null ? null : String(existing.ticket_type_id),
        checked_in_at: existing.checked_in_at == null ? null : new Date(existing.checked_in_at),
        notes: existing.notes,
      };
      return { registration, previous };
    }

    const registration = await trx
      .insertInto('event_registrations')
      .values({
        tenant_id: input.tenant_id,
        event_id: input.event_id,
        person_id: input.person_id,
        ticket_type_id: input.ticket_type_id,
        status: input.status,
        notes: input.notes,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return { registration, previous: null };
  }

  public async updateRegistration(
    input: {
      tenant_id: string;
      id: string;
      row: {
        ticket_type_id?: string | null;
        status?: 'registered' | 'attended' | 'no_show' | 'cancelled';
        checked_in_at?: Date | null;
        notes?: string | null;
        checked_in_by_name?: string | null;
        checked_in_by_volunteer_id?: string | null;
      };
      user_id: string;
    },
    trx?: Transaction<Models>,
  ) {
    const db = trx || this.db;
    return db
      .updateTable('event_registrations')
      .set({ ...input.row, updatedby_id: input.user_id, updated_at: sql`now()` })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .returningAll()
      .executeTakeFirst();
  }

  /** Whose registration was deleted, and for which event; undefined when there was none. */
  public async deleteRegistration(
    input: { tenant_id: string; id: string },
    trx?: Transaction<Models>,
  ): Promise<Pick<Selectable<Models['event_registrations']>, 'event_id' | 'person_id'> | undefined> {
    return (trx ?? this.db)
      .deleteFrom('event_registrations')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .returning(['event_id', 'person_id'])
      .executeTakeFirst();
  }

  /** The guest and the event of a registration by name, as the activity log stores them. */
  public async findRegistrationNames(
    input: { tenant_id: string; event_id: string; person_id: string },
    trx?: Transaction<Models>,
  ): Promise<{ entity_label?: string; event_name?: string }> {
    const db = trx ?? this.db;
    const person = await db
      .selectFrom('persons')
      .select(['first_name', 'last_name'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.person_id)
      .executeTakeFirst();
    const event = await db
      .selectFrom('events')
      .select('name')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.event_id)
      .executeTakeFirst();
    return { ...personActivityLabel(person), ...(event && { event_name: event.name }) };
  }

  public async getHistoryForPerson(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;
    const campaignId = this.campaignPin();
    return db
      .selectFrom('event_registrations')
      .innerJoin('events', 'events.id', 'event_registrations.event_id')
      .leftJoin('event_ticket_types', 'event_ticket_types.id', 'event_registrations.ticket_type_id')
      .select([
        'event_registrations.id',
        'event_registrations.event_id',
        'event_registrations.status',
        'event_registrations.checked_in_at',
        'event_registrations.notes',
        'event_registrations.created_at',
        'events.name as event_name',
        'events.start_time',
        'events.end_time',
        'events.location_address',
        'event_ticket_types.name as ticket_type_name',
      ])
      .where('event_registrations.tenant_id', '=', input.tenant_id)
      .where('event_registrations.person_id', '=', input.person_id)
      .$if(campaignId !== null, (qb) => qb.where('events.campaign_id', '=', campaignId))
      .orderBy('events.start_time', 'desc')
      .execute();
  }

  public async getEventStats(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;
    const campaignId = this.campaignPin();
    const result = await db
      .selectFrom('event_registrations')
      .select(({ fn }) => [fn.count<string>('id').as('events_count')])
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.person_id)
      .where('status', '=', 'attended')
      .$if(campaignId !== null, (qb) =>
        qb.where('event_id', 'in', (eb) =>
          eb
            .selectFrom('events')
            .select('events.id')
            .where('events.tenant_id', '=', input.tenant_id)
            .where('events.campaign_id', '=', campaignId),
        ),
      )
      .executeTakeFirst();
    return { events_count: Number(result?.events_count ?? 0) };
  }
}
