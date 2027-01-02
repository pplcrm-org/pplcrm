import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import { chunk } from '../../../lib/chunk';
import { knockStands, lastUndoPerDoor } from '../../../lib/standing-knock';
import { turfInCallersCampaign } from '../../../lib/turf-pin';
import type { MapViewportType } from '../../../../../../../libs/common/src';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';
import { doorPosition, isAtTheDoor } from '../../../lib/gis/door-position';

export interface DoorRow {
  household_id: string;
  street_num: string | null;
  street1: string | null;
  /** Unit/suite. Present so the Companion can fold a building's doors into one row. */
  apt: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  lat: number | null;
  lng: number | null;
  walk_order: number | null;
  /** The household asked not to be contacted. */
  do_not_contact: boolean;
}

/**
 * One geocoded door with its knock activity inside a window — the raw input to
 * the §13.3 Coverage map. `conversations`/`attempts` are counted over the range;
 * the controller derives the display status (talked / knocked-no-answer / not
 * yet) and the per-turf boundary hull from these rows.
 */
export interface CoverageDoorRow {
  household_id: string;
  turf_id: string;
  turf_name: string;
  /** The named area of the door's turf, or null when that turf has no area of its own
   *  (cut with no map, or its doors fell outside every area of the map used). */
  boundary_name: string | null;
  lat: number;
  lng: number;
  conversations: number;
  attempts: number;
}

/** One turf's exact coverage counts, aggregated in SQL — see getCoverageTurfStats. */
export interface CoverageTurfStatsRow {
  turf_id: string;
  turf_name: string;
  boundary_name: string | null;
  doors: number;
  conversation: number;
  attempted: number;
  not_yet: number;
}

const CONVERSATION = 'conversation';

/** The doors (households) that belong to a turf. */
export class TurfHouseholdsRepo extends BaseRepository<'turf_households'> {
  constructor() {
    super('turf_households');
  }

  /**
   * Serialise everything that puts doors into turfs in one workspace, until `trx` ends. Cutting and
   * refreshing both read which doors are free and then write; without this, two people doing it at
   * once each see the same doors as free. Call it before that read: under READ COMMITTED the next
   * statement sees whatever the previous holder committed.
   */
  public async lockDoorAssignment(trx: Transaction<Models>, tenant_id: string): Promise<void> {
    await sql`SELECT pg_advisory_xact_lock(hashtext(${`turf-doors:${tenant_id}`}))`.execute(trx);
  }

  /**
   * Which of these households a turf of the same campaign and the same mode already covers. Retired
   * turfs do not count: their doors are free to be cut again.
   *
   * A delivery turf covers a door only while it still carries an undelivered request for it. Once the
   * sign is handed over the door stays on that turf as a record, and a later request from the same
   * house has to be able to go out with another outing.
   */
  public async getCoveredHouseholdIds(
    input: {
      tenant_id: string;
      campaign_id: string;
      mode: 'canvass' | 'gotv' | 'delivery';
      household_ids: readonly string[];
    },
    trx?: Transaction<Models>,
  ): Promise<Set<string>> {
    const covered = new Set<string>();
    for (const ids of chunk(input.household_ids)) {
      const rows = await this.getSelect(trx)
        .innerJoin('turfs', 'turfs.id', 'turf_households.turf_id')
        .where('turf_households.tenant_id', '=', input.tenant_id)
        .where('turfs.tenant_id', '=', input.tenant_id)
        .where('turfs.campaign_id', '=', input.campaign_id)
        .where('turfs.mode', '=', input.mode)
        .where('turfs.status', '!=', 'retired')
        .where('turf_households.household_id', 'in', ids)
        .$if(input.mode === 'delivery', (qb) =>
          qb.where((eb) =>
            eb.exists(
              eb
                .selectFrom('delivery_requests as dr')
                .select('dr.id')
                .where('dr.tenant_id', '=', input.tenant_id)
                .whereRef('dr.turf_id', '=', 'turfs.id')
                .whereRef('dr.household_id', '=', 'turf_households.household_id')
                .where('dr.status', 'in', ['new', 'approved']),
            ),
          ),
        )
        .select('turf_households.household_id')
        .distinct()
        .execute();
      for (const r of rows) covered.add(String(r.household_id));
    }
    return covered;
  }

  /** Which of these households sit in any turf at all: any campaign, any mode, retired included. */
  public async getAssignedHouseholdIds(
    input: { tenant_id: string; household_ids: readonly string[] },
    trx?: Transaction<Models>,
  ): Promise<Set<string>> {
    // Chunked: the candidates are a whole list membership, and one IN-list of 100k ids would
    // exceed the statement's bind-parameter cap. See chunk.ts.
    const assigned = new Set<string>();
    for (const ids of chunk(input.household_ids)) {
      const rows = await this.getSelect(trx)
        .where('tenant_id', '=', input.tenant_id)
        .where('household_id', 'in', ids)
        .select('household_id')
        .distinct()
        .execute();
      for (const r of rows) assigned.add(String(r.household_id));
    }
    return assigned;
  }

  public async getHouseholdIds(
    input: { tenant_id: string; turf_id: string },
    trx?: Transaction<Models>,
  ): Promise<string[]> {
    const rows = await this.getSelect(trx)
      .select('household_id')
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .execute();
    return rows.map((r) => String(r.household_id));
  }

  /**
   * `household_ids` arrive in the cutting engine's snake-sweep order, which IS
   * the suggested walk order — each door's position is stored as `walk_order`
   * (appended after any existing doors on refresh).
   */
  public async addDoors(
    input: { tenant_id: string; turf_id: string; household_ids: string[]; user_id: string },
    trx?: Transaction<Models>,
  ): Promise<void> {
    if (input.household_ids.length === 0) return;
    const maxRow = await this.getSelect(trx)
      .select((eb) => eb.fn.max('walk_order').as('max_order'))
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .executeTakeFirst();
    const offset = Number(maxRow?.max_order ?? 0);
    const rows = input.household_ids.map(
      (hid, i) =>
        ({
          tenant_id: input.tenant_id,
          turf_id: input.turf_id,
          household_id: hid,
          walk_order: offset + i + 1,
          createdby_id: input.user_id,
          updatedby_id: input.user_id,
        }) as OperationDataType<'turf_households', 'insert'>,
    );
    // One INSERT per chunk, never one statement for the whole set: a list refresh can add a
    // universe-sized batch, and 6 bound columns per row hits the 65,535-parameter cap near 10k
    // rows. walk_order is assigned above, before chunking, so the sweep order is preserved
    // across statements. Callers pass `trx` when the whole batch must land atomically.
    for (const rowChunk of chunk(rows, 1000)) {
      await this.getInsert(trx)
        .values(rowChunk)
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
  }

  public async removeDoors(
    input: { tenant_id: string; turf_id: string; household_ids: string[] },
    trx?: Transaction<Models>,
  ): Promise<void> {
    // Chunked for the same reason as addDoors: a refresh against a shrunken list can remove a
    // universe-sized batch in one call.
    for (const ids of chunk(input.household_ids)) {
      await this.getDelete(trx)
        .where('tenant_id', '=', input.tenant_id)
        .where('turf_id', '=', input.turf_id)
        .where('household_id', 'in', ids)
        .execute();
    }
  }

  /** Door list with address + geocode for the Companion and the turf map. */
  public async getDoors(input: { tenant_id: string; turf_id: string }, trx?: Transaction<Models>): Promise<DoorRow[]> {
    const rows = await this.getSelect(trx)
      .innerJoin('households', 'households.id', 'turf_households.household_id')
      .where('turf_households.tenant_id', '=', input.tenant_id)
      .where('turf_households.turf_id', '=', input.turf_id)
      .select([
        'households.id as household_id',
        'households.street_num',
        'households.street1',
        'households.apt',
        'households.city',
        'households.state',
        'households.zip',
        'households.lat',
        'households.lng',
        'households.type',
        'turf_households.walk_order',
        'households.do_not_contact',
      ])
      .orderBy(sql`turf_households.walk_order NULLS LAST`)
      .orderBy('households.id')
      .execute();
    return rows.map((r) => ({
      household_id: String(r.household_id),
      street_num: r.street_num ?? null,
      street1: r.street1 ?? null,
      apt: r.apt ?? null,
      city: r.city ?? null,
      state: r.state ?? null,
      zip: r.zip ?? null,
      ...doorPosition(r),
      walk_order: r.walk_order == null ? null : Number(r.walk_order),
      do_not_contact: r.do_not_contact,
    }));
  }

  /**
   * Every geocoded door that belongs to a turf, with its knock counts inside the
   * window — one row per door. Doors without coordinates can't be mapped, so
   * they're excluded here (the report's numeric tiles still count them). Knocks
   * are left-joined within the range so an un-knocked door still returns a row
   * (its counts are zero → "not yet knocked" once the controller derives status).
   * A result undone within the range does not count.
   *
   * The area a door rolls up under is read from its TURF (`turfs.boundary_name`), not from the
   * household. Two reasons. A turf never spans two areas, so the turf's area is the household's
   * area for every door the cutter placed — the two answers agree. And this report is workspace-
   * wide across every campaign, while a household's areas are one row per boundary map: choosing
   * which of a household's maps to read would need a campaign, and there isn't one here. The turf
   * already recorded which map it was cut against, so the honest answer is on the turf.
   *
   * `view` is the rectangle the coverage map is showing. When it is given, only the doors inside it
   * are read: a campaign that has cut a whole riding into turfs has tens of thousands of doors, and
   * without this every pan of the map re-read and re-counted all of them to draw a few hundred.
   * When it is absent every door in the workspace comes back, which is what the outlines and the
   * by-area roll-up are built from.
   */
  public async getCoverageRows(
    input: { tenant_id: string; from: Date; to: Date; view?: MapViewportType | null },
    trx?: Transaction<Models>,
  ): Promise<CoverageDoorRow[]> {
    const view = input.view ?? null;
    const rows = await this.getSelect(trx)
      .innerJoin('households as h', 'h.id', 'turf_households.household_id')
      .innerJoin('turfs as t', 't.id', 'turf_households.turf_id')
      .leftJoin(lastUndoPerDoor(input.tenant_id, input), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_households.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_households.household_id'),
      )
      .leftJoin('turf_knocks as k', (join) =>
        join
          .onRef('k.turf_id', '=', 'turf_households.turf_id')
          .onRef('k.household_id', '=', 'turf_households.household_id')
          .on('k.tenant_id', '=', input.tenant_id)
          .on('k.knocked_at', '>=', input.from)
          .on('k.knocked_at', '<', input.to)
          .on(knockStands('k')),
      )
      .where('turf_households.tenant_id', '=', input.tenant_id)
      .where(turfInCallersCampaign(input.tenant_id, 'turf_households.turf_id'))
      .where('h.lat', 'is not', null)
      .where('h.lng', 'is not', null)
      .where(isAtTheDoor('h'))
      // The null check is repeated inside the callback because `$if` does not carry the outer one
      // into it; the branch that returns the builder unchanged never runs.
      .$if(view !== null, (qb) =>
        view === null
          ? qb
          : qb
              .where('h.lat', '>=', view.south)
              .where('h.lat', '<=', view.north)
              .where('h.lng', '>=', view.west)
              .where('h.lng', '<=', view.east),
      )
      .groupBy(['turf_households.household_id', 't.id', 't.name', 't.boundary_name', 'h.lat', 'h.lng'])
      .select([
        'turf_households.household_id as household_id',
        't.id as turf_id',
        't.name as turf_name',
        't.boundary_name as boundary_name',
        'h.lat as lat',
        'h.lng as lng',
        sql<string>`COUNT(k.id) FILTER (WHERE k.outcome = ${CONVERSATION})`.as('conversations'),
        sql<string>`COUNT(k.id)`.as('attempts'),
      ])
      .execute();

    return rows.map((r) => ({
      household_id: String(r.household_id),
      turf_id: String(r.turf_id),
      turf_name: String(r.turf_name),
      boundary_name: r.boundary_name ? String(r.boundary_name) : null,
      lat: Number(r.lat),
      lng: Number(r.lng),
      conversations: Number(r.conversations ?? 0),
      attempts: Number(r.attempts ?? 0),
    }));
  }

  /**
   * Per-turf coverage counts, aggregated in SQL — the workspace-wide roll-up used to be built by
   * reading EVERY located door row ({@link getCoverageRows}) and counting in JS, which shipped
   * tens of thousands of rows to count a handful of turfs. One row per turf comes back instead.
   *
   * The status buckets are per DOOR, exactly as the controller derived them from per-door rows:
   * a door counts as `conversation` when any knock in the window was a conversation, `attempted`
   * when it was knocked but never talked to, `not_yet` otherwise. `COUNT(DISTINCT CASE ...)`
   * expresses "distinct doors having at least one such knock" in a single grouping level, so no
   * derived table is needed. Only located doors are counted — the same universe the map draws.
   */
  public async getCoverageTurfStats(
    input: { tenant_id: string; from: Date; to: Date },
    trx?: Transaction<Models>,
  ): Promise<CoverageTurfStatsRow[]> {
    const rows = await this.getSelect(trx)
      .innerJoin('households as h', 'h.id', 'turf_households.household_id')
      .innerJoin('turfs as t', 't.id', 'turf_households.turf_id')
      .leftJoin(lastUndoPerDoor(input.tenant_id, input), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_households.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_households.household_id'),
      )
      .leftJoin('turf_knocks as k', (join) =>
        join
          .onRef('k.turf_id', '=', 'turf_households.turf_id')
          .onRef('k.household_id', '=', 'turf_households.household_id')
          .on('k.tenant_id', '=', input.tenant_id)
          .on('k.knocked_at', '>=', input.from)
          .on('k.knocked_at', '<', input.to)
          .on(knockStands('k')),
      )
      .where('turf_households.tenant_id', '=', input.tenant_id)
      .where(turfInCallersCampaign(input.tenant_id, 'turf_households.turf_id'))
      .where('h.lat', 'is not', null)
      .where('h.lng', 'is not', null)
      .where(isAtTheDoor('h'))
      .groupBy(['t.id', 't.name', 't.boundary_name'])
      .select([
        't.id as turf_id',
        't.name as turf_name',
        't.boundary_name as boundary_name',
        sql<string>`COUNT(DISTINCT turf_households.household_id)`.as('doors'),
        sql<string>`COUNT(DISTINCT CASE WHEN k.outcome = ${CONVERSATION} THEN turf_households.household_id END)`.as(
          'conversation_doors',
        ),
        sql<string>`COUNT(DISTINCT CASE WHEN k.id IS NOT NULL THEN turf_households.household_id END)`.as(
          'knocked_doors',
        ),
      ])
      .execute();

    return rows.map((r) => {
      const doors = Number(r.doors ?? 0);
      const conversation = Number(r.conversation_doors ?? 0);
      const knocked = Number(r.knocked_doors ?? 0);
      return {
        turf_id: String(r.turf_id),
        turf_name: String(r.turf_name),
        boundary_name: r.boundary_name ? String(r.boundary_name) : null,
        doors,
        conversation,
        attempted: knocked - conversation,
        not_yet: doors - knocked,
      };
    });
  }

  /**
   * Just the coordinates of every located door, keyed by turf — what the per-turf outline hulls
   * are computed from when the workspace is too large to draw doors. No knock join and no
   * grouping: this is the cheap remainder once the counts above moved into SQL.
   */
  public async getCoverageHullPoints(
    input: { tenant_id: string },
    trx?: Transaction<Models>,
  ): Promise<{ turf_id: string; lat: number; lng: number }[]> {
    const rows = await this.getSelect(trx)
      .innerJoin('households as h', 'h.id', 'turf_households.household_id')
      .where('turf_households.tenant_id', '=', input.tenant_id)
      .where(turfInCallersCampaign(input.tenant_id, 'turf_households.turf_id'))
      .where('h.lat', 'is not', null)
      .where('h.lng', 'is not', null)
      .where(isAtTheDoor('h'))
      .select(['turf_households.turf_id as turf_id', 'h.lat as lat', 'h.lng as lng'])
      .execute();
    return rows.map((r) => ({ turf_id: String(r.turf_id), lat: Number(r.lat), lng: Number(r.lng) }));
  }

  /**
   * How many located doors sit inside `view` (or in the whole workspace without one). Lets the
   * pan/zoom path decide "too many to draw" from one COUNT instead of fetching every door row
   * with its knock counts and then throwing them away.
   */
  public async countLocatedDoors(
    input: { tenant_id: string; view?: MapViewportType | null },
    trx?: Transaction<Models>,
  ): Promise<number> {
    const view = input.view ?? null;
    const row = await this.getSelect(trx)
      .innerJoin('households as h', 'h.id', 'turf_households.household_id')
      .where('turf_households.tenant_id', '=', input.tenant_id)
      .where(turfInCallersCampaign(input.tenant_id, 'turf_households.turf_id'))
      .where('h.lat', 'is not', null)
      .where('h.lng', 'is not', null)
      .where(isAtTheDoor('h'))
      // Same repeated null check as getCoverageRows: `$if` does not narrow the outer variable.
      .$if(view !== null, (qb) =>
        view === null
          ? qb
          : qb
              .where('h.lat', '>=', view.south)
              .where('h.lat', '<=', view.north)
              .where('h.lng', '>=', view.west)
              .where('h.lng', '<=', view.east),
      )
      .select(({ fn }) => [fn.countAll().as('doors')])
      .executeTakeFirst();
    return Number(row?.doors ?? 0);
  }
}
