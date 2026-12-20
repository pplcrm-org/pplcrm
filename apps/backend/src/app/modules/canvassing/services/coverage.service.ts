import type { CoverageRequestType, IAuthKeyPayload, MapViewportType } from '../../../../../../../libs/common/src';
import { COVERAGE_MAX_DOORS } from '../../../../../../../libs/common/src';
import { loadTenantTimeZone } from '../../../lib/local-time';
import { fieldReportWindow } from '../lib/report-window';
import { resolveTurfBoundary } from '../lib/turf-boundary';
import type { CoverageDoorRow } from '../repositories/turf-households.repo';
import type {
  CoverageStatus,
  LatLng,
  CoverageDoor,
  CoverageTurf,
  CoverageArea,
  CoverageDoorsOnly,
  Coverage,
} from '../types';
import { MIN_HULL_POINTS, convexHull } from '../lib/convex-hull';
import { CanvassingService } from './canvassing-service.base';

/**
 * What the coverage roll-up calls the bucket for doors in turfs that have no boundary area of
 * their own — cut with no map, or cut against a map whose areas all missed their doors.
 *
 * 'Unbounded' is the word the turf pages already use for this state. The old label 'Unassigned'
 * collided with this page's other meaning of the word (a turf with no canvasser assigned).
 */
const UNBOUNDED_AREA_LABEL = 'Unbounded';

/** The Coverage map: doors, turf outlines and the roll-up by area. */
export class CoverageService extends CanvassingService {
  /**
   * §13.3 Coverage — how far each turf has been walked in the window, and where the doors are.
   *
   * Two drawings, and which one comes back depends only on how many located doors sit inside the
   * rectangle the caller is looking at:
   *
   * - At most {@link COVERAGE_MAX_DOORS} in that rectangle → every one of them, as its own point
   *   coloured by whether it was talked to, knocked with no answer, or not yet reached.
   * - More than that → no doors at all. The turf outlines, which are always returned, carry exact
   *   per-turf counts and are what the map shades instead.
   *
   * The reason for the second case is size, and it is ordinary rather than exceptional. A campaign
   * that has cut its whole riding into turfs has as many doors as it has households: 35,000 or more
   * for an Ontario provincial seat. Sending a capped sample of those would be worse than sending
   * none, because a sample that happened to favour one turf would read as "we walked the north"
   * when nobody had. The per-turf counts are exact totals over every door, so the shaded map is
   * true at any zoom, and zooming in shrinks the rectangle until real doors return.
   *
   * Both counts are returned so a caption can never report one as the other. Turf outlines and the
   * area roll-up are unaffected by the rectangle — they always describe the whole workspace, which
   * is why a request that carries a rectangle leaves them out entirely rather than recomputing
   * them: see {@link CoverageDoorsOnly}. A request with no rectangle is the one that carries them,
   * and it is the one the page makes when it opens the report or changes the date range.
   *
   * Doors are returned even when nothing has been knocked (a freshly-cut universe reads as an
   * all-grey map), so the caller shows this independently of whether any knocks exist.
   *
   * The word for one area travels with the response because it depends on the campaign's declared
   * jurisdiction and region: the same table is headed "By polling division" for a Canadian federal
   * campaign, "By precinct" in most of the United States, "By election district" in New York, and
   * "By ward" for a Toronto council race.
   */
  public async getCoverage(auth: IAuthKeyPayload, input: CoverageRequestType): Promise<Coverage> {
    const timeZone = await loadTenantTimeZone(this.knocks.db, auth.tenant_id);
    const { from, to } = fieldReportWindow(input, new Date(), timeZone);
    // A rectangle whose east edge is west of its west edge straddles the 180th meridian. Nothing
    // this product covers does, so it is treated as no rectangle rather than as an empty map.
    const view =
      input.viewport && input.viewport.east >= input.viewport.west && input.viewport.north >= input.viewport.south
        ? input.viewport
        : null;

    if (view !== null) return this.coverageDoorsInView(auth, from, to, view);

    // The counts come back already aggregated — one row per turf — instead of one row per door.
    // The old shape read EVERY located door with its knock counts and summed them here, which
    // shipped a whole riding's doors (35k+ rows) to produce a dozen turf totals on every open of
    // the report. Per-door rows are now read only when the workspace is small enough that the
    // doors themselves will be drawn (the cap check below).
    const [stats, boundary] = await Promise.all([
      this.turfHouseholds.getCoverageTurfStats({ tenant_id: auth.tenant_id, from, to }),
      // For an admin this report spans every campaign in the workspace, so there is no one campaign
      // to read the word from. The caller's pinned campaign is used when they have one, and the workspace's
      // permanent office context otherwise — the same default every campaign-scoped write takes.
      resolveTurfBoundary(this.turfsRepo().db, {
        tenant_id: auth.tenant_id,
        campaign_id: auth.campaign_id ?? null,
      }),
    ]);

    const doorsTotal = stats.reduce((n, s) => n + s.doors, 0);

    // By-area roll-up, folded from the per-turf rows: a door's area IS its turf's area (a turf
    // never spans two areas — see getCoverageRows' doc), so summing turf counts by area name
    // yields the same numbers the per-door pass produced. Keyed on the raw name with null as its
    // own key, not on the display label, so a real area that happens to be named exactly like the
    // bucket label can never be merged into the bucket.
    const areas = new Map<string | null, CoverageArea>();
    for (const s of stats) {
      let area = areas.get(s.boundary_name);
      if (!area) {
        area = {
          boundary_name: s.boundary_name ?? UNBOUNDED_AREA_LABEL,
          doors: 0,
          conversation: 0,
          attempted: 0,
          not_yet: 0,
        };
        areas.set(s.boundary_name, area);
      }
      area.doors += s.doors;
      area.conversation += s.conversation;
      area.attempted += s.attempted;
      area.not_yet += s.not_yet;
    }
    const byBoundary = [...areas.values()].sort((a, b) => b.doors - a.doors);

    // The per-door work, sized to what will actually be drawn. At or under the cap, one per-door
    // read serves both the coloured dots and the hull points. Past it the doors are dropped
    // rather than truncated (a sample of a riding's doors would misreport which parts have been
    // walked), so only the bare coordinates are read — no knock join, no per-door counting.
    const doors: CoverageDoor[] = [];
    const turfPoints = new Map<string, LatLng[]>();
    const pushPoint = (turfId: string, point: LatLng): void => {
      const pts = turfPoints.get(turfId);
      if (pts) pts.push(point);
      else turfPoints.set(turfId, [point]);
    };
    if (doorsTotal <= COVERAGE_MAX_DOORS) {
      const rows = await this.turfHouseholds.getCoverageRows({ tenant_id: auth.tenant_id, from, to });
      for (const r of rows) {
        const point: LatLng = { lat: r.lat, lng: r.lng };
        doors.push({ ...point, status: this.coverageStatus(r) });
        pushPoint(r.turf_id, point);
      }
    } else {
      const pts = await this.turfHouseholds.getCoverageHullPoints({ tenant_id: auth.tenant_id });
      for (const p of pts) pushPoint(p.turf_id, { lat: p.lat, lng: p.lng });
    }

    const turfs: CoverageTurf[] = [];
    for (const s of stats) {
      const path = convexHull(turfPoints.get(s.turf_id) ?? []);
      if (path.length < MIN_HULL_POINTS) continue;
      turfs.push({
        id: s.turf_id,
        name: s.turf_name,
        boundary_name: s.boundary_name,
        path,
        doors: s.doors,
        conversation: s.conversation,
        attempted: s.attempted,
        not_yet: s.not_yet,
      });
    }

    return {
      doors_only: false,
      doors,
      doors_in_view: doorsTotal,
      doors_total: doorsTotal,
      turfs,
      byBoundary,
      boundary_label: boundary.label,
      boundary_label_plural: boundary.label_plural,
    };
  }

  /**
   * The doors inside one rectangle, for a map that has just been panned or zoomed.
   *
   * Everything else the coverage screen shows describes the whole workspace and cannot have changed
   * because the map moved, so none of it is recomputed or re-sent here — see
   * {@link CoverageDoorsOnly}. That skips one convex hull per turf, the whole by-area roll-up and
   * the boundary-word query on every pan.
   *
   * The rectangle goes into the query rather than being applied to its results, so panning reads
   * the doors on screen instead of every door the workspace holds.
   */
  private async coverageDoorsInView(
    auth: IAuthKeyPayload,
    from: Date,
    to: Date,
    view: MapViewportType,
  ): Promise<CoverageDoorsOnly> {
    // Count before fetching: a zoomed-out rectangle over a fully-cut riding holds every door in
    // the workspace, and past the cap they are dropped anyway — so the answer used to be computed
    // by reading tens of thousands of per-door knock rows and discarding them. One COUNT (no
    // knock join) settles "too many to draw" first; the per-door read runs only when its rows
    // will actually be sent.
    const located = await this.turfHouseholds.countLocatedDoors({ tenant_id: auth.tenant_id, view });
    if (located > COVERAGE_MAX_DOORS) return { doors_only: true, doors: [], doors_in_view: located };
    const rows = await this.turfHouseholds.getCoverageRows({ tenant_id: auth.tenant_id, from, to, view });
    const inView: CoverageDoor[] = rows.map((r) => ({ lat: r.lat, lng: r.lng, status: this.coverageStatus(r) }));
    return {
      doors_only: true,
      doors: inView,
      doors_in_view: inView.length,
    };
  }

  private coverageStatus(r: CoverageDoorRow): CoverageStatus {
    if (r.conversations > 0) return 'conversation';
    if (r.attempts > 0) return 'attempted';
    return 'not_yet';
  }
}
