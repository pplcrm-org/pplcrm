import type { RawBuilder, Transaction } from 'kysely';
import type { AnyQB } from '../../../lib/base.repo';
import { sql } from 'kysely';
import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { appendNote } from '../../../lib/append-note';
import type { JoinedQueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { resolvePageWindow } from '../../../lib/paging';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';
import type { QueryParams } from '../../../lib/base.repo';

/**
 * Whether an event is over or still to end. The Events page's query and the export of every event
 * both use it, so the file holds the rows the page shows.
 */
export const eventArchiveCondition = (past: boolean): RawBuilder<boolean> =>
  past
    ? sql<boolean>`volunteer_events.end_time < ${new Date()}`
    : sql<boolean>`volunteer_events.end_time >= ${new Date()}`;

export type ShiftStatus = 'signed_up' | 'attended' | 'no_show' | 'cancelled';

/** What a shift said before a volunteer who cancelled signed up again. */
export interface PreviousShift {
  status: ShiftStatus;
  hours_worked: number | null;
  notes: string | null;
}

const VOLUNTEER_EVENT_FULL_MESSAGE = 'This event is already at full capacity.';

export class VolunteerEventsRepo extends BaseRepository<'volunteer_events'> {
  constructor() {
    super('volunteer_events');
  }

  public async getAllEventsWithCount(
    input: {
      tenant_id: string;
      options?: QueryParams<'volunteer_events'> & { includeArchived?: boolean };
    },
    trx?: Transaction<Models>,
  ): Promise<{ rows: Record<string, unknown>[]; count: number }> {
    const options: JoinedQueryParams = input.options || {};
    const tenantId = input.tenant_id;
    const searchStr = this.normalizeSearch(options.searchStr);
    const filterModel = (options.filterModel ?? {}) as Record<string, { value: unknown } | undefined>;
    const page = resolvePageWindow(options);

    const applyFilters = <QB extends AnyQB>(qb: QB) => {
      let q = qb.where('volunteer_events.tenant_id', '=', tenantId).$if(!!searchStr, (qb2) => {
        const text = searchStr;
        return qb2.where(
          sql<boolean>`(
              LOWER(volunteer_events.name) LIKE ${text} OR
              LOWER(volunteer_events.description) LIKE ${text} OR
              LOWER(volunteer_events.location_address) LIKE ${text}
            )`,
        );
      });

      // Archive filter based on event time
      const includeArchived = (options as { includeArchived?: boolean }).includeArchived === true;
      q = q.where(eventArchiveCondition(includeArchived));

      // Apply basic column filters
      q = this.applyColumnFilter(q, 'volunteer_events.name', filterModel['name'] ?? {});
      q = this.applyColumnFilter(q, 'volunteer_events.location_address', filterModel['location_address'] ?? {});

      return q;
    };

    // Count query
    const countResult = await applyFilters(this.getSelect(trx))
      .select(({ fn }) => [fn.count('volunteer_events.id').as('total')])
      .execute();
    const count = Number(countResult[0]?.['total'] || 0);

    // Data query
    const rows = await applyFilters(this.getSelect(trx))
      .select([
        'volunteer_events.id',
        'volunteer_events.tenant_id',
        'volunteer_events.name',
        'volunteer_events.description',
        'volunteer_events.location_address',
        'volunteer_events.start_time',
        'volunteer_events.end_time',
        'volunteer_events.capacity',
        'volunteer_events.created_at',
        'volunteer_events.updated_at',
      ])
      .select((eb) => [
        eb
          .selectFrom('volunteer_shifts')
          .whereRef('volunteer_shifts.event_id', '=', 'volunteer_events.id')
          // A cancelled shift holds no place, so it is not counted here or anywhere else.
          .where('volunteer_shifts.status', '!=', 'cancelled')
          .select(({ fn }) => [fn.count<number>('volunteer_shifts.id').as('volunteers_count')])
          .as('volunteers_count'),
      ])
      .groupBy([
        'volunteer_events.id',
        'volunteer_events.tenant_id',
        'volunteer_events.name',
        'volunteer_events.description',
        'volunteer_events.location_address',
        'volunteer_events.start_time',
        'volunteer_events.end_time',
        'volunteer_events.capacity',
        'volunteer_events.created_at',
        'volunteer_events.updated_at',
      ])
      .$if(!!options.sortModel?.length, (qb) =>
        (options.sortModel ?? []).reduce((acc, sort) => acc.orderBy(sort.colId, sort.sort), qb),
      )
      .$if(!options.sortModel?.length, (qb) => qb.orderBy('volunteer_events.start_time', 'desc'))
      .orderBy('volunteer_events.id')
      // Always paged. This was a `$if` on both paging fields being present, so a call with no
      // paging emitted no LIMIT clause and read every volunteer event in the workspace.
      .offset(page.offset)
      .limit(page.limit)
      .execute();

    return {
      rows,
      count,
    };
  }

  public async getShiftsForEvent(input: { tenant_id: string; event_id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;
    return db
      .selectFrom('volunteer_shifts')
      .innerJoin('persons', 'persons.id', 'volunteer_shifts.person_id')
      .select([
        'volunteer_shifts.id',
        'volunteer_shifts.event_id',
        'volunteer_shifts.person_id',
        'volunteer_shifts.status',
        'volunteer_shifts.hours_worked',
        'volunteer_shifts.notes',
        'volunteer_shifts.created_at',
        'volunteer_shifts.updated_at',
        'persons.first_name',
        'persons.last_name',
        'persons.email',
        'persons.mobile',
      ])
      .where('volunteer_shifts.tenant_id', '=', input.tenant_id)
      .where('volunteer_shifts.event_id', '=', input.event_id)
      .orderBy('persons.last_name', 'asc')
      .execute();
  }

  /**
   * Lock a volunteer event's row until `trx` ends, and read what signing up for it depends on. Every
   * path that can take a place starts here, so two people going for the last one take turns. The lock
   * also waits for an edit of the event's capacity.
   */
  public async lockEvent(trx: Transaction<Models>, input: { tenant_id: string; event_id: string }) {
    const event = await trx
      .selectFrom('volunteer_events')
      .select(['id', 'capacity', 'send_reminder', 'start_time'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.event_id)
      .forNoKeyUpdate()
      .executeTakeFirst();
    if (!event) throw new NotFoundError('Event not found.');
    return { ...event, id: String(event.id) };
  }

  /** Refuse when every place is taken. Cancelled shifts hold none. Needs `lockEvent` first. */
  public async assertPlaceFree(
    trx: Transaction<Models>,
    input: { tenant_id: string; event_id: string; capacity: number | null },
  ): Promise<void> {
    if (input.capacity === null) return;
    const row = await trx
      .selectFrom('volunteer_shifts')
      .select(({ fn }) => fn.count<number>('id').as('taken'))
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .where('status', '!=', 'cancelled')
      .executeTakeFirst();
    if (Number(row?.taken ?? 0) >= input.capacity) throw new BadRequestError(VOLUNTEER_EVENT_FULL_MESSAGE);
  }

  /**
   * Sign one person up, or sign them up again if they cancelled. Needs `lockEvent` first.
   *
   * There is one shift per person and event (`uq_volunteer_shifts_person`), so signing up again brings
   * the cancelled shift back: earlier notes are kept with the new ones added, the date they first
   * signed up stays, and `previous` hands the caller what is being replaced so it can be logged.
   */
  public async signupVolunteer(
    input: {
      tenant_id: string;
      event_id: string;
      person_id: string;
      capacity: number | null;
      status: ShiftStatus;
      hours_worked: number | null;
      notes: string | null;
      user_id: string;
      /** The refusal for someone who is already signed up, in words for whoever is asking. */
      alreadySignedUp: () => Error;
    },
    trx: Transaction<Models>,
  ) {
    const existing = await trx
      .selectFrom('volunteer_shifts')
      .select(['id', 'status', 'hours_worked', 'notes'])
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .where('person_id', '=', input.person_id)
      .executeTakeFirst();
    // Checked before the places: someone who is already coming should hear that, not "full".
    if (existing && existing.status !== 'cancelled') throw input.alreadySignedUp();
    if (input.status !== 'cancelled') await this.assertPlaceFree(trx, input);

    if (existing) {
      const shift = await trx
        .updateTable('volunteer_shifts')
        .set({
          status: input.status,
          hours_worked: input.hours_worked,
          notes: appendNote(existing.notes, input.notes),
          updatedby_id: input.user_id,
          updated_at: sql`now()`,
        })
        .where('tenant_id', '=', input.tenant_id)
        .where('id', '=', existing.id)
        .returningAll()
        .executeTakeFirstOrThrow();
      const previous: PreviousShift = {
        status: existing.status,
        hours_worked: existing.hours_worked == null ? null : Number(existing.hours_worked),
        notes: existing.notes,
      };
      return { shift, previous };
    }

    const shift = await trx
      .insertInto('volunteer_shifts')
      .values({
        tenant_id: input.tenant_id,
        event_id: input.event_id,
        person_id: input.person_id,
        status: input.status,
        hours_worked: input.hours_worked,
        notes: input.notes,
        createdby_id: input.user_id,
        updatedby_id: input.user_id,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return { shift, previous: null };
  }

  public async updateShift(
    input: {
      tenant_id: string;
      id: string;
      row: {
        status?: 'signed_up' | 'attended' | 'no_show' | 'cancelled';
        hours_worked?: number | null;
        notes?: string | null;
      };
      user_id: string;
    },
    trx?: Transaction<Models>,
  ) {
    const db = trx || this.db;
    return db
      .updateTable('volunteer_shifts')
      .set({
        ...input.row,
        updatedby_id: input.user_id,
        updated_at: sql`now()`,
      })
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .returningAll()
      .executeTakeFirst();
  }

  public async deleteShift(input: { tenant_id: string; id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;
    const res = await db
      .deleteFrom('volunteer_shifts')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
    return Number(res.numDeletedRows || 0) > 0;
  }

  public async getHistoryForPerson(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;
    return db
      .selectFrom('volunteer_shifts')
      .innerJoin('volunteer_events', 'volunteer_events.id', 'volunteer_shifts.event_id')
      .select([
        'volunteer_shifts.id',
        'volunteer_shifts.event_id',
        'volunteer_shifts.status',
        'volunteer_shifts.hours_worked',
        'volunteer_shifts.notes',
        'volunteer_shifts.created_at',
        'volunteer_events.name as event_name',
        'volunteer_events.start_time',
        'volunteer_events.end_time',
      ])
      .where('volunteer_shifts.tenant_id', '=', input.tenant_id)
      .where('volunteer_shifts.person_id', '=', input.person_id)
      .orderBy('volunteer_events.start_time', 'desc')
      .execute();
  }

  public async getVolunteerStats(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;

    const result = await db
      .selectFrom('volunteer_shifts')
      .select(({ fn }) => [fn.count<number>('id').as('shifts_count'), fn.sum<number>('hours_worked').as('total_hours')])
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.person_id)
      .where('status', '=', 'attended')
      .executeTakeFirst();

    return {
      shifts_count: Number(result?.shifts_count ?? 0),
      total_hours: parseFloat(String(result?.total_hours ?? '0.0')),
    };
  }
}
