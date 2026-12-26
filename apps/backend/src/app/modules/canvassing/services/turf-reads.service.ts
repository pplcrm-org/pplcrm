import type { IAuthKeyPayload } from '../../../../../../../libs/common/src';
import { NotFoundError } from '../../../errors/app-errors';
import { resolveTurfBoundary } from '../lib/turf-boundary';
import type { TurfCanvasser } from '../repositories/turf-assignments.repo';
import type { CanvasserWork, DoorSurvey } from '../repositories/turf-knocks.repo';
import type { DoorSurveyNote, TurfListItem, FieldSummary, TurfDoor, TurfRosterEntry, TurfDetail } from '../types';
import { MIN_HULL_POINTS, convexHull } from '../lib/convex-hull';
import { type CanvassingDeps, CanvassingService } from './canvassing-service.base';
import type { TurfLookupsService } from './turf-lookups.service';

/** The turf list, one turf's detail page and the field summary counts. */
export class TurfReadsService extends CanvassingService {
  constructor(
    deps: CanvassingDeps,
    private readonly lookups: TurfLookupsService,
  ) {
    super(deps);
  }

  // ------------------------------------------------------------- reads ------

  public async getTurfs(auth: IAuthKeyPayload): Promise<TurfListItem[]> {
    const [rows, progress, canvassers] = await Promise.all([
      this.turfsRepo().getTurfs(auth.tenant_id),
      this.knocks.getProgressByTenant(auth.tenant_id),
      this.assignments.canvassersByTurf({ tenant_id: auth.tenant_id }),
    ]);
    return rows.map((r) => {
      const p = progress.get(r.id);
      const attempted = p?.attempted ?? 0;
      const lastAt = p?.last_knock_at ?? null;
      const roster = canvassers.get(r.id) ?? [];
      return {
        id: r.id,
        campaign_id: r.campaign_id,
        name: r.name,
        status: this.lookups.displayStatus(r, attempted, lastAt, roster.length > 0),
        mode: r.mode,
        travel: r.travel,
        list_id: r.list_id,
        list_name: r.list_name,
        target_doors: r.target_doors,
        boundary_name: r.boundary_name,
        boundary_set_id: r.boundary_set_id,
        centroid_lat: r.centroid_lat,
        centroid_lng: r.centroid_lng,
        door_count: r.door_count,
        attempted,
        conversations: p?.conversations ?? 0,
        canvassers: roster,
        has_link: roster.length > 0,
        last_activity_at: lastAt ? lastAt.toISOString() : null,
      };
    });
  }

  /**
   * One turf, opened: its doors with what happened at each, and the people
   * walking it with the work credited to them. Everything here is derived at read
   * time from `turf_knocks` exactly like the list page (§22.6) — the detail view
   * adds no stored state of its own.
   */
  public async getTurfDetail(auth: IAuthKeyPayload, turfId: string): Promise<TurfDetail> {
    const tenant_id = auth.tenant_id;
    const row = await this.turfsRepo().getTurfRow({ tenant_id, id: turfId });
    if (!row) throw new NotFoundError('We couldn’t find that turf. It may have been retired.');

    const [doorRows, activity, surveys, roster, work, campaign, boundaryContext] = await Promise.all([
      this.turfHouseholds.getDoors({ tenant_id, turf_id: turfId }),
      this.knocks.getDoorActivity({ tenant_id, turf_id: turfId }),
      this.knocks.getSurveysWithNotes({ tenant_id, turf_id: turfId }),
      this.assignments.canvassersByTurf({ tenant_id, turf_id: turfId }),
      this.knocks.getCanvasserWork({ tenant_id, turf_id: turfId }),
      this.lookups.companionCampaign(tenant_id, String(row.campaign_id ?? '')),
      resolveTurfBoundary(this.turfsRepo().db, { tenant_id, campaign_id: row.campaign_id }),
    ]);
    const residents = await this.lookups.peopleByHousehold(
      tenant_id,
      doorRows.map((d) => d.household_id),
    );

    const surveyNotes = this.surveyNotesByDoor(surveys);

    const doors: TurfDoor[] = doorRows.map((d, i) => {
      const a = activity.get(d.household_id);
      return {
        household_id: d.household_id,
        walk_order: d.walk_order ?? i + 1,
        address: this.lookups.formatAddress(d),
        street: d.street1,
        street_num: d.street_num,
        apt: d.apt,
        lat: d.lat,
        lng: d.lng,
        status: a == null || a.attempts === 0 ? 'not_yet' : a.conversations > 0 ? 'conversation' : 'attempted',
        attempts: a?.attempts ?? 0,
        last_outcome: a?.last_outcome ?? null,
        last_response: a?.last_response ?? null,
        last_canvasser: a?.last_canvasser ?? null,
        last_knocked_at: a?.last_knocked_at?.toISOString() ?? null,
        residents: residents.get(d.household_id) ?? [],
        survey_notes: surveyNotes.get(d.household_id) ?? [],
      };
    });

    // The same rule as `getProgressByTenant`: attempted is about the doors the turf has now, while
    // conversations and the last activity count the knocks on doors since removed too.
    const attempted = doors.filter((d) => d.status !== 'not_yet').length;
    let conversations = 0;
    let lastAt: Date | null = null;
    for (const a of activity.values()) {
      conversations += a.conversations;
      if (!lastAt || a.last_activity_at > lastAt) lastAt = a.last_activity_at;
    }

    const canvassers = this.rosterWithWork(roster.get(turfId) ?? [], work);
    const boundary = convexHull(
      doors.filter((d) => d.lat != null && d.lng != null).map((d) => ({ lat: Number(d.lat), lng: Number(d.lng) })),
    );

    return {
      id: row.id,
      name: row.name,
      status: this.lookups.displayStatus(row, attempted, lastAt, (roster.get(turfId) ?? []).length > 0),
      mode: row.mode,
      travel: row.travel,
      list_id: row.list_id,
      list_name: row.list_name,
      target_doors: row.target_doors,
      campaign_name: campaign.name,
      campaign_id: row.campaign_id,
      boundary_name: row.boundary_name,
      boundary_set_id: row.boundary_set_id,
      boundary_label: boundaryContext.label,
      door_count: row.door_count,
      attempted,
      conversations,
      last_activity_at: lastAt ? lastAt.toISOString() : null,
      centroid_lat: row.centroid_lat,
      centroid_lng: row.centroid_lng,
      boundary: boundary.length >= MIN_HULL_POINTS ? boundary : [],
      canvassers,
      doors,
    };
  }

  /**
   * The surveys to show at each door, newest first as they come in. A survey saved again repeats the
   * issues, and leaves the note empty because phones never get it back; it is left out when it adds
   * nothing to the one before it from the same person.
   */
  private surveyNotesByDoor(surveys: DoorSurvey[]): Map<string, DoorSurveyNote[]> {
    const byDoor = new Map<string, DoorSurveyNote[]>();
    const lastShown = new Map<string, { note: string | null; issues: string }>();
    for (const survey of [...surveys].reverse()) {
      const who = `${survey.household_id}:${survey.person_id ?? ''}`;
      const last = lastShown.get(who);
      const issues = JSON.stringify([...survey.issues].sort());
      if (last && issues === last.issues && (survey.note == null || survey.note === last.note)) continue;
      lastShown.set(who, { note: survey.note ?? last?.note ?? null, issues });
      const { person_name, canvasser_name, recorded_at, note } = survey;
      const shown = {
        person_name,
        canvasser_name,
        recorded_at: recorded_at.toISOString(),
        note,
        issues: survey.issues,
      };
      byDoor.set(survey.household_id, [shown, ...(byDoor.get(survey.household_id) ?? [])]);
    }
    return byDoor;
  }

  /**
   * Pair the active roster with the work credited to each name, then append the
   * names that knocked here but are no longer on the roster. Losing your link
   * doesn't unmake the doors you walked, so those rows stay — marked inactive.
   */
  private rosterWithWork(roster: TurfCanvasser[], work: CanvasserWork[]): TurfRosterEntry[] {
    const key = (name: string): string => name.trim().toLowerCase();
    const byName = new Map(work.map((w) => [key(w.name), w]));

    const entries: TurfRosterEntry[] = roster.map((c) => {
      const w = byName.get(key(c.name));
      byName.delete(key(c.name));
      return {
        assignment_id: c.assignment_id,
        person_id: c.person_id,
        name: c.name,
        team_id: c.team_id,
        team_name: c.team_name,
        assigned_at: c.assigned_at,
        expires_at: c.expires_at,
        active: true,
        doors: w?.doors ?? 0,
        conversations: w?.conversations ?? 0,
        last_knock_at: w?.last_knock_at ? w.last_knock_at.toISOString() : null,
      };
    });

    for (const w of byName.values()) {
      entries.push({
        assignment_id: null,
        person_id: null,
        name: w.name,
        team_id: null,
        team_name: null,
        assigned_at: null,
        expires_at: null,
        active: false,
        doors: w.doors,
        conversations: w.conversations,
        last_knock_at: w.last_knock_at ? w.last_knock_at.toISOString() : null,
      });
    }
    return entries;
  }

  public async getFieldSummary(auth: IAuthKeyPayload): Promise<FieldSummary> {
    await this.shifts.closeStale(auth.tenant_id);
    const [all, openShifts] = await Promise.all([this.getTurfs(auth), this.shifts.openShifts(auth.tenant_id)]);
    // The doors of a retired turf can be cut again, and would then be counted twice.
    const turfs = all.filter((t) => t.status !== 'retired');
    let inFieldCount = 0;
    let waitingCount = 0;
    let doorsAttempted = 0;
    let doorsTotal = 0;
    for (const t of turfs) {
      doorsAttempted += t.attempted;
      doorsTotal += t.door_count;
      if (t.status === 'in_field') inFieldCount++;
      // "Waiting for a canvasser": cut but not being worked and never touched.
      if ((t.status === 'draft' || t.status === 'assigned') && t.attempted === 0) waitingCount++;
    }
    return {
      turfCount: turfs.length,
      inFieldCount,
      doorsAttempted,
      doorsTotal,
      waitingCount,
      outNowCount: openShifts.length,
    };
  }
}
