import type { RawBuilder, Selectable, Transaction } from 'kysely';
import type { AnyQB } from '../../../lib/base.repo';
import { sql } from 'kysely';
import { BadRequestError, NotFoundError } from '../../../errors/app-errors';
import { appendNote } from '../../../lib/append-note';
import type { JoinedQueryParams } from '../../../lib/base.repo';
import { BaseRepository } from '../../../lib/base.repo';
import { resolvePageWindow } from '../../../lib/paging';
import { turfInCallersCampaign } from '../../../lib/turf-pin';
import type { Models } from '../../../../../../../libs/common/src/lib/kysely.models';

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

/** How long a canvassing outing took. One that is still open counts until its last activity. */
const outingSeconds = sql`extract(epoch FROM coalesce(canvass_shifts.ended_at, canvass_shifts.last_activity_at) - canvass_shifts.started_at)`;
/** The profile lists this many outings at most. The totals count all of them. */
const MAX_OUTINGS_SHOWN = 200;

const VOLUNTEER_EVENT_FULL_MESSAGE = 'This shift is full. No spots are left.';

/** The columns of a volunteer event the public pages read, with the number of places taken. */
type PublicEventColumn =
  | 'id'
  | 'tenant_id'
  | 'name'
  | 'description'
  | 'location_address'
  | 'start_time'
  | 'end_time'
  | 'capacity'
  | 'contact_email'
  | 'contact_phone'
  | 'is_private'
  | 'send_reminder'
  | 'slug';
type PublicEventListRow = Pick<Selectable<Models['volunteer_events']>, PublicEventColumn> & {
  volunteers_count: string | null;
};
type PublicEventRow = Pick<Selectable<Models['volunteer_events']>, PublicEventColumn | 'fields'> & {
  volunteers_count: string | null;
};

export class VolunteerEventsRepo extends BaseRepository<'volunteer_events'> {
  constructor() {
    super('volunteer_events');
  }

  public async getAllEventsWithCount(
    input: {
      tenant_id: string;
      options?: JoinedQueryParams & { includeArchived?: boolean };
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
          .select(({ fn }) => [fn.count<string>('volunteer_shifts.id').as('volunteers_count')])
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
      // Nearest to today first: the next event when listing upcoming ones, the latest when listing past ones.
      .$if(!options.sortModel?.length, (qb) =>
        qb.orderBy('volunteer_events.start_time', input.options?.includeArchived === true ? 'desc' : 'asc'),
      )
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

  /** The event that already uses this slug, leaving out `exclude_id` when one is given. */
  public async findEventIdBySlug(input: {
    tenant_id: string;
    slug: string;
    exclude_id?: string;
  }): Promise<Pick<Selectable<Models['volunteer_events']>, 'id'> | undefined> {
    let query = this.db
      .selectFrom('volunteer_events')
      .select('id')
      .where('tenant_id', '=', input.tenant_id)
      .where('slug', '=', input.slug);
    if (input.exclude_id !== undefined) {
      query = query.where('id', '!=', input.exclude_id);
    }
    return query.executeTakeFirst();
  }

  /** When the event starts and whether its reminders are on. */
  public async findReminderSettings(input: {
    tenant_id: string;
    id: string;
  }): Promise<Pick<Selectable<Models['volunteer_events']>, 'send_reminder' | 'start_time'> | undefined> {
    return this.db
      .selectFrom('volunteer_events')
      .select(['send_reminder', 'start_time'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /** The shifts of an event whose volunteers are still due to come. */
  public async findSignedUpShifts(
    input: { tenant_id: string; event_id: string },
    trx?: Transaction<Models>,
  ): Promise<Pick<Selectable<Models['volunteer_shifts']>, 'id' | 'person_id'>[]> {
    return (trx ?? this.db)
      .selectFrom('volunteer_shifts')
      .select(['id', 'person_id'])
      .where('tenant_id', '=', input.tenant_id)
      .where('event_id', '=', input.event_id)
      .where('status', '=', 'signed_up')
      .execute();
  }

  /** What a shift says before it is changed: its event, its person and its status. */
  public async findShiftForChange(
    trx: Transaction<Models>,
    input: { tenant_id: string; id: string },
  ): Promise<Pick<Selectable<Models['volunteer_shifts']>, 'event_id' | 'person_id' | 'status'> | undefined> {
    return trx
      .selectFrom('volunteer_shifts')
      .select(['event_id', 'person_id', 'status'])
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .executeTakeFirst();
  }

  /** The workspace's public volunteer events that have not ended, soonest first. */
  public async findUpcomingPublicEvents(tenantId: string): Promise<PublicEventListRow[]> {
    return this.db
      .selectFrom('volunteer_events')
      .select([
        'volunteer_events.id',
        'volunteer_events.tenant_id',
        'volunteer_events.name',
        'volunteer_events.description',
        'volunteer_events.location_address',
        'volunteer_events.start_time',
        'volunteer_events.end_time',
        'volunteer_events.capacity',
        'volunteer_events.contact_email',
        'volunteer_events.contact_phone',
        'volunteer_events.is_private',
        'volunteer_events.send_reminder',
        'volunteer_events.slug',
      ])
      .select((eb) => [
        eb
          .selectFrom('volunteer_shifts')
          .whereRef('volunteer_shifts.event_id', '=', 'volunteer_events.id')
          // A cancelled shift has given its spot back, so it must not count towards the
          // event being full. Mirrors the RSVP events module, which excludes cancelled
          // registrations everywhere.
          .where('volunteer_shifts.status', '!=', 'cancelled')
          .select(({ fn }) => [fn.count<string>('volunteer_shifts.id').as('volunteers_count')])
          .as('volunteers_count'),
      ])
      .where('volunteer_events.tenant_id', '=', tenantId)
      .where('volunteer_events.end_time', '>=', new Date())
      .where('volunteer_events.is_private', '=', false)
      .orderBy('volunteer_events.start_time', 'asc')
      .execute();
  }

  /** One volunteer event of the workspace by its slug, for the public signup page. */
  public async findPublicEventBySlug(tenantId: string, slug: string): Promise<PublicEventRow | undefined> {
    return this.db
      .selectFrom('volunteer_events')
      .select([
        'volunteer_events.id',
        'volunteer_events.tenant_id',
        'volunteer_events.name',
        'volunteer_events.description',
        'volunteer_events.location_address',
        'volunteer_events.start_time',
        'volunteer_events.end_time',
        'volunteer_events.capacity',
        'volunteer_events.contact_email',
        'volunteer_events.contact_phone',
        'volunteer_events.is_private',
        'volunteer_events.send_reminder',
        'volunteer_events.slug',
        'volunteer_events.fields',
      ])
      .select((eb) => [
        eb
          .selectFrom('volunteer_shifts')
          .whereRef('volunteer_shifts.event_id', '=', 'volunteer_events.id')
          // Excluding cancelled shifts here is what lets the public signup capacity check
          // (step 5 of the controller's signupVolunteerPublic) hand a freed spot to the next volunteer.
          .where('volunteer_shifts.status', '!=', 'cancelled')
          .select(({ fn }) => [fn.count<string>('volunteer_shifts.id').as('volunteers_count')])
          .as('volunteers_count'),
      ])
      .where('volunteer_events.tenant_id', '=', tenantId)
      .where('volunteer_events.slug', '=', slug)
      .executeTakeFirst();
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
    if (!event) throw new NotFoundError('We couldn’t find that shift. It may have been deleted.');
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
      .select(({ fn }) => fn.count<string>('id').as('taken'))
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

  /** Delete one shift. Returns the id of the event it belonged to, or null when there was no such shift. */
  public async deleteShift(
    input: { tenant_id: string; id: string },
    trx?: Transaction<Models>,
  ): Promise<string | null> {
    const db = trx || this.db;
    const res = await db
      .deleteFrom('volunteer_shifts')
      .where('tenant_id', '=', input.tenant_id)
      .where('id', '=', input.id)
      .returning('event_id')
      .executeTakeFirst();
    return res ? String(res.event_id) : null;
  }

  /** The shifts a person signed up for and their outings with the canvassing app, newest first. */
  public async getHistoryForPerson(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;
    const shifts = await db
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
    const outings = await db
      .selectFrom('canvass_shifts')
      .leftJoin('turfs', (join) =>
        join.onRef('turfs.id', '=', 'canvass_shifts.turf_id').onRef('turfs.tenant_id', '=', 'canvass_shifts.tenant_id'),
      )
      .select([
        'canvass_shifts.id',
        'canvass_shifts.turf_id',
        'canvass_shifts.started_at',
        'canvass_shifts.ended_at',
        'turfs.name as turf_name',
        sql<number>`round((${outingSeconds} / 3600.0)::numeric, 1)::float8`.as('hours'),
      ])
      .where('canvass_shifts.tenant_id', '=', input.tenant_id)
      .where('canvass_shifts.volunteer_person_id', '=', input.person_id)
      .where(turfInCallersCampaign(input.tenant_id, 'canvass_shifts.turf_id'))
      .orderBy('canvass_shifts.started_at', 'desc')
      .limit(MAX_OUTINGS_SHOWN)
      .execute();
    return [
      ...shifts.map((shift) => ({ ...shift, kind: 'shift' as const })),
      ...outings.map((outing) => ({
        kind: 'canvass' as const,
        id: String(outing.id),
        turf_id: String(outing.turf_id),
        event_name: outing.turf_name ?? 'Canvassing',
        start_time: outing.started_at,
        status: outing.ended_at == null ? ('in_progress' as const) : ('attended' as const),
        hours_worked: outing.hours,
        notes: null,
      })),
    ].sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime());
  }

  /** Attended shifts and canvassing outings together, with the hours of both. */
  public async getVolunteerStats(input: { tenant_id: string; person_id: string }, trx?: Transaction<Models>) {
    const db = trx || this.db;

    const result = await db
      .selectFrom('volunteer_shifts')
      .select(({ fn }) => [fn.count<string>('id').as('shifts_count'), fn.sum<string>('hours_worked').as('total_hours')])
      .where('tenant_id', '=', input.tenant_id)
      .where('person_id', '=', input.person_id)
      .where('status', '=', 'attended')
      .executeTakeFirst();

    const outings = await db
      .selectFrom('canvass_shifts')
      .select([
        sql<string>`count(*)`.as('outings_count'),
        sql<string>`coalesce(sum(${outingSeconds}), 0) / 3600.0`.as('hours'),
      ])
      .where('tenant_id', '=', input.tenant_id)
      .where('volunteer_person_id', '=', input.person_id)
      .where(turfInCallersCampaign(input.tenant_id, 'canvass_shifts.turf_id'))
      .where('ended_at', 'is not', null)
      .executeTakeFirst();

    return {
      shifts_count: Number(result?.shifts_count ?? 0) + Number(outings?.outings_count ?? 0),
      total_hours: Math.round((Number(result?.total_hours ?? 0) + Number(outings?.hours ?? 0)) * 10) / 10,
    };
  }
}
