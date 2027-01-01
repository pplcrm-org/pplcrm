import type { Transaction } from 'kysely';
import { sql } from 'kysely';

import { BaseRepository } from '../../../lib/base.repo';
import { chunk } from '../../../lib/chunk';
import { HAS_SURVEY_ANSWERS, toSurveyAnswers, type SurveyAnswers } from '../../../lib/door-survey';
import { localDateStartUtc, localDayAndHourReader } from '../../../lib/local-time';
import { CONVERSATION } from '../../../lib/undone-knock';
import { knockStands, lastUndoPerDoor } from '../../../lib/standing-knock';
import { turfInCallersCampaign } from '../../../lib/turf-pin';
import type { Models, OperationDataType } from '../../../../../../../libs/common/src/lib/kysely.models';

export interface TurfProgress {
  attempted: number;
  conversations: number;
  last_knock_at: Date | null;
}

export interface ResponseMix {
  supporter: number;
  undecided: number;
  non_supporter: number;
  not_voting: number;
  already_voted: number;
  reminded: number;
  no_answer: number;
}

export interface FieldReport {
  /** Different doors, here and in every split: a door counts once, however many results were recorded at it. */
  doors: number;
  /** Results recorded. Two residents surveyed at one door are two. */
  results: number;
  conversations: number;
  contactRatePct: number;
  supportIds: number;
  responseMix: ResponseMix;
  /** Visits to hand something over, made or not. In `results`, and in neither 'no answer' nor the contact rate. */
  deliveries: number;
  perDay: { day: string; doors: number; conversations: number; no_answer: number; deliveries: number }[];
  byHour: { hour: number; conversations: number; attempts: number }[];
  byTeam: { team_id: string | null; team_name: string; doors: number; conversations: number; supportIds: number }[];
  topCanvassers: { name: string; doors: number }[];
  /**
   * The same knocks split by what their turf was for. On a GOTV turf 'reminded'
   * is the reminder given and 'already_voted' the ballot found cast, so this is
   * what lets the report say "voters reminded" instead of folding GOTV work into the
   * persuasion numbers. Only modes with knocks in range appear.
   */
  byMode: {
    mode: 'canvass' | 'gotv' | 'delivery';
    doors: number;
    conversations: number;
    supporter: number;
    reminded: number;
    already_voted: number;
  }[];
}

/**
 * One door's knock history inside a turf, rolled up for the turf detail page. Undone results are left
 * out of everything but `last_activity_at`, so a door whose only result was undone has 0 attempts.
 */
export interface DoorActivity {
  attempts: number;
  conversations: number;
  last_outcome: string | null;
  last_response: string | null;
  last_canvasser: string | null;
  last_knocked_at: Date | null;
  /** The last thing recorded at the door, an undo included. */
  last_activity_at: Date;
}

/**
 * What one canvasser did on one turf. Keyed by the name stored on the knock —
 * `turf_knocks` carries `canvasser_name`, not a volunteer id, so this is the only
 * attribution the data actually supports (the field report groups the same way).
 */
export interface CanvasserWork {
  name: string;
  doors: number;
  conversations: number;
  last_knock_at: Date | null;
}

/** The most recent real visit to one door, across every turf in a campaign. */
export interface LastDoorKnock {
  canvasser_name: string | null;
  conversation: boolean;
  knocked_at: Date;
}

/** One survey with something written in it, and who said it. `person_name` is null for a whole household. */
export interface DoorSurvey extends SurveyAnswers {
  household_id: string;
  person_id: string | null;
  person_name: string | null;
  canvasser_name: string | null;
  recorded_at: Date;
}

/** Visits to hand something over. Nobody was asked anything, so they are neither answered nor unanswered. */
const DELIVERY_OUTCOMES = ['delivered', 'undeliverable'] as const;
const isDelivery = (column: string) => sql<boolean>`${sql.ref(column)} IN (${sql.join(DELIVERY_OUTCOMES)})`;

/** Payload bound for the live board's day-of-knocks read, far above any real day. */
const LIVE_KNOCK_EVENTS_CAP = 20_000;

/** One knock as the Live tab consumes it — see `getEventsSince`. */
export interface LiveKnockEvent {
  turf_id: string;
  canvasser_name: string | null;
  household_id: string;
  knocked_at: Date;
  conversation: boolean;
  support_id: boolean;
}

/**
 * The door a knock was at, for counting distinct doors. A knock outlives its household, whose old id
 * then moves to `deleted_household_id` (2026-12-19-f migration).
 */
const DOOR = sql<string>`COALESCE(turf_knocks.household_id, turf_knocks.deleted_household_id)`;

interface KnockCounts {
  conversations: number;
  deliveries: number;
  attempts: number;
}

/** Adds one row's counts, which Postgres returns as strings, to the total kept under `key`. */
function addCounts<K>(totals: Map<K, KnockCounts>, key: K, row: Record<keyof KnockCounts, number | string>): void {
  const total = totals.get(key) ?? { conversations: 0, deliveries: 0, attempts: 0 };
  total.conversations += Number(row.conversations);
  total.deliveries += Number(row.deliveries);
  total.attempts += Number(row.attempts);
  totals.set(key, total);
}

export class TurfKnocksRepo extends BaseRepository<'turf_knocks'> {
  constructor() {
    super('turf_knocks');
  }

  /**
   * Insert a knock, idempotent on the (tenant_id, turf_id, client_knock_id)
   * partial unique index — so an offline Companion re-sending a queued knock
   * never double-counts. Returns the new id, or null if it already existed.
   */
  public async insertIdempotent(
    row: OperationDataType<'turf_knocks', 'insert'>,
    trx?: Transaction<Models>,
  ): Promise<string | null> {
    const inserted = await this.getInsert(trx)
      .values(row)
      .onConflict((oc) =>
        oc.columns(['tenant_id', 'turf_id', 'client_knock_id']).where('client_knock_id', 'is not', null).doNothing(),
      )
      .returning('id')
      .executeTakeFirst();
    return inserted?.id != null ? String(inserted.id) : null;
  }

  /**
   * Derived progress for every turf in the tenant, keyed by turf_id.
   *
   * `attempted` counts the doors the turf has now that have a result nobody undid. A refresh takes
   * doors off a turf and keeps their knocks, and those knocks say nothing about the doors left.
   * `conversations` counts the work done, on doors since removed too; `last_knock_at` counts
   * everything, so a turf somebody is working on reads as in the field.
   */
  public async getProgressByTenant(tenant_id: string, trx?: Transaction<Models>): Promise<Map<string, TurfProgress>> {
    const stands = knockStands('turf_knocks');
    const rows = await this.getSelect(trx)
      .leftJoin(lastUndoPerDoor(tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .leftJoin('turf_households as door', (join) =>
        join
          .onRef('door.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('door.household_id', '=', 'turf_knocks.household_id')
          .on('door.tenant_id', '=', tenant_id),
      )
      .where('turf_knocks.tenant_id', '=', tenant_id)
      .groupBy('turf_knocks.turf_id')
      .select([
        'turf_knocks.turf_id as turf_id',
        sql<string>`COUNT(DISTINCT door.household_id) FILTER (WHERE ${stands})`.as('attempted'),
        sql<string>`COUNT(*) FILTER (WHERE turf_knocks.outcome = ${CONVERSATION} AND ${stands})`.as('conversations'),
        sql<string>`MAX(turf_knocks.knocked_at)`.as('last_knock_at'),
      ])
      .execute();

    const map = new Map<string, TurfProgress>();
    for (const r of rows) {
      map.set(String(r.turf_id), {
        attempted: Number(r.attempted ?? 0),
        conversations: Number(r.conversations ?? 0),
        last_knock_at: r.last_knock_at ? new Date(String(r.last_knock_at)) : null,
      });
    }
    return map;
  }

  /** Doors knocked + conversations + response mix within a window (default: today), undone results left out. */
  public async getWindowSummary(
    input: { tenant_id: string; from: Date; to: Date },
    trx?: Transaction<Models>,
  ): Promise<{ doors: number; conversations: number; responseMix: ResponseMix }> {
    const row = await this.getSelect(trx)
      .leftJoin(lastUndoPerDoor(input.tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .where('turf_knocks.tenant_id', '=', input.tenant_id)
      .where(turfInCallersCampaign(input.tenant_id, 'turf_knocks.turf_id'))
      .where('turf_knocks.knocked_at', '>=', input.from)
      .where('turf_knocks.knocked_at', '<', input.to)
      .where(knockStands('turf_knocks'))
      .select(() => [
        sql<string>`COUNT(DISTINCT ${DOOR})`.as('doors'),
        sql<string>`COUNT(*) FILTER (WHERE outcome = ${CONVERSATION})`.as('conversations'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'supporter')`.as('supporter'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'undecided')`.as('undecided'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'non_supporter')`.as('non_supporter'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'not_voting')`.as('not_voting'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'already_voted')`.as('already_voted'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'reminded')`.as('reminded'),
        sql<string>`COUNT(*) FILTER (WHERE outcome <> ${CONVERSATION} AND NOT ${isDelivery('outcome')})`.as(
          'no_answer',
        ),
      ])
      .executeTakeFirst();

    return {
      doors: Number(row?.doors ?? 0),
      conversations: Number(row?.conversations ?? 0),
      responseMix: {
        supporter: Number(row?.supporter ?? 0),
        undecided: Number(row?.undecided ?? 0),
        non_supporter: Number(row?.non_supporter ?? 0),
        not_voting: Number(row?.not_voting ?? 0),
        already_voted: Number(row?.already_voted ?? 0),
        reminded: Number(row?.reminded ?? 0),
        no_answer: Number(row?.no_answer ?? 0),
      },
    };
  }

  /**
   * The latest knock per (household, person) in a turf — the raw material the
   * Companion payload derives door/person state from. `person_id` null rows are
   * door-level, and a door can have two: its latest outcome or undo, and its latest
   * household survey, which an outcome recorded after it does not replace. Only survey fields
   * that are safe to echo back are selected — never notes or contact info
   * (payload minimization, spec §2).
   */
  public async getCompanionState(
    input: { tenant_id: string; turf_id: string },
    trx?: Transaction<Models>,
  ): Promise<
    {
      id: string;
      household_id: string;
      person_id: string | null;
      knocked_at: Date;
      outcome: string;
      response: string | null;
      issues: string[];
      wants_volunteer: boolean;
      wants_yard_sign: boolean;
      set_dnc: boolean;
      subscribe: boolean;
    }[]
  > {
    const isHouseholdSurvey = sql<boolean>`(person_id IS NULL AND outcome = ${sql.lit(CONVERSATION)})`;
    const rows = await this.getSelect(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('household_id', 'is not', null)
      .distinctOn(['household_id', 'person_id', isHouseholdSurvey])
      .orderBy('household_id')
      .orderBy('person_id')
      .orderBy(isHouseholdSurvey)
      .orderBy('knocked_at', 'desc')
      // A result and its undo can carry the same time.
      .orderBy('id', 'desc')
      .select([
        'id',
        'household_id',
        'person_id',
        'knocked_at',
        'outcome',
        'response',
        'issues',
        'wants_volunteer',
        'wants_yard_sign',
        'set_dnc',
        'subscribe',
      ])
      .execute();
    return rows.map((r) => ({
      id: String(r.id),
      household_id: String(r.household_id),
      person_id: r.person_id == null ? null : String(r.person_id),
      knocked_at: new Date(r.knocked_at),
      outcome: String(r.outcome),
      response: r.response == null ? null : String(r.response),
      issues: Array.isArray(r.issues) ? r.issues.map(String) : [],
      wants_volunteer: Boolean(r.wants_volunteer),
      wants_yard_sign: Boolean(r.wants_yard_sign),
      set_dnc: Boolean(r.set_dnc),
      subscribe: Boolean(r.subscribe),
    }));
  }

  /**
   * The most recent visit to each of these doors, campaign-wide and inside a window.
   *
   * Deliberately NOT scoped to one turf: the volunteer standing at the door cares that
   * somebody came, not which turf they were holding when they came. It IS scoped to one
   * campaign, because a door canvassed for a different race is a different conversation
   * and saying otherwise would put another campaign's work on this screen.
   *
   * An undone result and the `cleared` marker that undid it are both excluded: showing either
   * as a visit would tell a volunteer someone was here when the record says the opposite.
   */
  public async getLastKnockByHousehold(
    input: { tenant_id: string; campaign_id: string; household_ids: string[]; since: Date },
    trx?: Transaction<Models>,
  ): Promise<Map<string, LastDoorKnock>> {
    const map = new Map<string, LastDoorKnock>();
    // Chunked: a list refresh on an unmapped turf can grow one to universe size, and this walk
    // over its doors must degrade to more queries — not a failed statement. DISTINCT ON stays
    // correct per chunk because chunks never share a household. See chunk.ts.
    for (const ids of chunk(input.household_ids)) {
      const rows = await this.getSelect(trx)
        .innerJoin('turfs', 'turfs.id', 'turf_knocks.turf_id')
        .leftJoin(lastUndoPerDoor(input.tenant_id), (join) =>
          join
            .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
            .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
        )
        .where('turf_knocks.tenant_id', '=', input.tenant_id)
        .where('turfs.tenant_id', '=', input.tenant_id)
        .where('turfs.campaign_id', '=', input.campaign_id)
        .where('turf_knocks.household_id', 'in', ids)
        .where('turf_knocks.knocked_at', '>=', input.since)
        .where(knockStands('turf_knocks'))
        .distinctOn('turf_knocks.household_id')
        .orderBy('turf_knocks.household_id')
        .orderBy('turf_knocks.knocked_at', 'desc')
        .orderBy('turf_knocks.id', 'desc')
        .select([
          'turf_knocks.household_id as household_id',
          'turf_knocks.canvasser_name as canvasser_name',
          'turf_knocks.outcome as outcome',
          'turf_knocks.knocked_at as knocked_at',
        ])
        .execute();

      for (const r of rows) {
        map.set(String(r.household_id), {
          canvasser_name: r.canvasser_name == null ? null : String(r.canvasser_name),
          conversation: String(r.outcome) === CONVERSATION,
          knocked_at: new Date(String(r.knocked_at)),
        });
      }
    }
    return map;
  }

  /** Last outcome per household in a turf, for door-list / map colouring. */
  public async getLastOutcomeByHousehold(
    input: { tenant_id: string; turf_id: string },
    trx?: Transaction<Models>,
  ): Promise<Map<string, string>> {
    const rows = await this.getSelect(trx)
      .where('tenant_id', '=', input.tenant_id)
      .where('turf_id', '=', input.turf_id)
      .where('household_id', 'is not', null)
      .groupBy('household_id')
      .select(['household_id', sql<string>`(ARRAY_AGG(outcome ORDER BY knocked_at DESC))[1]`.as('last_outcome')])
      .execute();
    const map = new Map<string, string>();
    for (const r of rows) map.set(String(r.household_id), String(r.last_outcome));
    return map;
  }

  /**
   * Every knocked door in one turf, rolled up: how many times it was tried, how
   * many of those were conversations, and what the most recent visit was. Doors
   * with no knock simply have no entry — the caller pairs this with the turf's
   * door list, so absence, or 0 attempts, reads as "not yet knocked".
   */
  public async getDoorActivity(
    input: { tenant_id: string; turf_id: string },
    trx?: Transaction<Models>,
  ): Promise<Map<string, DoorActivity>> {
    const stands = knockStands('turf_knocks');
    const latest = <T>(column: string) =>
      sql<T>`(ARRAY_AGG(${sql.ref(`turf_knocks.${column}`)}
        ORDER BY turf_knocks.knocked_at DESC, turf_knocks.id DESC) FILTER (WHERE ${stands}))[1]`;
    const rows = await this.getSelect(trx)
      .leftJoin(lastUndoPerDoor(input.tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .where('turf_knocks.tenant_id', '=', input.tenant_id)
      .where('turf_knocks.turf_id', '=', input.turf_id)
      .where('turf_knocks.household_id', 'is not', null)
      .groupBy('turf_knocks.household_id')
      .select([
        'turf_knocks.household_id as household_id',
        sql<string>`COUNT(*) FILTER (WHERE ${stands})`.as('attempts'),
        sql<string>`COUNT(*) FILTER (WHERE turf_knocks.outcome = ${CONVERSATION} AND ${stands})`.as('conversations'),
        latest<string | null>('outcome').as('last_outcome'),
        latest<string | null>('response').as('last_response'),
        latest<string | null>('canvasser_name').as('last_canvasser'),
        latest<Date | null>('knocked_at').as('last_knocked_at'),
        sql<string>`MAX(turf_knocks.knocked_at)`.as('last_activity_at'),
      ])
      .execute();

    const map = new Map<string, DoorActivity>();
    for (const r of rows) {
      map.set(String(r.household_id), {
        attempts: Number(r.attempts ?? 0),
        conversations: Number(r.conversations ?? 0),
        last_outcome: r.last_outcome == null ? null : String(r.last_outcome),
        last_response: r.last_response == null ? null : String(r.last_response),
        last_canvasser: r.last_canvasser == null ? null : String(r.last_canvasser),
        last_knocked_at: r.last_knocked_at ? new Date(String(r.last_knocked_at)) : null,
        last_activity_at: new Date(String(r.last_activity_at)),
      });
    }
    return map;
  }

  /**
   * The surveys of one turf in which a volunteer wrote a note or ticked an issue, newest first, undone
   * ones left out. For staff only: notes never go to a phone.
   */
  public async getSurveysWithNotes(
    input: { tenant_id: string; turf_id: string },
    trx?: Transaction<Models>,
  ): Promise<DoorSurvey[]> {
    const rows = await this.getSelect(trx)
      .leftJoin(lastUndoPerDoor(input.tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .leftJoin('persons', (join) =>
        join.onRef('persons.id', '=', 'turf_knocks.person_id').on('persons.tenant_id', '=', input.tenant_id),
      )
      .where('turf_knocks.tenant_id', '=', input.tenant_id)
      .where('turf_knocks.turf_id', '=', input.turf_id)
      .where('turf_knocks.household_id', 'is not', null)
      .where('turf_knocks.outcome', '=', CONVERSATION)
      .where(knockStands('turf_knocks'))
      .where(HAS_SURVEY_ANSWERS)
      .orderBy('turf_knocks.knocked_at', 'desc')
      .orderBy('turf_knocks.id', 'desc')
      .select([
        'turf_knocks.household_id',
        'turf_knocks.person_id',
        'turf_knocks.canvasser_name',
        'turf_knocks.knocked_at',
        'turf_knocks.notes',
        'turf_knocks.issues',
        'persons.first_name',
        'persons.last_name',
      ])
      .execute();
    return rows.map((r) => ({
      household_id: String(r.household_id),
      person_id: r.person_id == null ? null : String(r.person_id),
      person_name:
        r.person_id == null ? null : [r.first_name, r.last_name].filter(Boolean).join(' ') || 'Unnamed person',
      canvasser_name: r.canvasser_name,
      recorded_at: new Date(r.knocked_at),
      ...toSurveyAnswers(r),
    }));
  }

  /**
   * Every real knock since `since`, flat — the Live tab's raw material. The controller
   * groups these per shift by (turf_id, canvasser_name, time window), which is the only
   * attribution `turf_knocks` supports (knocks carry a name, not a volunteer id).
   * Undone results and their `cleared` markers are excluded: neither is a visit. Capped
   * defensively; a workspace's single day of knocking sits far below the cap.
   */
  public async getEventsSince(
    input: { tenant_id: string; since: Date },
    trx?: Transaction<Models>,
  ): Promise<LiveKnockEvent[]> {
    const rows = await this.getSelect(trx)
      .leftJoin(lastUndoPerDoor(input.tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .select([
        'turf_knocks.turf_id',
        'turf_knocks.canvasser_name',
        DOOR.as('door_id'),
        'turf_knocks.knocked_at',
        'turf_knocks.outcome',
        'turf_knocks.response',
      ])
      .where('turf_knocks.tenant_id', '=', input.tenant_id)
      .where('turf_knocks.knocked_at', '>=', input.since)
      .where(knockStands('turf_knocks'))
      .orderBy('turf_knocks.knocked_at', 'asc')
      .limit(LIVE_KNOCK_EVENTS_CAP)
      .execute();
    return rows.map((r) => ({
      turf_id: String(r.turf_id),
      canvasser_name: r.canvasser_name == null ? null : String(r.canvasser_name),
      household_id: String(r.door_id),
      // Not String()-round-tripped: that truncates milliseconds, and a knock landing in
      // the same second its shift opened would fall just outside the shift's window.
      knocked_at: new Date(r.knocked_at),
      conversation: String(r.outcome) === CONVERSATION,
      support_id: r.response === 'supporter',
    }));
  }

  /**
   * Per-canvasser work on one turf. `doors` counts distinct households so a
   * volunteer who tried the same door twice isn't credited twice. An undone result
   * counts for nothing, as in the turf's own progress, but it still moves `last_knock_at`,
   * so someone whose every result was undone stays listed with 0 doors.
   */
  public async getCanvasserWork(
    input: { tenant_id: string; turf_id: string },
    trx?: Transaction<Models>,
  ): Promise<CanvasserWork[]> {
    const stands = knockStands('turf_knocks');
    const rows = await this.getSelect(trx)
      .leftJoin(lastUndoPerDoor(input.tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .where('turf_knocks.tenant_id', '=', input.tenant_id)
      .where('turf_knocks.turf_id', '=', input.turf_id)
      .where('turf_knocks.canvasser_name', 'is not', null)
      .groupBy('turf_knocks.canvasser_name')
      .select([
        'turf_knocks.canvasser_name as name',
        sql<string>`COUNT(DISTINCT ${DOOR}) FILTER (WHERE ${stands})`.as('doors'),
        sql<string>`COUNT(*) FILTER (WHERE turf_knocks.outcome = ${CONVERSATION} AND ${stands})`.as('conversations'),
        sql<string>`MAX(turf_knocks.knocked_at)`.as('last_knock_at'),
      ])
      .execute();

    return rows.map((r) => ({
      name: String(r.name),
      doors: Number(r.doors ?? 0),
      conversations: Number(r.conversations ?? 0),
      last_knock_at: r.last_knock_at ? new Date(String(r.last_knock_at)) : null,
    }));
  }

  /** Full field-report aggregation over a window, joined to teams via assignments. Undone results are left out. */
  public async getFieldReport(
    input: { tenant_id: string; from: Date; to: Date; time_zone: string },
    trx?: Transaction<Models>,
  ): Promise<FieldReport> {
    const tenant_id = input.tenant_id;
    // Someone limited to one campaign gets that campaign's knocks only (§15). All three queries
    // below need it: the totals, the split by team and the split by mode.
    const inCampaign = turfInCallersCampaign(tenant_id, 'turf_knocks.turf_id');
    const base = this.getSelect(trx)
      .leftJoin(lastUndoPerDoor(tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .where('turf_knocks.tenant_id', '=', tenant_id)
      .where(inCampaign)
      .where('turf_knocks.knocked_at', '>=', input.from)
      .where('turf_knocks.knocked_at', '<', input.to)
      .where(knockStands('turf_knocks'));

    const totals = await base
      .select(() => [
        sql<string>`COUNT(DISTINCT ${DOOR})`.as('doors'),
        sql<string>`COUNT(*)`.as('attempts'),
        sql<string>`COUNT(*) FILTER (WHERE outcome = ${CONVERSATION})`.as('conversations'),
        sql<string>`COUNT(*) FILTER (WHERE ${isDelivery('outcome')})`.as('deliveries'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'supporter')`.as('supporter'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'undecided')`.as('undecided'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'non_supporter')`.as('non_supporter'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'not_voting')`.as('not_voting'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'already_voted')`.as('already_voted'),
        sql<string>`COUNT(*) FILTER (WHERE response = 'reminded')`.as('reminded'),
      ])
      .executeTakeFirst();

    // Counted per quarter of an hour, then added up by the date and hour on the workspace's own clock.
    // Every zone in use is a whole number of quarter hours from UTC, so no quarter spans two hours.
    const perQuarterHour = await base
      .groupBy(sql.ref('quarter'))
      .orderBy(sql.ref('quarter'))
      .select(() => [
        sql<Date>`date_bin('15 minutes', turf_knocks.knocked_at, TIMESTAMPTZ '2000-01-01 00:00:00+00')`.as('quarter'),
        sql<string>`COUNT(*) FILTER (WHERE outcome = ${CONVERSATION})`.as('conversations'),
        sql<string>`COUNT(*) FILTER (WHERE ${isDelivery('outcome')})`.as('deliveries'),
        sql<string>`COUNT(*)`.as('attempts'),
      ])
      .execute();
    const localTime = localDayAndHourReader(input.time_zone);
    const byDay = new Map<string, KnockCounts>();
    const byHour = new Map<number, KnockCounts>();
    for (const row of perQuarterHour) {
      const { day, hour } = localTime(row.quarter);
      addCounts(byDay, day, row);
      addCounts(byHour, hour, row);
    }
    // The starts of the days that have results, so `width_bucket` gives a result's place among them, from 1.
    const dayStarts = [...byDay.keys()].map((day) => {
      const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
      return localDateStartUtc(year, month, date, input.time_zone).toISOString();
    });
    const doorsPerDay =
      dayStarts.length === 0
        ? []
        : await base
            .select([
              sql<number>`width_bucket(turf_knocks.knocked_at, ${dayStarts}::timestamptz[])`.as('day'),
              sql<string>`COUNT(DISTINCT ${DOOR})`.as('doors'),
            ])
            .groupBy(sql`1`)
            .execute();
    const doorsByDay = new Map(doorsPerDay.map((row) => [Number(row.day), Number(row.doors)]));

    // One team per turf, deliberately via a DISTINCT ON subquery rather than a plain
    // join on turf_assignments. A turf accumulates one row per assignment ever made
    // (revoked ones are kept for history) and can now hold several active volunteers
    // at once, so joining the table directly multiplies every knock by the number of
    // assignment rows on its turf — the counts below would silently inflate.
    const byTeamRows = await this.getSelect(trx)
      .leftJoin(
        (eb) =>
          eb
            .selectFrom('turf_assignments')
            .select(['turf_id', 'team_id'])
            .distinctOn('turf_id')
            .where('tenant_id', '=', tenant_id)
            .where('status', '=', 'active')
            .orderBy('turf_id')
            .orderBy('assigned_at', 'desc')
            .as('ta'),
        (join) => join.onRef('ta.turf_id', '=', 'turf_knocks.turf_id'),
      )
      .leftJoin('teams', 'teams.id', 'ta.team_id')
      .leftJoin(lastUndoPerDoor(tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .where('turf_knocks.tenant_id', '=', tenant_id)
      .where(inCampaign)
      .where('turf_knocks.knocked_at', '>=', input.from)
      .where('turf_knocks.knocked_at', '<', input.to)
      .where(knockStands('turf_knocks'))
      .groupBy(['ta.team_id', 'teams.name'])
      .select([
        'ta.team_id as team_id',
        'teams.name as team_name',
        sql<string>`COUNT(DISTINCT ${DOOR})`.as('doors'),
        sql<string>`COUNT(*) FILTER (WHERE turf_knocks.outcome = ${CONVERSATION})`.as('conversations'),
        sql<string>`COUNT(*) FILTER (WHERE turf_knocks.response = 'supporter')`.as('support_ids'),
      ])
      .execute();

    const topRows = await base
      .where('canvasser_name', 'is not', null)
      .groupBy('canvasser_name')
      .orderBy(sql`COUNT(DISTINCT ${DOOR})`, 'desc')
      .limit(10)
      .select(['canvasser_name as name', sql<string>`COUNT(DISTINCT ${DOOR})`.as('doors')])
      .execute();

    // The knocks split by their turf's mode. INNER join on purpose: a knock whose turf
    // was deleted has no mode to file it under, and inventing 'canvass' for it here
    // would make this table disagree with itself.
    const byModeRows = await this.getSelect(trx)
      .innerJoin('turfs', 'turfs.id', 'turf_knocks.turf_id')
      .leftJoin(lastUndoPerDoor(tenant_id), (join) =>
        join
          .onRef('last_undo.turf_id', '=', 'turf_knocks.turf_id')
          .onRef('last_undo.household_id', '=', 'turf_knocks.household_id'),
      )
      .where('turf_knocks.tenant_id', '=', tenant_id)
      .where('turfs.tenant_id', '=', tenant_id)
      .where(inCampaign)
      .where('turf_knocks.knocked_at', '>=', input.from)
      .where('turf_knocks.knocked_at', '<', input.to)
      .where(knockStands('turf_knocks'))
      .groupBy('turfs.mode')
      .select([
        'turfs.mode as mode',
        sql<string>`COUNT(DISTINCT ${DOOR})`.as('doors'),
        sql<string>`COUNT(*) FILTER (WHERE turf_knocks.outcome = ${CONVERSATION})`.as('conversations'),
        sql<string>`COUNT(*) FILTER (WHERE turf_knocks.response = 'supporter')`.as('supporter'),
        sql<string>`COUNT(*) FILTER (WHERE turf_knocks.response = 'reminded')`.as('reminded'),
        sql<string>`COUNT(*) FILTER (WHERE turf_knocks.response = 'already_voted')`.as('already_voted'),
      ])
      .execute();

    const attempts = Number(totals?.attempts ?? 0);
    const conversations = Number(totals?.conversations ?? 0);
    const deliveries = Number(totals?.deliveries ?? 0);
    // The visits at which somebody could have answered a question.
    const canvassed = attempts - deliveries;
    const supporters = Number(totals?.supporter ?? 0);

    return {
      doors: Number(totals?.doors ?? 0),
      results: attempts,
      conversations,
      deliveries,
      contactRatePct: canvassed > 0 ? Math.round((conversations / canvassed) * 100) : 0,
      supportIds: supporters,
      responseMix: {
        supporter: supporters,
        undecided: Number(totals?.undecided ?? 0),
        non_supporter: Number(totals?.non_supporter ?? 0),
        not_voting: Number(totals?.not_voting ?? 0),
        already_voted: Number(totals?.already_voted ?? 0),
        reminded: Number(totals?.reminded ?? 0),
        no_answer: canvassed - conversations,
      },
      // Already in date order, because the quarter hours were read in time order.
      perDay: [...byDay].map(([day, c], i) => ({
        day,
        doors: doorsByDay.get(i + 1) ?? 0,
        conversations: c.conversations,
        no_answer: c.attempts - c.deliveries - c.conversations,
        deliveries: c.deliveries,
      })),
      // Shown as "When doors answer", so an hour with deliveries only is left out.
      byHour: [...byHour]
        .map(([hour, c]) => ({ hour, conversations: c.conversations, attempts: c.attempts - c.deliveries }))
        .filter((h) => h.attempts > 0)
        .sort((a, b) => a.hour - b.hour),
      byTeam: byTeamRows.map((r) => ({
        team_id: r.team_id == null ? null : String(r.team_id),
        team_name: r.team_name ? String(r.team_name) : 'Unassigned',
        doors: Number(r.doors ?? 0),
        conversations: Number(r.conversations ?? 0),
        supportIds: Number(r.support_ids ?? 0),
      })),
      topCanvassers: topRows.map((r) => ({ name: String(r.name), doors: Number(r.doors ?? 0) })),
      byMode: byModeRows.map((r) => ({
        // Tolerant narrowing, same as the turf reads: an unknown stored value files as canvass.
        mode: r.mode === 'gotv' || r.mode === 'delivery' ? r.mode : ('canvass' as const),
        doors: Number(r.doors ?? 0),
        conversations: Number(r.conversations ?? 0),
        supporter: Number(r.supporter ?? 0),
        reminded: Number(r.reminded ?? 0),
        already_voted: Number(r.already_voted ?? 0),
      })),
    };
  }
}
