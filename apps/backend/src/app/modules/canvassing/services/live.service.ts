import type { LocationPrecision, IAuthKeyPayload } from '../../../../../../../libs/common/src';
import { KNOCK_TAPE_SLOT_MS, decimatePath, knockTape, nearestPoint } from '../../../../../../../libs/common/src';
import { loadTenantTimeZone, localHourTodayUtc, localMidnightUtc } from '../../../lib/local-time';
import type { ShiftRow } from '../repositories/canvass-shifts.repo';
import type { LiveKnockEvent } from '../repositories/turf-knocks.repo';
import type {
  LiveTurfStatus,
  LiveCanvasser,
  LiveWrappedShift,
  LiveTurf,
  CanvassLive,
  PersonCanvassLive,
  TurfLive,
} from '../types';
import { type CanvassingDeps, CanvassingService } from './canvassing-service.base';
import { type TurfLookupsService, precisionOf, turfIsFinished, turfWaitsForCanvasser } from './turf-lookups.service';

/** The live board's knock tape begins at 3 PM on the workspace's clock unless someone started earlier. */
const TAPE_START_HOUR = 15;

/** The Live tab: who is out now, where, and what each shift has done. */
export class LiveService extends CanvassingService {
  constructor(
    deps: CanvassingDeps,
    private readonly lookups: TurfLookupsService,
  ) {
    super(deps);
  }

  // ------------------------------------------------------------- live ------

  /**
   * Everything the Live tab renders, in one read. All geometry happens server-side —
   * paths are decimated, the knock tape is bucketed, nearest-crew distances are
   * computed — so the client draws exactly what it is sent and derives nothing.
   *
   * Deliberately read-only and inference-free (§ privacy rules): it reports last-seen
   * times and lets the organizer judge. No flags, no alerts, no off-turf detection.
   */
  public async getLive(auth: IAuthKeyPayload): Promise<CanvassLive> {
    const tenant_id = auth.tenant_id;
    await this.shifts.closeStale(tenant_id);
    const now = new Date();
    const timeZone = await loadTenantTimeZone(this.knocks.db, tenant_id);
    const midnight = localMidnightUtc(now, timeZone);

    const [open, wrapped, turfRows, progress, events, precisions, lastEnded, rosters] = await Promise.all([
      this.shifts.openShifts(tenant_id),
      this.shifts.wrappedSince({ tenant_id, since: midnight }),
      this.turfsRepo().getTurfs(tenant_id),
      this.knocks.getProgressByTenant(tenant_id),
      this.knocks.getEventsSince({ tenant_id, since: midnight }),
      this.lookups.locationPrecisionByCampaign(tenant_id),
      this.shifts.lastEndedAt(tenant_id),
      this.assignments.canvassersByTurf({ tenant_id }),
    ]);

    const turfNames = new Map(turfRows.map((t) => [t.id, t.name]));
    const tapeStart = this.tapeWindowStart(now, timeZone, [...open, ...wrapped]);
    const grouped = groupKnockEvents(events);

    const canvassers: LiveCanvasser[] = [];
    for (const shift of open) {
      canvassers.push(await this.toLiveCanvasser(tenant_id, shift, grouped, precisions, turfNames, tapeStart, now));
    }
    const wrappedRows: LiveWrappedShift[] = wrapped.map((shift) =>
      this.toLiveWrapped(shift, grouped, turfNames, tapeStart, now),
    );

    // One dot per open shift for nearest-crew distances. The shift's own last-ping mirror
    // is used (never exposed raw), so this works under turf precision too — only a rounded
    // distance ever leaves the server.
    const crewPositions = open
      .filter((s) => s.last_lat != null && s.last_lng != null)
      .map((s) => ({ lat: Number(s.last_lat), lng: Number(s.last_lng), name: s.canvasser_name }));
    const walkingTurfs = new Set(open.map((s) => s.turf_id));
    const knockedToday = new Set(events.map((e) => e.turf_id));

    const turfs: LiveTurf[] = turfRows
      .filter((t) => t.status !== 'retired')
      .map((t) => {
        const attempted = progress.get(t.id)?.attempted ?? 0;
        const hasCanvassers = (rosters.get(t.id) ?? []).length > 0;
        const turf = { status: t.status, door_count: t.door_count, attempted, hasCanvassers };
        let status: LiveTurfStatus;
        if (turfIsFinished(turf)) status = 'finished';
        else if (turfWaitsForCanvasser(turf)) status = 'waiting';
        else if (walkingTurfs.has(t.id)) status = 'walking';
        else if (knockedToday.has(t.id)) status = 'paused';
        else status = 'not_started';
        let nearest_crew: LiveTurf['nearest_crew'] = null;
        if (!walkingTurfs.has(t.id) && t.centroid_lat != null && t.centroid_lng != null && crewPositions.length > 0) {
          const found = nearestPoint({ lat: Number(t.centroid_lat), lng: Number(t.centroid_lng) }, crewPositions);
          const crew = found ? crewPositions[found.index] : undefined;
          if (found && crew) nearest_crew = { name: crew.name, distance_m: Math.round(found.meters) };
        }
        return {
          id: t.id,
          name: t.name,
          centroid_lat: t.centroid_lat,
          centroid_lng: t.centroid_lng,
          door_count: t.door_count,
          attempted,
          status,
          nearest_crew,
        };
      });

    return {
      as_of: now.toISOString(),
      tape_start: tapeStart.toISOString(),
      out_now: open.length,
      last_shift_ended_at: lastEnded ? lastEnded.toISOString() : null,
      canvassers,
      wrapped: wrappedRows,
      turfs,
    };
  }

  /** The person page's canvassing block: the open shift (if any) plus today's figures. */
  public async getPersonLive(auth: IAuthKeyPayload, personId: string): Promise<PersonCanvassLive> {
    const tenant_id = auth.tenant_id;
    await this.shifts.closeStale(tenant_id);
    const now = new Date();
    const timeZone = await loadTenantTimeZone(this.knocks.db, tenant_id);
    const midnight = localMidnightUtc(now, timeZone);

    const [open, wrapped, events, precisions] = await Promise.all([
      this.shifts.openShifts(tenant_id),
      this.shifts.wrappedSince({ tenant_id, since: midnight }),
      this.knocks.getEventsSince({ tenant_id, since: midnight }),
      this.lookups.locationPrecisionByCampaign(tenant_id),
    ]);

    const grouped = groupKnockEvents(events);
    const mine = [...open, ...wrapped].filter((s) => s.volunteer_person_id === personId);
    const households = new Set<string>();
    let conversations = 0;
    let supportIds = 0;
    let distance = 0;
    for (const shift of mine) {
      const work = shiftWorkOf(shift, grouped, now);
      for (const id of work.households) households.add(id);
      conversations += work.conversations;
      supportIds += work.support_ids;
      distance += shift.distance_walked_m;
    }

    const openShift = open.find((s) => s.volunteer_person_id === personId) ?? null;
    let openBlock: PersonCanvassLive['open'] = null;
    if (openShift) {
      const precision = precisionOf(precisions, openShift.campaign_id);
      const { position, path } = await this.shiftGeometry(tenant_id, openShift, precision);
      const turf = await this.turfsRepo().getTurfCore({ tenant_id, id: openShift.turf_id });
      openBlock = {
        shift_id: openShift.id,
        turf_id: openShift.turf_id,
        turf_name: turf?.name ?? 'Turf',
        started_at: openShift.started_at.toISOString(),
        last_ping_at: openShift.last_ping_at?.toISOString() ?? null,
        location_state: openShift.location_state,
        precision,
        position,
        path,
      };
    }

    return {
      open: openBlock,
      today: {
        doors: households.size,
        conversations,
        support_ids: supportIds,
        distance_m: Math.round(distance),
      },
    };
  }

  /** The turf page's "On this turf now" block. */
  public async getTurfLive(auth: IAuthKeyPayload, turfId: string): Promise<TurfLive> {
    const tenant_id = auth.tenant_id;
    await this.shifts.closeStale(tenant_id);
    const now = new Date();
    const timeZone = await loadTenantTimeZone(this.knocks.db, tenant_id);
    const midnight = localMidnightUtc(now, timeZone);

    const [open, wrapped, events, precisions, turf] = await Promise.all([
      this.shifts.openShifts(tenant_id),
      this.shifts.wrappedSince({ tenant_id, since: midnight }),
      this.knocks.getEventsSince({ tenant_id, since: midnight }),
      this.lookups.locationPrecisionByCampaign(tenant_id),
      this.turfsRepo().getTurfCore({ tenant_id, id: turfId }),
    ]);

    const turfNames = new Map<string, string>([[turfId, turf?.name ?? 'Turf']]);
    const grouped = groupKnockEvents(events);
    const openHere = open.filter((s) => s.turf_id === turfId);
    const wrappedHere = wrapped.filter((s) => s.turf_id === turfId);
    const tapeStart = this.tapeWindowStart(now, timeZone, [...openHere, ...wrappedHere]);

    const nowRows: LiveCanvasser[] = [];
    for (const shift of openHere) {
      nowRows.push(await this.toLiveCanvasser(tenant_id, shift, grouped, precisions, turfNames, tapeStart, now));
    }
    return {
      now: nowRows,
      earlier: wrappedHere.map((s) => this.toLiveWrapped(s, grouped, turfNames, tapeStart, now)),
    };
  }

  /** One open shift → its live row, geometry included (and omitted under turf precision). */
  private async toLiveCanvasser(
    tenant_id: string,
    shift: ShiftRow,
    grouped: Map<string, LiveKnockEvent[]>,
    precisions: Map<string, LocationPrecision>,
    turfNames: Map<string, string>,
    tapeStart: Date,
    now: Date,
  ): Promise<LiveCanvasser> {
    const work = shiftWorkOf(shift, grouped, now);
    const precision = precisionOf(precisions, shift.campaign_id);
    const { position, path } = await this.shiftGeometry(tenant_id, shift, precision);
    return {
      shift_id: shift.id,
      person_id: shift.volunteer_person_id,
      name: shift.canvasser_name,
      turf_id: shift.turf_id,
      turf_name: turfNames.get(shift.turf_id) ?? 'Turf',
      started_at: shift.started_at.toISOString(),
      last_ping_at: shift.last_ping_at?.toISOString() ?? null,
      location_state: shift.location_state,
      precision,
      position,
      path,
      doors: work.households.size,
      conversations: work.conversations,
      distance_m: Math.round(shift.distance_walked_m),
      tape: knockTape(work.times, tapeStart, now),
    };
  }

  private toLiveWrapped(
    shift: ShiftRow,
    grouped: Map<string, LiveKnockEvent[]>,
    turfNames: Map<string, string>,
    tapeStart: Date,
    now: Date,
  ): LiveWrappedShift {
    const work = shiftWorkOf(shift, grouped, now);
    return {
      shift_id: shift.id,
      person_id: shift.volunteer_person_id,
      name: shift.canvasser_name,
      turf_id: shift.turf_id,
      turf_name: turfNames.get(shift.turf_id) ?? 'Turf',
      started_at: shift.started_at.toISOString(),
      ended_at: (shift.ended_at ?? now).toISOString(),
      doors: work.households.size,
      conversations: work.conversations,
      distance_m: Math.round(shift.distance_walked_m),
      tape: knockTape(work.times, tapeStart, now),
    };
  }

  /**
   * Position + decimated path for an open shift — or nothing at all under turf precision.
   * The omission is the privacy mechanism: a client cannot draw a dot it was never sent.
   */
  private async shiftGeometry(
    tenant_id: string,
    shift: ShiftRow,
    precision: LocationPrecision,
  ): Promise<{ position: { lat: number; lng: number } | null; path: { lat: number; lng: number }[] | null }> {
    if (precision === 'turf' || shift.ended_at != null) return { position: null, path: null };
    const pings = await this.shifts.pingsForShift({ tenant_id, shift_id: shift.id });
    const last = pings[pings.length - 1];
    if (last == null) return { position: null, path: null };
    return {
      position: { lat: last.lat, lng: last.lng },
      path: decimatePath(pings.map((p) => ({ lat: p.lat, lng: p.lng }))),
    };
  }

  /**
   * Where the shared knock tape begins: 3 PM local by default (the canonical door-knocking
   * window), pulled earlier to the first shift of the day so a morning canvass still has a
   * track. Aligned to a slot boundary so every row's buckets line up.
   */
  private tapeWindowStart(now: Date, timeZone: string, shifts: ShiftRow[]): Date {
    const midnight = localMidnightUtc(now, timeZone);
    let start = localHourTodayUtc(now, timeZone, TAPE_START_HOUR);
    for (const s of shifts) {
      if (s.started_at < start) start = s.started_at;
    }
    if (start > now) start = now;
    if (start < midnight) start = midnight;
    const offset = Math.floor((start.getTime() - midnight.getTime()) / KNOCK_TAPE_SLOT_MS) * KNOCK_TAPE_SLOT_MS;
    return new Date(midnight.getTime() + offset);
  }
}

/** Key knock events the way shifts attribute them: turf + normalized canvasser name. */
function knockEventKey(turf_id: string, name: string | null): string {
  return `${turf_id}|${(name ?? '').trim().toLowerCase()}`;
}

function groupKnockEvents(events: LiveKnockEvent[]): Map<string, LiveKnockEvent[]> {
  const map = new Map<string, LiveKnockEvent[]>();
  for (const e of events) {
    const key = knockEventKey(e.turf_id, e.canvasser_name);
    const list = map.get(key);
    if (list) list.push(e);
    else map.set(key, [e]);
  }
  return map;
}

interface ShiftWork {
  households: Set<string>;
  conversations: number;
  support_ids: number;
  times: Date[];
}

/**
 * The knocks that belong to one shift: same turf, same canvasser name, inside the shift's
 * window. Name-keyed because `turf_knocks` carries a name, not a volunteer id — the same
 * attribution the turf detail page and field report use.
 */
function shiftWorkOf(shift: ShiftRow, grouped: Map<string, LiveKnockEvent[]>, now: Date): ShiftWork {
  const end = shift.ended_at ?? now;
  const work: ShiftWork = { households: new Set(), conversations: 0, support_ids: 0, times: [] };
  for (const e of grouped.get(knockEventKey(shift.turf_id, shift.canvasser_name)) ?? []) {
    if (e.knocked_at < shift.started_at || e.knocked_at > end) continue;
    work.households.add(e.household_id);
    if (e.conversation) work.conversations++;
    if (e.support_id) work.support_ids++;
    work.times.push(e.knocked_at);
  }
  return work;
}
